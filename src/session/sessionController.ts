/**
 * Plain, non-React controller for session connection, reconnect loops,
 * local candidate-lease host failover, demotion grace periods, and
 * on-device snapshot / match-history persistence.
 *
 * All platform dependencies (provider factory, persistence store, relay URL
 * builder, clock) are injected so the entire failover state machine can be
 * unit-tested directly under Node with fake timers and a fake SessionProvider.
 */

import { createClient } from '../engine/client';
import type { GameState } from '../engine/types';
import type { GameData } from '../data/gameLoader';
import { MatchRecorder } from './matchRecorder';
import { DEFAULT_SESSION_TIMINGS, type SessionTimings } from './timings';
import { runDevRoom, type SessionDevRoomOptions } from './devRoom';
import {
  authorityFromMessage,
  createLeaderId,
  createRoomId,
  isMissedLiveness,
  isStaleAuthorityForSession,
  messageMatchesSessionAuthority,
  pickAuthority,
  type SessionAuthority,
} from './sessionAuthority';
import {
  canAutoRejoinAfterPeerDisconnect,
  isLocalSessionMode,
  type SessionControlMessage,
  type SessionMode,
  type SessionProvider,
} from './sessionProvider';
import type { SavedSession, SavedSnapshot } from './sessionStore';
import type {
  LocalRecoveryState,
  PeerConnectionStatus,
  SessionConnectOptions,
  SessionControllerDeps,
  SessionControllerEvent,
  SessionControllerState,
  SessionGameSnapshot,
  SessionLobbyPlayer,
  SessionReconnectOptions,
  SessionScreen,
  SessionStartGameOptions,
} from './sessionTypes';

export type { SessionPersistenceStore } from './matchRecorder';
export type { SessionControllerEvent } from './sessionTypes';

/** The session a guest holds after (re)joining a room under `authority`. */
function rejoinedSession(session: SavedSession, authority: SessionAuthority | null): SavedSession {
  return { ...session, ...(authority ?? {}), isHost: false };
}

/** One reconnect: guest rejoin attempts until the room answers, a local
 *  guest's promote deadline passes, or something cancels it. */
interface ReconnectRun {
  session: SavedSession;
  isLocal: boolean;
  /** A local guest keeps the game on screen instead of showing "reconnecting". */
  keepGameMounted: boolean;
  /** Once past this time, a failed attempt promotes to host instead of retrying. */
  promoteAfter: number | null;
  cancelled: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  welcomeTimer: ReturnType<typeof setTimeout> | null;
  promoteTimer: ReturnType<typeof setTimeout> | null;
}

/** One guest join within a ReconnectRun, on its own transport. */
interface RejoinAttempt {
  run: ReconnectRun;
  transport: SessionProvider;
  /** The attempt rejoined or was abandoned; later errors are ordinary disconnects. */
  settled: boolean;
  syncingGame: boolean;
}

/** One create or join started by connect(); the next connect supersedes it. */
interface ConnectAttempt {
  generation: number;
  action: 'create' | { join: number };
  kind: 'create' | 'join';
  options: SessionConnectOptions;
  textToSpeechEnabled: boolean;
  /** A promoted local host keeps the game on screen while it re-hosts. */
  keepGameMounted: boolean;
  transport: SessionProvider;
  roomCode: number;
  roomAuthority: SessionAuthority | null;
  /** The room answered, so the connect timeout no longer applies. */
  roomSettled: boolean;
  /** The kept-mounted game got its first state, so failures stop abandoning it. */
  keptMountedGameUp: boolean;
  joinLobbyNotified: boolean;
  timeout: ReturnType<typeof setTimeout> | null;
}

export class SessionController {
  private readonly deps: SessionControllerDeps;
  private readonly timings: SessionTimings;
  private readonly now: () => number;
  private readonly matchRecorder: MatchRecorder;
  private readonly listeners = new Set<(event: SessionControllerEvent) => void>();
  private readonly stateListeners = new Set<() => void>();

  private screen: SessionScreen = { type: 'menu' };
  private transport: SessionProvider | null = null;
  private myPeerId: string | null = null;
  private session: SavedSession | null = null;
  private pendingResume: SavedSnapshot | null = null;
  private boardData: GameData | null = null;
  private gameSnapshot: SessionGameSnapshot | null = null;
  private lobbyPlayers: SessionLobbyPlayer[] = [];
  private lobbyError: string | null = null;
  private joinError: string | null = null;
  private joinSearching = false;
  private localRecovery: LocalRecoveryState = 'none';
  private peerConnectionStatus: PeerConnectionStatus = 'connected';
  private lobbyFadingOut = false;
  private pendingGameScreen: Extract<SessionScreen, { type: 'game' }> | null = null;
  private resumeAvailable = false;

  private reconnectRun: ReconnectRun | null = null;
  private connectTimeout: ReturnType<typeof setTimeout> | null = null;
  private connectGeneration = 0;
  private disposed = false;
  private lastTtsEnabled = false;
  private snapshot: SessionControllerState;

  constructor(deps: SessionControllerDeps) {
    this.deps = deps;
    this.timings = { ...DEFAULT_SESSION_TIMINGS, ...(deps.timings ?? {}) };
    this.now = deps.now ?? (() => Date.now());
    this.matchRecorder = new MatchRecorder(deps.persistence, this.now);
    this.snapshot = this.buildSnapshot();
  }

