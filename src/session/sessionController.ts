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

interface ReconnectControl {
  cancelled: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  welcomeTimer: ReturnType<typeof setTimeout> | null;
  promoteTimer: ReturnType<typeof setTimeout> | null;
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

  private reconnectCtl: ReconnectControl | null = null;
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
    const ctl = this.reconnectCtl;
    if (!ctl) return;
    ctl.cancelled = true;
    if (ctl.timer != null) clearTimeout(ctl.timer);
    if (ctl.welcomeTimer != null) clearTimeout(ctl.welcomeTimer);
    if (ctl.promoteTimer != null) clearTimeout(ctl.promoteTimer);
    this.reconnectCtl = null;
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
    this.session = null;
    this.matchRecorder.setMatchId(null);
    this.pendingResume = null;
    this.pendingGameScreen = null;
    this.lobbyFadingOut = false;
    if (this.deps.persistence.enabled) void this.deps.persistence.clearSession();
    this.refreshResumeAvailable();
    this.screen = { type: 'menu' };
    this.emitState();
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
    const promoteAfter = shouldPromote ? this.now() + promoteDelayMs : null;

    const ctl: ReconnectControl = {
      cancelled: false,
      timer: null,
      welcomeTimer: null,
      promoteTimer: null,
    };
    this.reconnectCtl = ctl;
    if (!keepGameMounted) {
      this.screen = { type: 'reconnecting', roomCode: session.roomCode };
      this.emitState();
    }

    const isActiveReconnect = () => !this.disposed && this.reconnectCtl === ctl && !ctl.cancelled;

    const finishReconnect = () => {
      if (ctl.timer != null) {
        clearTimeout(ctl.timer);
        ctl.timer = null;
      }
      if (ctl.welcomeTimer != null) {
        clearTimeout(ctl.welcomeTimer);
        ctl.welcomeTimer = null;
      }
      if (ctl.promoteTimer != null) {
        clearTimeout(ctl.promoteTimer);
        ctl.promoteTimer = null;
      }
      if (this.reconnectCtl === ctl) this.reconnectCtl = null;
    };

    const promote = () => {
      if (!isActiveReconnect()) return;
      ctl.cancelled = true;
      finishReconnect();
      this.transport?.stop();
      this.transport = null;
      if (keepGameMounted) {
        this.localRecovery = 'promoting';
        if (!this.gameSnapshot?.state) {
          this.emitState();
        }
      }
      this.promoteToHost(session);
    };

    // Immediate promotion: skip creating a guest session that a 0ms timer would
    // immediately tear down.
    if (shouldPromote && promoteDelayMs === 0) {
      promote();
      return;
    }
    if (shouldPromote) {
      ctl.promoteTimer = setTimeout(promote, promoteDelayMs);
    }

    const giveUp = () => {
      if (!isActiveReconnect()) return;
      ctl.cancelled = true;
      finishReconnect();
      this.transport?.stop();
      this.transport = null;
      this.session = null;
      this.localRecovery = 'none';
      void this.deps.persistence.clearSession();
      this.refreshResumeAvailable();
      this.screen = { type: 'menu' };
      this.emitState();
    };