  subscribe = (listener: (event: SessionControllerEvent) => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Subscribe solely to state snapshots (compatible with React's useSyncExternalStore). */
  subscribeState = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  };

  /** Returns a cached snapshot that stays referentially stable while fields are unchanged. */
  getState = (): SessionControllerState => {
    const next = this.buildSnapshot();
    const prev = this.snapshot;
    if ((Object.keys(next) as (keyof SessionControllerState)[]).every(k => prev[k] === next[k])) {
      return prev;
    }
    this.snapshot = next;
    return next;
  };

  setScreen(screen: SessionScreen): void {
    this.screen = screen;
    this.emitState();
  }

  enterJoinedLobby(roomCode: number): void {
    this.joinSearching = false;
    this.screen = { type: 'lobby', roomCode, isHost: false };
    this.emitState();
  }

  setJoinSearching(searching: boolean): void {
    this.joinSearching = searching;
    this.emitState();
  }

  setJoinError(message: string | null): void {
    this.joinSearching = false;
    this.joinError = message;
    this.emitState();
  }

  setResumeAvailable(available: boolean): void {
    this.resumeAvailable = available;
    this.emitState();
  }

  setTextToSpeechEnabled(enabled: boolean): void {
    this.lastTtsEnabled = enabled;
  }

  openJoinScreen(): void {
    this.lobbyError = null;
    this.joinError = null;
    this.joinSearching = false;
    this.screen = { type: 'join' };
    this.emitState();
  }

  abandonToJoinScreen(): void {
    this.cancelReconnect();
    this.disconnect();
    this.session = null;
    this.pendingResume = null;
    if (this.deps.persistence.enabled) void this.deps.persistence.clearSession();
    this.joinError = null;
    this.screen = { type: 'join' };
    this.emitState();
  }

  cancelJoinAttempt(): void {
    this.supersedeAttempts();
    if (this.screen.type === 'join') {
      this.transport?.stop();
      this.transport = null;
      this.myPeerId = null;
    }
    this.joinSearching = false;
    this.joinError = null;
    this.emitState();
  }

  completeLobbyFadeOut(): void {
    this.lobbyFadingOut = false;
    const next = this.pendingGameScreen;
    this.pendingGameScreen = null;
    // Guard: a LEAVE mid-fade already navigated away; don't drag the player
    // back into the game.
    if (next && this.screen.type === 'lobby') {
      this.screen = next;
    }
    this.emitState();
  }

  cancelReconnect(): void {
    const run = this.reconnectRun;
    if (!run) return;
    run.cancelled = true;
    this.clearReconnectTimers(run);
    this.reconnectRun = null;
  }

  disconnect(): void {
    this.supersedeAttempts();
    this.dropTransport();
    this.localRecovery = 'none';
    this.peerConnectionStatus = 'connected';
    this.emitState();
  }

  /** Deliberately walk away from the current room (also cancels a pending
   *  reconnect). The snapshot survives — that's what RESUME GAME is for. */
  leave(): void {
    this.cancelReconnect();
    this.supersedeAttempts();
    this.dropTransport();
    this.localRecovery = 'none';
    this.peerConnectionStatus = 'connected';
    this.matchRecorder.setMatchId(null);
    this.resetToMenu(this.deps.persistence.enabled);
  }

  startGame(options: SessionStartGameOptions): void {
    const resume = this.pendingResume;
    if (resume) {
      this.transport?.startGame({
        ...(options.buzzerDelay != null ? { buzzerDelay: options.buzzerDelay } : {}),
        textToSpeechEnabled: options.textToSpeechEnabled,
        buzzPenaltyEnabled: options.buzzPenaltyEnabled,
        resume: { state: resume.state, board: resume.board },
      });
      return;
    }
    this.transport?.startGame({
      ...(options.gameId != null ? { gameId: options.gameId } : {}),
      ...(options.buzzerDelay != null ? { buzzerDelay: options.buzzerDelay } : {}),
      textToSpeechEnabled: options.textToSpeechEnabled,
      buzzPenaltyEnabled: options.buzzPenaltyEnabled,
    });
  }

  kickLobbyPlayer(peerId: string): void {
    this.transport?.send(peerId, JSON.stringify({ type: 'LOBBY_KICK' }));
    this.lobbyPlayers = this.lobbyPlayers.filter(p => p.peerId !== peerId);
    this.emitState();
  }

  /** True while the local host is alone in its lobby, so it can still
   *  change the room's transport without stranding a guest. */
  canChangeLobbyTransport(): boolean {
    return (
      this.screen.type === 'lobby' &&
      this.screen.isHost &&
      !this.lobbyFadingOut &&
      !this.lobbyPlayers.some(player => !player.isHost)
    );
  }

  /** Re-create the host's lobby on another transport. The room gets a new
   *  code from that transport's range; a pending resume carries over. */
  changeLobbyTransport(options: Omit<SessionConnectOptions, 'resume'>): void {
    if (!this.canChangeLobbyTransport() || this.transport?.mode === options.mode) return;
    const resume = this.pendingResume;
    this.connect('create', {
      ...options,
      ...(resume ? { resume: { ...resume, mode: options.mode } } : {}),
    });
  }

  kickRemotePlayerInGame(): void {
    this.transport?.kickRemotePlayer?.();
  }

  sendClientScreenReady(serverPeerId: string): void {
    if (!this.session || !isLocalSessionMode(this.session.mode) || this.session.isHost) return;
    this.transport?.send(serverPeerId, JSON.stringify({ type: 'CLIENT_SCREEN_READY' }));
  }

  handleForegroundResume(): void {
    if (
      this.screen.type === 'game' &&
      this.session &&
      this.transport?.isClosed
    ) {
      this.reconnectReturningGuest(this.session, {
        keepGameMounted: canAutoRejoinAfterPeerDisconnect(this.session),
      });
    }
  }

  /** Development shortcut (EXPO_PUBLIC_ROOM); the flow lives in devRoom.ts. */
  connectDevRoom(options: SessionDevRoomOptions): void {
    if (this.disposed) return;
    this.supersedeAttempts();
    this.cancelReconnect();

    const transport = this.deps.createProvider(
      'online',
      'guest',
      this.deps.buildRelayWsUrl(options.relayHost, options.relayPort),
    );
    this.transport = transport;
    const attemptGen = this.connectGeneration;
    runDevRoom(transport, options, {
      isCurrent: () => !this.disposed && this.connectGeneration === attemptGen,
      myPeerId: () => this.myPeerId,
      setMyPeerId: (peerId) => {
        this.myPeerId = peerId;
      },
      showLobby: (isHost) => {
        this.screen = { type: 'lobby', roomCode: options.roomCode, isHost };
        this.emitState();
      },
      setLobbyPlayers: (players) => {
        this.lobbyPlayers = players;
        this.emitState();
      },
      setLobbyError: (message) => {
        this.lobbyError = message;
        this.emitState();
      },
      handleStateUpdate: (state, pid, cu, cr, buzzWindowReceivedAt) => {
        this.handleStateUpdate(state, pid, cu, cr, buzzWindowReceivedAt);
      },
      enterGame: (serverPeerId, board) => {
        this.boardData = board;
        this.matchRecorder.setGameNumber(board?.gameNumber ?? null);
        this.screen = { type: 'game', serverPeerId, roomCode: options.roomCode };
        this.emitState();
      },
    });
  }

  dispose(): void {
    this.disposed = true;
    this.connectGeneration += 1;
    this.clearConnectTimeout();
    this.cancelReconnect();
    this.transport?.stop();
    this.transport = null;
    this.listeners.clear();
    this.stateListeners.clear();
  }

  refreshResumeAvailable(): void {
    if (!this.deps.persistence.enabled || this.disposed) return;
    void this.deps.persistence.loadSnapshot().then((snapshot) => {
      if (this.disposed) return;
      this.resumeAvailable = !!snapshot;
      this.emitState();
    });
  }

  handleStateUpdate(
    state: GameState,
    pid: string | null,
    canUndo?: boolean,
    canRedo?: boolean,
    buzzWindowReceivedAt?: number | null,
  ): void {
    if (this.disposed) return;
    this.gameSnapshot = {
      state,
      playerId: pid,
      ...(canUndo != null ? { canUndo } : {}),
      ...(canRedo != null ? { canRedo } : {}),
      ...(buzzWindowReceivedAt !== undefined ? { buzzWindowReceivedAt } : {}),
    };

    const outcome = this.matchRecorder.recordStateUpdate({
      state,
      playerId: pid,
      session: this.session,
      boardData: this.boardData,
    });

    if (outcome.clearedSession) {
      this.session = null;
    }
    if (outcome.resumeAvailable !== null) {
      this.resumeAvailable = outcome.resumeAvailable;
    }
    if (outcome.matchesPromise) {
      void outcome.matchesPromise.then((matches) => {
        if (this.disposed) return;
        this.emit({ type: 'matches-updated', matches });
      });
    }

    this.emitState();
  }

  handleSocketLost(): void {
    if (this.disposed) return;
    this.peerConnectionStatus = 'remote-disconnected';
    this.emitState();
    if (!this.deps.persistence.enabled) return;
    if (this.screen.type === 'game' && this.session) {
      this.reconnect(this.session, {
        keepGameMounted: canAutoRejoinAfterPeerDisconnect(this.session),
      });
    }
  }

  handlePeerDisconnected(): void {
    if (this.disposed) return;
    if (this.screen.type === 'lobby' && !this.screen.isHost) {
      this.emit({ type: 'leave-requested' });
      return;
    }
    if (
      this.deps.persistence.enabled &&
      this.screen.type === 'game' &&
      this.session &&
      canAutoRejoinAfterPeerDisconnect(this.session)
    ) {
      this.reconnect(this.session, { keepGameMounted: true });
      return;
    }
    this.peerConnectionStatus = 'remote-disconnected';
    this.emitState();
  }

  /**
   * Rejoin a possibly-live room after app relaunch or waking from an iOS
   * background freeze. Uses `returningGuestPromoteMs` (8s) so a stale
   * snapshot never insta-promotes over a still-live host.
   */
  reconnectReturningGuest(
    session: SavedSession,
    options: Omit<SessionReconnectOptions, 'promoteDelayMs'> = {},
  ): void {
    this.reconnect(session, {
      ...options,
      promoteDelayMs: this.timings.returningGuestPromoteMs,
    });
  }

  reconnect(session: SavedSession, options: SessionReconnectOptions = {}): void {
    if (this.disposed) return;
    this.supersedeAttempts();
    this.cancelReconnect();
    if (options.textToSpeechEnabled !== undefined) {
      this.lastTtsEnabled = options.textToSpeechEnabled;
    }
    const isLocal = isLocalSessionMode(session.mode);

    // A local HOST session must never enter the guest-join loop while on the
    // game screen: re-host from the in-memory snapshot so the guest can rejoin.
    if (isLocal && session.isHost && this.screen.type === 'game') {
      this.promoteToHost(session);
      return;
    }

    const keepGameMounted =
      !!options.keepGameMounted &&
      isLocal &&
      !session.isHost &&
      this.screen.type === 'game';

    this.dropTransport();
    this.peerConnectionStatus = keepGameMounted ? 'remote-disconnected' : 'connected';
    this.localRecovery = keepGameMounted ? 'reconnecting' : 'none';

    const shouldPromote = isLocal && !session.isHost;
    const promoteDelayMs = options.promoteDelayMs ?? this.timings.localFailoverPromoteMs;

    const run: ReconnectRun = {
      session,
      isLocal,
      keepGameMounted,
      promoteAfter: shouldPromote ? this.now() + promoteDelayMs : null,
      cancelled: false,
      timer: null,
      welcomeTimer: null,
      promoteTimer: null,
    };
    this.reconnectRun = run;
    if (!keepGameMounted) {
      this.screen = { type: 'reconnecting', roomCode: session.roomCode };
      this.emitState();
    }

    // Immediate promotion: skip creating a guest session that a 0ms timer would
    // immediately tear down.
    if (shouldPromote && promoteDelayMs === 0) {
      this.promoteFromRun(run);
      return;
    }
    if (shouldPromote) {
      run.promoteTimer = setTimeout(() => this.promoteFromRun(run), promoteDelayMs);
    }

    this.startRejoinAttempt(run);
  }

  private isActiveRun(run: ReconnectRun): boolean {
    return !this.disposed && this.reconnectRun === run && !run.cancelled;
  }

  private finishRun(run: ReconnectRun): void {
    this.clearReconnectTimers(run);
    if (this.reconnectRun === run) this.reconnectRun = null;
  }

  /** Stop rejoining and take over the room as host. */
  private promoteFromRun(run: ReconnectRun): void {
    if (!this.isActiveRun(run)) return;
    run.cancelled = true;
    this.finishRun(run);
    this.transport?.stop();
    this.transport = null;
    if (run.keepGameMounted) {
      this.localRecovery = 'promoting';
      if (!this.gameSnapshot?.state) {
        this.emitState();
      }
    }
    this.promoteToHost(run.session);
  }

  private giveUpRun(run: ReconnectRun): void {
    if (!this.isActiveRun(run)) return;
    run.cancelled = true;
    this.finishRun(run);
    this.transport?.stop();
    this.transport = null;
    this.localRecovery = 'none';
    this.resetToMenu();
  }

  /** Join the room as a guest on a fresh transport. */
  private startRejoinAttempt(run: ReconnectRun): void {
    if (!this.isActiveRun(run)) return;
    const { session } = run;
    const transport = this.mountTransport(
      session.mode,
      'guest',
      session.relayHost,
      session.relayPort,
    );
    const attempt: RejoinAttempt = { run, transport, settled: false, syncingGame: false };
    const isCurrentTransport = () => !this.disposed && this.transport === transport;

    run.welcomeTimer = setTimeout(
      () => this.retryRejoin(attempt),
      run.isLocal ? this.timings.localConnectionTimeoutMs : this.timings.connectionTimeoutMs,
    );

    transport.onError(() => {
      if (!isCurrentTransport()) return;
      if (!attempt.settled) {
        if (this.isActiveRun(run)) this.retryRejoin(attempt);
      } else {
        this.handleSocketLost();
      }
    });

    transport.onPeerDisconnected(() => {
      if (!isCurrentTransport()) return;
      if (this.isActiveRun(run)) {
        this.retryRejoin(attempt);
        return;
      }
      this.handlePeerDisconnected();
    });

    this.bindOnlinePeerConnected(transport, session.mode, isCurrentTransport);

    transport.onControlMessage((msg) => {
      if (!isCurrentTransport()) return;
      this.onRejoinControl(attempt, msg);
    });

    void transport.ready.then((peerId) => {
      if (!this.isActiveRun(run)) {
        transport.stop();
        return;
      }
      this.myPeerId = peerId;
      transport.joinRoom(session.roomCode, session.playerName, pickAuthority(session));
    });
  }

  /** Abandon this attempt: promote once the deadline has passed, else try again shortly. */
  private retryRejoin(attempt: RejoinAttempt): void {
    const { run } = attempt;
    if (!this.isActiveRun(run) || attempt.settled) return;
    attempt.settled = true;
    this.clearWelcomeTimeout(run);
    attempt.transport.stop();
    if (run.promoteAfter != null && this.now() >= run.promoteAfter) {
      this.promoteFromRun(run);
      return;
    }
    run.timer = setTimeout(() => this.startRejoinAttempt(run), this.timings.reconnectRetryMs);
  }

  private clearWelcomeTimeout(run: ReconnectRun): void {
    if (run.welcomeTimer != null) {
      clearTimeout(run.welcomeTimer);
      run.welcomeTimer = null;
    }
  }

  private onRejoinControl(attempt: RejoinAttempt, msg: SessionControlMessage): void {
    const { run } = attempt;
    if (this.applyConnectionSignal(msg, this.session ?? run.session)) return;
    switch (msg.type) {
      case 'player-kicked':
        this.finishRun(run);
        this.emit({ type: 'leave-requested' });
        break;
      case 'game-started':
        if (this.isActiveRun(run)) this.onRejoinGameStarted(attempt, msg);
        break;
      case 'lobby-update':
        if (this.isActiveRun(run)) this.onRejoinLobbyUpdate(attempt, msg);
        break;
      case 'room-error':
        if (!this.isActiveRun(run)) return;
        if (run.isLocal) {
          this.retryRejoin(attempt);
        } else {
          attempt.settled = true;
          this.clearWelcomeTimeout(run);
          this.giveUpRun(run);
        }
        break;
    }
  }

  private onRejoinGameStarted(attempt: RejoinAttempt, msg: SessionControlMessage): void {
    const { run, transport } = attempt;
    const incomingAuthority = authorityFromMessage(msg);
    if (incomingAuthority && isStaleAuthorityForSession(incomingAuthority, run.session)) {
      this.retryRejoin(attempt);
      return;
    }
    if (attempt.syncingGame) return;
    attempt.syncingGame = true;
    if (run.timer != null) clearTimeout(run.timer);
    this.clearWelcomeTimeout(run);

    const joinedSession = rejoinedSession(run.session, incomingAuthority);
    // The first state update must arrive in time, or this attempt retries.
    run.timer = setTimeout(() => {
      run.timer = null;
      this.retryRejoin(attempt);
    }, this.timings.connectionTimeoutMs);

    this.attachGameTransport(transport, msg, run.session.roomCode, {
      isActive: () => !this.disposed && this.transport === transport,
      onBeforeFirstUpdate: () => {
        if (!this.isActiveRun(run) || attempt.settled) return false;
        attempt.settled = true;
        this.finishRun(run);
        this.localRecovery = 'none';
        this.peerConnectionStatus = 'connected';
        this.adoptSession(joinedSession);
        return true;
      },
      onFirstUpdate: (gameScreen) => {
        this.screen = gameScreen;
        this.emitState();
        if (run.keepGameMounted) {
          transport.send(gameScreen.serverPeerId, JSON.stringify({ type: 'CLIENT_SCREEN_READY' }));
        }
      },
      persistBoardMode: joinedSession.mode,
      preserveExistingBoard: true,
    });
    this.emitState();
  }

  private onRejoinLobbyUpdate(attempt: RejoinAttempt, msg: SessionControlMessage): void {
    const { run } = attempt;
    const incomingAuthority = authorityFromMessage(msg);
    if (incomingAuthority && isStaleAuthorityForSession(incomingAuthority, run.session)) {
      this.retryRejoin(attempt);
      return;
    }
    attempt.settled = true;
    this.clearWelcomeTimeout(run);
    this.finishRun(run);
    this.localRecovery = 'none';
    this.peerConnectionStatus = 'connected';
    this.adoptSession(rejoinedSession(run.session, incomingAuthority));
    this.lobbyPlayers = msg.players as SessionLobbyPlayer[];
    this.screen = { type: 'lobby', roomCode: run.session.roomCode, isHost: false };
    this.emitState();
  }

  connect(action: 'create' | { join: number }, options: SessionConnectOptions): void {
    if (this.disposed) return;
    const { mode, relayHost, relayPort } = options;
    const textToSpeechEnabled = options.textToSpeechEnabled ?? this.lastTtsEnabled;
    this.lastTtsEnabled = textToSpeechEnabled;

    this.cancelReconnect();
    const keepGameMounted =
      !!options.keepGameMounted &&
      action === 'create' &&
      isLocalSessionMode(mode) &&
      this.screen.type === 'game';

    this.supersedeAttempts();
    this.dropTransport();
    this.localRecovery = keepGameMounted ? 'promoting' : 'none';
    this.peerConnectionStatus = keepGameMounted ? 'remote-disconnected' : 'connected';
    const generation = this.connectGeneration;

    this.pendingResume = options.resume ?? null;
    this.pendingGameScreen = null;
    this.lobbyFadingOut = false;
    this.session = null;
    this.matchRecorder.reset({
      matchId: options.resume?.matchInstanceId ?? null,
      matchStartedAt: options.resume?.matchStartedAt ?? this.now(),
    });
    if (this.deps.persistence.enabled) void this.deps.persistence.clearSession();
    this.lobbyError = null;
    this.joinError = null;

    if (action === 'create' && !keepGameMounted) {
      this.screen = { type: 'lobby', roomCode: 0, isHost: true };
    }

    const transport = this.mountTransport(
      mode,
      action === 'create' ? 'host' : 'guest',
      relayHost,
      relayPort,
    );
    const attempt: ConnectAttempt = {
      generation,
      action,
      kind: action === 'create' ? 'create' : 'join',
      options,
      textToSpeechEnabled,
      keepGameMounted,
      transport,
      roomCode: action !== 'create' ? action.join : 0,
      roomAuthority: options.authority ?? null,
      roomSettled: false,
      keptMountedGameUp: false,
      joinLobbyNotified: false,
      timeout: null,
    };
    this.runConnectAttempt(attempt);
  }

  /** Listen to the attempt's transport, start its timeout, and create or join once it is ready. */
  private runConnectAttempt(attempt: ConnectAttempt): void {
    const { transport, options } = attempt;
    transport.onError((err) => {
      if (!this.isCancelledAttempt(attempt)) this.onConnectError(attempt, err);
    });
    transport.onPeerDisconnected(() => {
      if (!this.isCancelledAttempt(attempt)) this.handlePeerDisconnected();
    });
    this.bindOnlinePeerConnected(transport, options.mode, () => !this.isCancelledAttempt(attempt));

    attempt.timeout = setTimeout(
      () => this.onConnectTimeout(attempt),
      options.timeoutMs ?? this.timings.connectionTimeoutMs,
    );
    this.connectTimeout = attempt.timeout;

    transport.onMessage((_peerId, message) => {
      if (!this.isCancelledAttempt(attempt)) this.onLobbyMessage(message);
    });
    transport.onControlMessage((msg) => {
      if (!this.isCancelledAttempt(attempt)) this.onConnectControl(attempt, msg);
    });

    void transport.ready
      .then((peerId) => this.onConnectReady(attempt, peerId))
      .catch((error: unknown) => this.onConnectStartFailed(attempt, error));
  }

  private isCancelledAttempt(attempt: ConnectAttempt): boolean {
    return (
      this.disposed ||
      this.connectGeneration !== attempt.generation ||
      (attempt.options.isCancelled?.() ?? false)
    );
  }

  private onConnectReady(attempt: ConnectAttempt, peerId: string): void {
    const { action, options, transport } = attempt;
    if (this.isCancelledAttempt(attempt)) {
      transport.stop();
      return;
    }
    if (action === 'create') this.clearAttemptTimeout(attempt);
    this.myPeerId = peerId;
    if (action === 'create') {
      transport.createRoom(
        options.playerName,
        options.requestedRoomCode,
        attempt.roomAuthority ?? undefined,
        options.candidate ? { candidate: true } : undefined,
      );
    } else {
      transport.joinRoom(action.join, options.playerName, attempt.roomAuthority ?? undefined);
    }
  }

  private onConnectStartFailed(attempt: ConnectAttempt, error: unknown): void {
    if (this.isCancelledAttempt(attempt)) return;
    const message = error instanceof Error ? error.message : 'Could not start session';
    if (this.abandonKeptMountedRecovery(attempt, message)) return;
    this.recordConnectFailure(attempt, message);
    this.notifyConnectFailure(attempt, message);
  }

  private onConnectError(attempt: ConnectAttempt, err: string): void {
    this.deps.onWarn?.(`Session ${attempt.kind} failed in ${attempt.options.mode} mode: ${err}`);
    if (this.abandonKeptMountedRecovery(attempt, err)) return;
    if (this.screen.type === 'lobby' && !this.screen.isHost) {
      this.emit({ type: 'leave-requested' });
      return;
    }
    if (this.screen.type === 'game') {
      this.handleSocketLost();
      return;
    }
    this.recordConnectFailure(attempt, err);
    this.notifyConnectFailure(attempt, err);
  }

  private onConnectTimeout(attempt: ConnectAttempt): void {
    if (this.connectTimeout === attempt.timeout) this.connectTimeout = null;
    if (this.isCancelledAttempt(attempt) || attempt.roomSettled) return;
    const err = this.deps.connectionTimeoutMessage(attempt.options.mode);
    this.deps.onWarn?.(`Session ${attempt.kind} timed out in ${attempt.options.mode} mode`);
    if (this.abandonKeptMountedRecovery(attempt, err)) return;
    this.recordConnectFailure(attempt, err);
    attempt.transport.stop();
    this.notifyConnectFailure(attempt, err);
  }

  private clearAttemptTimeout(attempt: ConnectAttempt): void {
    if (attempt.timeout != null) clearTimeout(attempt.timeout);
    if (this.connectTimeout === attempt.timeout) this.connectTimeout = null;
  }

  /** The room answered, so the connect timeout no longer applies. */
  private settleRoom(attempt: ConnectAttempt): void {
    attempt.roomSettled = true;
    this.clearAttemptTimeout(attempt);
  }

  /** A failed join reports on the join screen; a failed create in the lobby. */
  private recordConnectFailure(attempt: ConnectAttempt, message: string): void {
    if (attempt.kind === 'join') {
      this.joinSearching = false;
      this.joinError = message;
    } else {
      this.lobbyError = message;
    }
  }

  private notifyConnectFailure(attempt: ConnectAttempt, message: string): void {
    this.emitState();
    this.emit({ type: 'connect-failed', action: attempt.kind, message });
  }

  /**
   * A promoted host that fails before its game comes back up has nothing to
   * show: return to the menu. Returns false when that doesn't apply.
   */
  private abandonKeptMountedRecovery(attempt: ConnectAttempt, message: string): boolean {
    if (!attempt.keepGameMounted || attempt.keptMountedGameUp) return false;
    this.localRecovery = 'none';
    this.peerConnectionStatus = 'connected';
    this.lobbyError = message;
    if (this.transport === attempt.transport) this.transport = null;
    this.myPeerId = null;
    attempt.transport.stop();
    this.resetToMenu(this.deps.persistence.enabled);
    return true;
  }

  private savedSessionFor(
    attempt: ConnectAttempt,
    fields: {
      roomCode: number;
      authority: SessionAuthority;
      isHost: boolean;
      matchInstanceId: string;
      matchStartedAt: number;
    },
  ): SavedSession {
    const { mode, playerName, relayHost, relayPort } = attempt.options;
    return {
      mode,
      roomCode: fields.roomCode,
      playerName,
      relayHost,
      relayPort,
      ...fields.authority,
      isHost: fields.isHost,
      matchInstanceId: fields.matchInstanceId,
      matchStartedAt: fields.matchStartedAt,
      savedAt: this.now(),
    };
  }

  private onLobbyMessage(message: string): void {
    try {
      const msg = JSON.parse(message) as { type?: string };
      if (msg.type === 'LOBBY_KICK' && this.screen.type === 'lobby') {
        this.emit({ type: 'leave-requested' });
      }
    } catch {
      // not a JSON lobby control message — ignore
    }
  }

  private onConnectControl(attempt: ConnectAttempt, msg: SessionControlMessage): void {
    if (this.applyConnectionSignal(msg, this.session)) return;
    switch (msg.type) {
      case 'player-kicked':
        this.settleRoom(attempt);
        this.emit({ type: 'leave-requested' });
        break;
      case 'room-created':
        this.onRoomCreated(attempt, msg);
        break;
      case 'lobby-update':
        this.onConnectLobbyUpdate(attempt, msg);
        break;
      case 'game-started':
        this.onConnectGameStarted(attempt, msg);
        break;
      case 'authority-committed':
        this.onAuthorityCommitted(attempt, msg);
        break;
      case 'superseded-host':
        this.onSupersededHost(attempt, msg);
        break;
      case 'room-error':
        this.onConnectRoomError(attempt, msg);
        break;
    }
  }

  private onRoomCreated(attempt: ConnectAttempt, msg: SessionControlMessage): void {
    this.settleRoom(attempt);
    attempt.roomCode = msg.roomCode as number;
    attempt.roomAuthority = authorityFromMessage(msg) ?? attempt.roomAuthority;
    if (!attempt.keepGameMounted) {
      this.screen = { type: 'lobby', roomCode: attempt.roomCode, isHost: true };
    }
    this.lobbyError = null;
    this.emit({ type: 'room-created', roomCode: attempt.roomCode, keepGameMounted: attempt.keepGameMounted });
    this.emitState();
    if (attempt.options.autoStart && this.pendingResume) {
      attempt.transport.startGame({
        textToSpeechEnabled: attempt.textToSpeechEnabled,
        resume: {
          state: this.pendingResume.state,
          board: this.pendingResume.board,
        },
      });
    }
  }

  private onConnectLobbyUpdate(attempt: ConnectAttempt, msg: SessionControlMessage): void {
    this.settleRoom(attempt);
    attempt.roomAuthority = authorityFromMessage(msg) ?? attempt.roomAuthority;
    this.lobbyPlayers = msg.players as SessionLobbyPlayer[];
    this.lobbyError = null;
    this.emitState();
    if (attempt.action !== 'create' && !attempt.joinLobbyNotified) {
      attempt.joinLobbyNotified = true;
      this.emit({ type: 'join-lobby-ready', roomCode: attempt.action.join });
    }
  }

  private onConnectGameStarted(attempt: ConnectAttempt, msg: SessionControlMessage): void {
    this.attachGameTransport(attempt.transport, msg, attempt.roomCode, {
      isActive: () => !this.isCancelledAttempt(attempt),
      onFirstUpdate: (gameScreen) => {
        attempt.keptMountedGameUp = true;
        this.localRecovery = 'none';
        if (this.screen.type === 'lobby') {
          this.pendingGameScreen = gameScreen;
          this.lobbyFadingOut = true;
        } else {
          this.screen = gameScreen;
        }
        this.emitState();
      },
    });
    if (this.deps.persistence.enabled) {
      const authority =
        authorityFromMessage(msg) ??
        attempt.roomAuthority ?? {
          roomId: createRoomId(),
          epoch: 1,
          leaderId: createLeaderId(),
        };
      attempt.roomAuthority = authority;
      const nextSession = this.savedSessionFor(attempt, {
        roomCode: attempt.roomCode,
        authority,
        isHost: attempt.action === 'create',
        matchInstanceId: this.matchRecorder.getMatchId() ?? authority.roomId,
        matchStartedAt: this.matchRecorder.getMatchStartedAt(),
      });
      this.matchRecorder.setMatchId(nextSession.matchInstanceId);
      this.session = nextSession;
    }
    this.emitState();
  }

  private onAuthorityCommitted(attempt: ConnectAttempt, msg: SessionControlMessage): void {
    const incomingAuthority = authorityFromMessage(msg);
    const current = this.session;
    if (
      !incomingAuthority ||
      !current ||
      incomingAuthority.roomId !== current.roomId ||
      incomingAuthority.epoch <= current.epoch
    ) return;
    attempt.roomAuthority = incomingAuthority;
    this.adoptSession({ ...current, ...incomingAuthority });
    this.emitState();
  }

  /** A higher-authority host took the room: rejoin it as a guest. */
  private onSupersededHost(attempt: ConnectAttempt, msg: SessionControlMessage): void {
    const incomingAuthority = authorityFromMessage(msg);
    const code = typeof msg.roomCode === 'number' ? msg.roomCode : attempt.roomCode;
    if (!incomingAuthority || !isLocalSessionMode(attempt.options.mode) || code <= 0) return;
    const reconnectSession = this.savedSessionFor(attempt, {
      roomCode: code,
      authority: incomingAuthority,
      isHost: false,
      matchInstanceId: this.session?.matchInstanceId ?? incomingAuthority.roomId,
      matchStartedAt: this.session?.matchStartedAt ?? this.matchRecorder.getMatchStartedAt(),
    });
    this.reconnect(reconnectSession, {
      keepGameMounted: true,
      promoteDelayMs: this.timings.demotionPromoteGraceMs,
      textToSpeechEnabled: attempt.textToSpeechEnabled,
    });
  }

  private onConnectRoomError(attempt: ConnectAttempt, msg: SessionControlMessage): void {
    this.settleRoom(attempt);
    const message = msg.message as string;
    if (this.abandonKeptMountedRecovery(attempt, message)) return;
    if (this.screen.type === 'lobby' && !this.screen.isHost) {
      this.emit({ type: 'leave-requested' });
      return;
    }
    this.recordConnectFailure(attempt, message);
    this.emitState();
  }

  promoteToHost(session: SavedSession): void {
    if (this.disposed) return;
    const authority = pickAuthority(session);
    const candidate = !session.isHost;
    const inMemorySnapshot: SavedSnapshot | null = this.gameSnapshot?.state
      ? {
          state: this.gameSnapshot.state,
          board: this.boardData,
          mode: session.mode,
          matchInstanceId: session.matchInstanceId,
          matchStartedAt: session.matchStartedAt,
          savedAt: this.now(),
        }
      : null;

    const hostFromSnapshot = (snapshot: SavedSnapshot): void => {
      this.connect('create', {
        mode: session.mode,
        playerName: session.playerName,
        relayHost: session.relayHost,
        relayPort: session.relayPort,
        resume: snapshot,
        requestedRoomCode: session.roomCode,
        autoStart: true,
        authority,
        candidate,
        keepGameMounted: true,
      });
    };

    if (inMemorySnapshot) {
      hostFromSnapshot(inMemorySnapshot);
      return;
    }

    const promoteGen = this.connectGeneration;
    void this.deps.persistence.loadSnapshot().then((snapshot) => {
      if (this.disposed || this.connectGeneration !== promoteGen) return;
      if (!snapshot || snapshot.mode !== session.mode) {
        this.disconnect();
        this.resetToMenu();
        return;
      }
      hostFromSnapshot(snapshot);
    });
  }

  private mountTransport(mode: SessionMode, role: 'host' | 'guest', relayHost: string, relayPort: string): SessionProvider {
    const transport = this.deps.createProvider(mode, role, this.deps.buildRelayWsUrl(relayHost, relayPort));
    this.transport = transport;
    this.emitState();
    return transport;
  }

  private bindOnlinePeerConnected(transport: SessionProvider, mode: SessionMode, isActive: () => boolean): void {
    transport.onPeerConnected(() => {
      if (!isActive() || isLocalSessionMode(mode)) return;
      this.peerConnectionStatus = 'connected';
      this.emitState();
    });
  }

  /** Attach the game client and board from a `game-started` control message. */
  private attachGameTransport(
    transport: SessionProvider,
    msg: SessionControlMessage,
    roomCode: number,
    options: {
      isActive: () => boolean;
      onBeforeFirstUpdate?: () => boolean;
      onFirstUpdate: (gameScreen: Extract<SessionScreen, { type: 'game' }>) => void;
      persistBoardMode?: SessionMode;
      preserveExistingBoard?: boolean;
    },
  ): void {
    const gameScreen: Extract<SessionScreen, { type: 'game' }> = {
      type: 'game',
      serverPeerId: msg.serverPeerId as string,
      roomCode,
      isResume: !!msg.isResume,
    };
    let gameMounted = false;
    createClient(transport, (state, pid, cu, cr, buzzWindowReceivedAt) => {
      if (!options.isActive()) return;
      const firstUpdate = !gameMounted;
      if (firstUpdate) {
        if (options.onBeforeFirstUpdate && !options.onBeforeFirstUpdate()) return;
        gameMounted = true;
      }
      this.handleStateUpdate(state, pid, cu, cr, buzzWindowReceivedAt);
      if (firstUpdate) options.onFirstUpdate(gameScreen);
    });
    const board = (msg.board as GameData) ?? null;
    if (board) {
      this.boardData = board;
      if (options.persistBoardMode && this.matchRecorder.isPersistenceStarted()) {
        void this.deps.persistence.saveSnapshotBoard(board, options.persistBoardMode);
      }
    } else if (!options.preserveExistingBoard) {
      this.boardData = null;
    }
    this.matchRecorder.setGameNumber(board?.gameNumber ?? null);
  }

  private resetToMenu(clearSavedSession = true): void {
    this.session = null;
    this.pendingResume = null;
    this.pendingGameScreen = null;
    this.lobbyFadingOut = false;
    if (clearSavedSession) void this.deps.persistence.clearSession();
    this.refreshResumeAvailable();
    this.screen = { type: 'menu' };
    this.emitState();
  }

  private clearReconnectTimers(run: ReconnectRun): void {
    if (run.timer != null) { clearTimeout(run.timer); run.timer = null; }
    if (run.welcomeTimer != null) { clearTimeout(run.welcomeTimer); run.welcomeTimer = null; }
    if (run.promoteTimer != null) { clearTimeout(run.promoteTimer); run.promoteTimer = null; }
  }

  /** Invalidate every in-flight create/join attempt and its timeout. */
  private supersedeAttempts(): void {
    this.connectGeneration += 1;
    this.clearConnectTimeout();
  }

  /** Stop the current transport and forget what it told us about the room. */
  private dropTransport(): void {
    this.transport?.stop();
    this.transport = null;
    this.myPeerId = null;
    this.lobbyPlayers = [];
    this.lobbyError = null;
  }

  /** Make `session` the live one, saving it once this match is persisted. */
  private adoptSession(session: SavedSession): void {
    this.session = session;
    if (this.matchRecorder.isPersistenceStarted()) {
      void this.deps.persistence.saveSession(session);
    }
  }

  /**
   * Liveness and screen-ready signals from the provider. Applies one when it
   * matches `session`'s authority (or no session exists yet). Returns false
   * for every other message type, so callers can handle those.
   */
  private applyConnectionSignal(msg: SessionControlMessage, session: SavedSession | null): boolean {
    let status: PeerConnectionStatus;
    switch (msg.type) {
      case 'host-liveness':
      case 'guest-liveness':
        status = isMissedLiveness(msg) ? 'remote-disconnected' : 'connected';
        break;
      case 'self-liveness':
        status = isMissedLiveness(msg) ? 'local-disconnected' : 'connected';
        break;
      case 'client-screen-ready':
        status = 'connected';
        break;
      default:
        return false;
    }
    if (!session || messageMatchesSessionAuthority(msg, session)) {
      this.peerConnectionStatus = status;
      this.emitState();
    }
    return true;
  }

  private clearConnectTimeout(): void {
    if (this.connectTimeout != null) {
      clearTimeout(this.connectTimeout);
      this.connectTimeout = null;
    }
  }

  private buildSnapshot(): SessionControllerState {
    return {
      screen: this.screen,
      transport: this.transport,
      myPeerId: this.myPeerId,
      session: this.session,
      pendingResumeBoard: this.pendingResume?.board ?? null,
      boardData: this.boardData,
      gameSnapshot: this.gameSnapshot,
      lobbyPlayers: this.lobbyPlayers,
      lobbyError: this.lobbyError,
      joinError: this.joinError,
      joinSearching: this.joinSearching,
      localRecovery: this.localRecovery,
      peerConnectionStatus: this.peerConnectionStatus,
      lobbyFadingOut: this.lobbyFadingOut,
      pendingGameScreen: this.pendingGameScreen,
      resumeAvailable: this.resumeAvailable,
    };
  }

  private emitState(): void {
    const snapshot = this.getState();
    for (const listener of this.stateListeners) {
      listener();
    }
    this.emit({ type: 'state-changed', state: snapshot });
  }

  private emit(event: SessionControllerEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}