    const attempt = () => {
      if (!isActiveReconnect()) return;
      const transport = this.deps.createProvider(
        session.mode,
        'guest',
        this.deps.buildRelayWsUrl(session.relayHost, session.relayPort),
      );
      this.transport = transport;
      this.emitState();
      let settled = false;
      let syncingGame = false;

      const clearWelcomeTimeout = () => {
        if (ctl.welcomeTimer != null) {
          clearTimeout(ctl.welcomeTimer);
          ctl.welcomeTimer = null;
        }
      };

      const retry = () => {
        if (!isActiveReconnect() || settled) return;
        settled = true;
        clearWelcomeTimeout();
        transport.stop();
        if (promoteAfter != null && this.now() >= promoteAfter) {
          promote();
          return;
        }
        ctl.timer = setTimeout(attempt, this.timings.reconnectRetryMs);
      };

      ctl.welcomeTimer = setTimeout(
        retry,
        isLocal ? this.timings.localConnectionTimeoutMs : this.timings.connectionTimeoutMs,
      );

      transport.onError(() => {
        if (this.disposed || this.transport !== transport) return;
        if (!settled) {
          if (isActiveReconnect()) retry();
        } else {
          this.handleSocketLost();
        }
      });

      transport.onPeerDisconnected(() => {
        if (this.disposed || this.transport !== transport) return;
        if (isActiveReconnect()) {
          retry();
          return;
        }
        this.handlePeerDisconnected();
      });

      transport.onPeerConnected(() => {
        if (this.disposed || this.transport !== transport) return;
        if (!isLocal) {
          this.peerConnectionStatus = 'connected';
          this.emitState();
        }
      });

      transport.onControlMessage((msg) => {
        if (this.disposed || this.transport !== transport) return;
        if (this.applyConnectionSignal(msg, this.session ?? session)) return;
        switch (msg.type) {
          case 'player-kicked':
            finishReconnect();
            this.emit({ type: 'leave-requested' });
            break;
          case 'game-started': {
            if (!isActiveReconnect()) return;
            const incomingAuthority = authorityFromMessage(msg);
            if (
              incomingAuthority &&
              isStaleAuthorityForSession(incomingAuthority, session)
            ) {
              retry();
              return;
            }
            if (syncingGame) break;
            syncingGame = true;
            if (ctl.timer != null) clearTimeout(ctl.timer);
            clearWelcomeTimeout();

            const joinedSession = rejoinedSession(session, incomingAuthority);
            const gameScreen: Extract<SessionScreen, { type: 'game' }> = {
              type: 'game',
              serverPeerId: msg.serverPeerId as string,
              roomCode: session.roomCode,
              isResume: !!msg.isResume,
            };

            let gameMounted = false;
            ctl.timer = setTimeout(() => {
              ctl.timer = null;
              retry();
            }, this.timings.connectionTimeoutMs);

            createClient(transport, (state, pid, cu, cr, buzzWindowReceivedAt) => {
              if (this.disposed || this.transport !== transport) return;
              const firstUpdate = !gameMounted;
              if (firstUpdate) {
                if (!isActiveReconnect() || settled) return;
                gameMounted = true;
                settled = true;
                finishReconnect();
                this.localRecovery = 'none';
                this.peerConnectionStatus = 'connected';
                this.adoptSession(joinedSession);
              }
              this.handleStateUpdate(state, pid, cu, cr, buzzWindowReceivedAt);
              if (firstUpdate) {
                this.screen = gameScreen;
                this.emitState();
                if (keepGameMounted) {
                  transport.send(msg.serverPeerId as string, JSON.stringify({ type: 'CLIENT_SCREEN_READY' }));
                }
              }
            });

            const board = (msg.board as GameData) ?? null;
            if (board) {
              this.boardData = board;
              if (this.matchRecorder.isPersistenceStarted()) {
                void this.deps.persistence.saveSnapshotBoard(board, joinedSession.mode);
              }
            }
            this.matchRecorder.setGameNumber(board?.gameNumber ?? null);
            this.emitState();
            break;
          }
          case 'lobby-update': {
            if (!isActiveReconnect()) return;
            const incomingAuthority = authorityFromMessage(msg);
            if (
              incomingAuthority &&
              isStaleAuthorityForSession(incomingAuthority, session)
            ) {
              retry();
              return;
            }
            settled = true;
            clearWelcomeTimeout();
            finishReconnect();
            this.localRecovery = 'none';
            this.peerConnectionStatus = 'connected';
            this.adoptSession(rejoinedSession(session, incomingAuthority));
            this.lobbyPlayers = msg.players as SessionLobbyPlayer[];
            this.screen = { type: 'lobby', roomCode: session.roomCode, isHost: false };
            this.emitState();
            break;
          }
          case 'room-error':
            if (!isActiveReconnect()) return;
            if (isLocal) {
              retry();
            } else {
              settled = true;
              clearWelcomeTimeout();
              giveUp();
            }
            break;
        }
      });

      void transport.ready.then((peerId) => {
        if (!isActiveReconnect()) {
          transport.stop();
          return;
        }
        this.myPeerId = peerId;
        transport.joinRoom(session.roomCode, session.playerName, pickAuthority(session));
      });
    };

    attempt();
  }

  connect(action: 'create' | { join: number }, options: SessionConnectOptions): void {
    if (this.disposed) return;
    const { mode, playerName, relayHost, relayPort } = options;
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

    const attemptGen = this.connectGeneration;
    const isCancelled = () =>
      this.disposed ||
      this.connectGeneration !== attemptGen ||
      (options.isCancelled?.() ?? false);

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

    let roomCode = action !== 'create' ? action.join : 0;
    let roomAuthority = options.authority ?? null;

    if (action === 'create' && !keepGameMounted) {
      this.screen = { type: 'lobby', roomCode: 0, isHost: true };
    }

    const transport = this.deps.createProvider(
      mode,
      action === 'create' ? 'host' : 'guest',
      this.deps.buildRelayWsUrl(relayHost, relayPort),
    );
    this.transport = transport;
    this.emitState();

    let keptMountedGameUp = false;
    const abandonKeptMountedRecovery = (message: string): boolean => {
      if (!keepGameMounted || keptMountedGameUp) return false;
      this.session = null;
      this.pendingResume = null;
      this.pendingGameScreen = null;
      this.lobbyFadingOut = false;
      this.localRecovery = 'none';
      this.peerConnectionStatus = 'connected';
      this.lobbyError = message;
      if (this.deps.persistence.enabled) void this.deps.persistence.clearSession();
      this.refreshResumeAvailable();
      this.screen = { type: 'menu' };
      if (this.transport === transport) this.transport = null;
      this.myPeerId = null;
      transport.stop();
      this.emitState();
      return true;
    };

    const actionKind = action === 'create' ? 'create' : 'join';
    /** A failed join reports on the join screen; a failed create in the lobby. */
    const recordFailure = (message: string): void => {
      if (actionKind === 'join') {
        this.joinSearching = false;
        this.joinError = message;
      } else {
        this.lobbyError = message;
      }
    };
    const notifyFailure = (message: string): void => {
      this.emitState();
      this.emit({ type: 'connect-failed', action: actionKind, message });
    };

    transport.onError((err) => {
      if (isCancelled()) return;
      this.deps.onWarn?.(`Session ${actionKind} failed in ${mode} mode: ${err}`);
      if (abandonKeptMountedRecovery(err)) return;
      if (this.screen.type === 'lobby' && !this.screen.isHost) {
        this.emit({ type: 'leave-requested' });
        return;
      }
      if (this.screen.type === 'game') {
        this.handleSocketLost();
        return;
      }
      recordFailure(err);
      notifyFailure(err);
    });

    transport.onPeerDisconnected(() => {
      if (isCancelled()) return;
      this.handlePeerDisconnected();
    });

    transport.onPeerConnected(() => {
      if (isCancelled()) return;
      if (!isLocalSessionMode(mode)) {
        this.peerConnectionStatus = 'connected';
        this.emitState();
      }
    });

    let roomSettled = false;
    let joinLobbyNotified = false;
    const timeout = setTimeout(() => {
      if (this.connectTimeout === timeout) this.connectTimeout = null;
      if (isCancelled() || roomSettled) return;
      const err = this.deps.connectionTimeoutMessage(mode);
      this.deps.onWarn?.(`Session ${actionKind} timed out in ${mode} mode`);
      if (abandonKeptMountedRecovery(err)) return;
      recordFailure(err);
      transport.stop();
      notifyFailure(err);
    }, options.timeoutMs ?? this.timings.connectionTimeoutMs);
    this.connectTimeout = timeout;

    const clearAttemptTimeout = () => {
      clearTimeout(timeout);
      if (this.connectTimeout === timeout) this.connectTimeout = null;
    };

    transport.onMessage((_peerId, message) => {
      if (isCancelled()) return;
      try {
        const msg = JSON.parse(message) as { type?: string };
        if (msg.type === 'LOBBY_KICK' && this.screen.type === 'lobby') {
          this.emit({ type: 'leave-requested' });
        }
      } catch {
        // not a JSON lobby control message — ignore
      }
    });

    transport.onControlMessage((msg) => {
      if (isCancelled()) return;
      if (this.applyConnectionSignal(msg, this.session)) return;
      switch (msg.type) {
        case 'player-kicked':
          roomSettled = true;
          clearAttemptTimeout();
          this.emit({ type: 'leave-requested' });
          break;
        case 'room-created':
          roomSettled = true;
          clearAttemptTimeout();
          roomCode = msg.roomCode as number;
          roomAuthority = authorityFromMessage(msg) ?? roomAuthority;
          if (!keepGameMounted) {
            this.screen = { type: 'lobby', roomCode, isHost: true };
          }
          this.lobbyError = null;
          this.emit({ type: 'room-created', roomCode, keepGameMounted });
          this.emitState();
          if (options.autoStart && this.pendingResume) {
            transport.startGame({
              textToSpeechEnabled,
              resume: {
                state: this.pendingResume.state,
                board: this.pendingResume.board,
              },
            });
          }
          break;
        case 'lobby-update':
          roomSettled = true;
          clearAttemptTimeout();
          roomAuthority = authorityFromMessage(msg) ?? roomAuthority;
          this.lobbyPlayers = msg.players as SessionLobbyPlayer[];
          this.lobbyError = null;
          this.emitState();
          if (action !== 'create' && !joinLobbyNotified) {
            joinLobbyNotified = true;
            const joinedCode = action.join;
            this.emit({ type: 'join-lobby-ready', roomCode: joinedCode });
          }
          break;
        case 'game-started': {
          const gameScreen: Extract<SessionScreen, { type: 'game' }> = {
            type: 'game',
            serverPeerId: msg.serverPeerId as string,
            roomCode,
            isResume: !!msg.isResume,
          };
          let gameMounted = false;
          createClient(transport, (state, pid, cu, cr, buzzWindowReceivedAt) => {
            if (isCancelled()) return;
            this.handleStateUpdate(state, pid, cu, cr, buzzWindowReceivedAt);
            if (!gameMounted) {
              gameMounted = true;
              keptMountedGameUp = true;
              this.localRecovery = 'none';
              if (this.screen.type === 'lobby') {
                this.pendingGameScreen = gameScreen;
                this.lobbyFadingOut = true;
              } else {
                this.screen = gameScreen;
              }
              this.emitState();
            }
          });
          const board = (msg.board as GameData) ?? null;
          this.boardData = board;
          this.matchRecorder.setGameNumber(board?.gameNumber ?? null);
          if (this.deps.persistence.enabled) {
            roomAuthority =
              authorityFromMessage(msg) ??
              roomAuthority ?? {
                roomId: createRoomId(),
                epoch: 1,
                leaderId: createLeaderId(),
              };
            const nextSession: SavedSession = {
              mode,
              roomCode,
              playerName,
              relayHost,
              relayPort,
              roomId: roomAuthority.roomId,
              epoch: roomAuthority.epoch,
              leaderId: roomAuthority.leaderId,
              isHost: action === 'create',
              matchInstanceId: this.matchRecorder.getMatchId() ?? roomAuthority.roomId,
              matchStartedAt: this.matchRecorder.getMatchStartedAt(),
              savedAt: this.now(),
            };
            this.matchRecorder.setMatchId(nextSession.matchInstanceId);
            this.session = nextSession;
          }
          this.emitState();
          break;
        }
        case 'authority-committed': {
          const incomingAuthority = authorityFromMessage(msg);
          const current = this.session;
          if (
            !incomingAuthority ||
            !current ||
            incomingAuthority.roomId !== current.roomId ||
            incomingAuthority.epoch <= current.epoch
          ) break;
          roomAuthority = incomingAuthority;
          this.adoptSession({ ...current, ...incomingAuthority });
          this.emitState();
          break;
        }
        case 'superseded-host': {
          const incomingAuthority = authorityFromMessage(msg);
          const code = typeof msg.roomCode === 'number' ? msg.roomCode : roomCode;
          if (!incomingAuthority || !isLocalSessionMode(mode) || code <= 0) return;
          const reconnectSession: SavedSession = {
            mode,
            roomCode: code,
            playerName,
            relayHost,
            relayPort,
            roomId: incomingAuthority.roomId,
            epoch: incomingAuthority.epoch,
            leaderId: incomingAuthority.leaderId,
            isHost: false,
            matchInstanceId: this.session?.matchInstanceId ?? incomingAuthority.roomId,
            matchStartedAt: this.session?.matchStartedAt ?? this.matchRecorder.getMatchStartedAt(),
            savedAt: this.now(),
          };
          this.reconnect(reconnectSession, {
            keepGameMounted: true,
            promoteDelayMs: this.timings.demotionPromoteGraceMs,
            textToSpeechEnabled,
          });
          break;
        }
        case 'room-error':
          roomSettled = true;
          clearAttemptTimeout();
          if (abandonKeptMountedRecovery(msg.message as string)) return;
          if (this.screen.type === 'lobby' && !this.screen.isHost) {
            this.emit({ type: 'leave-requested' });
            return;
          }
          recordFailure(msg.message as string);
          this.emitState();
          break;
      }
    });

    void transport.ready.then((peerId) => {
      if (isCancelled()) {
        transport.stop();
        return;
      }
      if (action === 'create') clearAttemptTimeout();
      this.myPeerId = peerId;
      if (action === 'create') {
        transport.createRoom(
          playerName,
          options.requestedRoomCode,
          roomAuthority ?? undefined,
          options.candidate ? { candidate: true } : undefined,
        );
      } else {
        transport.joinRoom(action.join, playerName, roomAuthority ?? undefined);
      }
    }).catch((error: unknown) => {
      if (isCancelled()) return;
      const message = error instanceof Error ? error.message : 'Could not start session';
      if (abandonKeptMountedRecovery(message)) return;
      recordFailure(message);
      notifyFailure(message);
    });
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

    if (inMemorySnapshot) {
      this.connect('create', {
        mode: session.mode,
        playerName: session.playerName,
        relayHost: session.relayHost,
        relayPort: session.relayPort,
        resume: inMemorySnapshot,
        requestedRoomCode: session.roomCode,
        autoStart: true,
        authority,
        candidate,
        keepGameMounted: true,
      });
      return;
    }

    const promoteGen = this.connectGeneration;
    void this.deps.persistence.loadSnapshot().then((snapshot) => {
      if (this.disposed || this.connectGeneration !== promoteGen) return;
      if (!snapshot || snapshot.mode !== session.mode) {
        this.disconnect();
        this.session = null;
        this.pendingResume = null;
        this.pendingGameScreen = null;
        this.lobbyFadingOut = false;
        void this.deps.persistence.clearSession();
        this.refreshResumeAvailable();
        this.screen = { type: 'menu' };
        this.emitState();
        return;
      }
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
    });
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
