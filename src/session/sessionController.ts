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
import type { MatchPlayerResult, MatchResult } from './matchHistory';
import { buildGameKey, computeWinnerNames } from './matchKey';
import {
  CONNECTION_TIMEOUT_MS,
  DEMOTION_PROMOTE_GRACE_MS,
  LOCAL_CONNECTION_TIMEOUT_MS,
  LOCAL_FAILOVER_PROMOTE_MS,
  RECONNECT_RETRY_MS,
  RETURNING_GUEST_PROMOTE_MS,
} from './timings';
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
  type SessionMode,
  type SessionProvider,
} from './sessionProvider';
import type { SavedSession, SavedSnapshot } from './sessionStore';

export type LocalRecoveryState = 'none' | 'reconnecting' | 'promoting';
export type PeerConnectionStatus = 'connected' | 'remote-disconnected' | 'local-disconnected';

export interface SessionLobbyPlayer {
  peerId: string;
  name: string;
  isHost: boolean;
}

export interface SessionGameSnapshot {
  state: GameState;
  playerId: string | null;
  canUndo?: boolean;
  canRedo?: boolean;
  buzzWindowReceivedAt?: number | null;
}

export type SessionScreen =
  | { type: 'menu' }
  | { type: 'join' }
  | { type: 'lobby'; roomCode: number; isHost: boolean }
  | { type: 'reconnecting'; roomCode: number }
  | { type: 'game'; serverPeerId: string; roomCode: number; isResume?: boolean }
  | { type: 'history' };

export interface SessionTimings {
  connectionTimeoutMs: number;
  localConnectionTimeoutMs: number;
  reconnectRetryMs: number;
  localFailoverPromoteMs: number;
  demotionPromoteGraceMs: number;
  returningGuestPromoteMs: number;
}

export const DEFAULT_SESSION_TIMINGS: SessionTimings = {
  connectionTimeoutMs: CONNECTION_TIMEOUT_MS,
  localConnectionTimeoutMs: LOCAL_CONNECTION_TIMEOUT_MS,
  reconnectRetryMs: RECONNECT_RETRY_MS,
  localFailoverPromoteMs: LOCAL_FAILOVER_PROMOTE_MS,
  demotionPromoteGraceMs: DEMOTION_PROMOTE_GRACE_MS,
  returningGuestPromoteMs: RETURNING_GUEST_PROMOTE_MS,
};

export interface SessionPersistenceStore {
  enabled: boolean;
  saveSession: (session: SavedSession) => Promise<void> | void;
  clearSession: () => Promise<void> | void;
  saveInitialSnapshot: (
    state: GameState,
    board: GameData | null,
    mode: SessionMode,
    matchInstanceId: string,
    matchStartedAt: number,
  ) => Promise<void> | void;
  saveSnapshotState: (
    state: GameState,
    matchInstanceId: string,
    matchStartedAt: number,
  ) => void;
  saveSnapshotBoard: (board: GameData | null, mode: SessionMode) => Promise<void> | void;
  clearSnapshot: () => Promise<void> | void;
  loadSnapshot: () => Promise<SavedSnapshot | null>;
  recordMatch: (match: MatchResult) => Promise<MatchResult[]>;
  recordOngoingMatch: (match: Omit<MatchResult, 'status'>) => Promise<MatchResult[]>;
}

export interface SessionControllerDeps {
  createProvider: (mode: SessionMode, role: 'host' | 'guest', relayUrl: string) => SessionProvider;
  buildRelayWsUrl: (host: string, port: string) => string;
  connectionTimeoutMessage: (mode: SessionMode) => string;
  persistence: SessionPersistenceStore;
  timings?: Partial<SessionTimings>;
  now?: () => number;
  onWarn?: (message: string) => void;
}

export interface SessionConnectOptions {
  mode: SessionMode;
  playerName: string;
  relayHost: string;
  relayPort: string;
  textToSpeechEnabled?: boolean;
  resume?: SavedSnapshot;
  requestedRoomCode?: number;
  autoStart?: boolean;
  authority?: SessionAuthority;
  candidate?: boolean;
  keepGameMounted?: boolean;
  timeoutMs?: number;
  isCancelled?: () => boolean;
}

export interface SessionReconnectOptions {
  keepGameMounted?: boolean;
  promoteDelayMs?: number;
  textToSpeechEnabled?: boolean;
}

export interface SessionControllerState {
  screen: SessionScreen;
  transport: SessionProvider | null;
  myPeerId: string | null;
  session: SavedSession | null;
  boardData: GameData | null;
  gameSnapshot: SessionGameSnapshot | null;
  lobbyPlayers: SessionLobbyPlayer[];
  lobbyError: string | null;
  joinError: string | null;
  joinSearching: boolean;
  localRecovery: LocalRecoveryState;
  peerConnectionStatus: PeerConnectionStatus;
  lobbyFadingOut: boolean;
  pendingGameScreen: Extract<SessionScreen, { type: 'game' }> | null;
  resumeAvailable: boolean;
}

export type SessionControllerEvent =
  | { type: 'state-changed'; state: SessionControllerState }
  | { type: 'join-lobby-ready'; roomCode: number }
  | { type: 'room-created'; roomCode: number; keepGameMounted: boolean }
  | { type: 'connect-failed'; action: 'create' | 'join'; message: string }
  | { type: 'leave-requested' }
  | { type: 'matches-updated'; matches: MatchResult[] };

interface ReconnectControl {
  cancelled: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  promoteTimer: ReturnType<typeof setTimeout> | null;
}

export class SessionController {
  private readonly deps: SessionControllerDeps;
  private readonly timings: SessionTimings;
  private readonly now: () => number;
  private readonly listeners = new Set<(event: SessionControllerEvent) => void>();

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

  private matchId: string | null = null;
  private matchStartedAt: number;
  private gameNumber: number | null = null;
  private persistenceStarted = false;
  private reconnectCtl: ReconnectControl | null = null;
  private lastTtsEnabled = false;

  constructor(deps: SessionControllerDeps) {
    this.deps = deps;
    this.timings = { ...DEFAULT_SESSION_TIMINGS, ...(deps.timings ?? {}) };
    this.now = deps.now ?? (() => Date.now());
    this.matchStartedAt = this.now();
  }

  subscribe(listener: (event: SessionControllerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): SessionControllerState {
    return {
      screen: this.screen,
      transport: this.transport,
      myPeerId: this.myPeerId,
      session: this.session,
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

  setScreen(screen: SessionScreen): void {
    this.screen = screen;
    this.emitState();
  }

  setJoinSearching(searching: boolean): void {
    this.joinSearching = searching;
    this.emitState();
  }

  completeLobbyFadeOut(): void {
    this.lobbyFadingOut = false;
    if (this.pendingGameScreen) {
      this.screen = this.pendingGameScreen;
      this.pendingGameScreen = null;
    }
    this.emitState();
  }

  cancelReconnect(): void {
    const ctl = this.reconnectCtl;
    if (!ctl) return;
    ctl.cancelled = true;
    if (ctl.timer != null) clearTimeout(ctl.timer);
    if (ctl.promoteTimer != null) clearTimeout(ctl.promoteTimer);
    this.reconnectCtl = null;
  }

  disconnect(): void {
    this.transport?.stop();
    this.transport = null;
    this.myPeerId = null;
    this.lobbyPlayers = [];
    this.lobbyError = null;
    this.localRecovery = 'none';
    this.peerConnectionStatus = 'connected';
    this.emitState();
  }

  dispose(): void {
    this.cancelReconnect();
    this.transport?.stop();
    this.transport = null;
    this.listeners.clear();
  }

  refreshResumeAvailable(): void {
    if (!this.deps.persistence.enabled) return;
    void this.deps.persistence.loadSnapshot().then((snapshot) => {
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
    this.gameSnapshot = {
      state,
      playerId: pid,
      ...(canUndo != null ? { canUndo } : {}),
      ...(canRedo != null ? { canRedo } : {}),
      ...(buzzWindowReceivedAt !== undefined ? { buzzWindowReceivedAt } : {}),
    };

    if (!this.deps.persistence.enabled) {
      this.emitState();
      return;
    }

    const localPlayerName =
      (pid ? state.players[pid]?.name : undefined) ??
      this.session?.playerName;

    if (state.status === 'GAME_OVER') {
      const finishingSession = this.session;
      this.persistenceStarted = false;
      this.session = null;
      this.resumeAvailable = false;
      void this.deps.persistence.clearSession();
      void this.deps.persistence.clearSnapshot();

      const players: MatchPlayerResult[] = Object.values(state.players).map(p => ({
        name: p.name,
        score: p.score,
        correct: p.correct,
        incorrect: p.incorrect,
        buzzCount: p.buzzCount,
        firstBuzzCount: p.firstBuzzCount,
        reactionMsTotal: p.reactionMsTotal,
        scoreHistory: p.scoreHistory,
        finalWager: state.finalWagers?.[p.id],
      }));
      const gameKey = buildGameKey(this.gameNumber, players, localPlayerName);
      const matchInstanceId =
        this.matchId ??
        finishingSession?.matchInstanceId ??
        createRoomId();
      this.matchId = matchInstanceId;

      void this.deps.persistence.recordMatch({
        id: `${matchInstanceId}|completed`,
        matchInstanceId,
        status: 'completed',
        gameKey,
        ...(localPlayerName ? { localPlayerName } : {}),
        startedAt: this.matchStartedAt,
        finishedAt: this.now(),
        gameNumber: this.gameNumber,
        players,
        winnerNames: computeWinnerNames(players),
      }).then((matches) => {
        this.emit({ type: 'matches-updated', matches });
      });
    } else {
      const matchInstanceId =
        this.matchId ??
        this.session?.matchInstanceId ??
        createRoomId();
      if (!this.matchId) {
        this.matchId = matchInstanceId;
        this.matchStartedAt = this.session?.matchStartedAt ?? this.now();
      }
      if (!this.persistenceStarted) {
        this.persistenceStarted = true;
        const activeSession = this.session;
        if (activeSession) void this.deps.persistence.saveSession(activeSession);
        void this.deps.persistence.saveInitialSnapshot(
          state,
          this.boardData,
          activeSession?.mode ?? 'online',
          matchInstanceId,
          this.matchStartedAt,
        );
      } else {
        this.deps.persistence.saveSnapshotState(state, matchInstanceId, this.matchStartedAt);
      }
      this.resumeAvailable = true;

      const players: MatchPlayerResult[] = Object.values(state.players).map(p => ({
        name: p.name,
        score: p.score,
        correct: p.correct,
        incorrect: p.incorrect,
        buzzCount: p.buzzCount,
        firstBuzzCount: p.firstBuzzCount,
        reactionMsTotal: p.reactionMsTotal,
        scoreHistory: p.scoreHistory,
      }));
      const gameKey = buildGameKey(this.gameNumber, players, localPlayerName);
      void this.deps.persistence.recordOngoingMatch({
        id: `${matchInstanceId}|ongoing`,
        matchInstanceId,
        gameKey,
        ...(localPlayerName ? { localPlayerName } : {}),
        startedAt: this.matchStartedAt,
        finishedAt: 0,
        gameNumber: this.gameNumber,
        players,
        winnerNames: [],
        state,
        board: this.boardData,
        mode: this.session?.mode ?? 'online',
      }).then((matches) => {
        this.emit({ type: 'matches-updated', matches });
      });
    }

    this.emitState();
  }

  handleSocketLost(): void {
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

    this.transport?.stop();
    this.transport = null;
    this.myPeerId = null;
    this.lobbyPlayers = [];
    this.lobbyError = null;
    this.peerConnectionStatus = keepGameMounted ? 'remote-disconnected' : 'connected';
    this.localRecovery = keepGameMounted ? 'reconnecting' : 'none';

    const shouldPromote = isLocal && !session.isHost;
    const promoteDelayMs = options.promoteDelayMs ?? this.timings.localFailoverPromoteMs;
    const promoteAfter = shouldPromote ? this.now() + promoteDelayMs : null;

    const ctl: ReconnectControl = {
      cancelled: false,
      timer: null,
      promoteTimer: null,
    };
    this.reconnectCtl = ctl;
    if (!keepGameMounted) {
      this.screen = { type: 'reconnecting', roomCode: session.roomCode };
    }
    this.emitState();

    const isActiveReconnect = () => this.reconnectCtl === ctl && !ctl.cancelled;

    const finishReconnect = () => {
      if (ctl.timer != null) {
        clearTimeout(ctl.timer);
        ctl.timer = null;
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
        this.emitState();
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
      let settled = false;
      let syncingGame = false;

      const retry = () => {
        if (!isActiveReconnect() || settled) return;
        settled = true;
        clearTimeout(welcomeTimeout);
        transport.stop();
        if (promoteAfter != null && this.now() >= promoteAfter) {
          promote();
          return;
        }
        ctl.timer = setTimeout(attempt, this.timings.reconnectRetryMs);
      };

      const welcomeTimeout = setTimeout(
        retry,
        isLocal ? this.timings.localConnectionTimeoutMs : this.timings.connectionTimeoutMs,
      );

      transport.onError(() => {
        if (!isActiveReconnect()) return;
        if (!settled) retry();
        else this.handleSocketLost();
      });

      transport.onPeerDisconnected(() => {
        if (isActiveReconnect()) {
          retry();
          return;
        }
        this.handlePeerDisconnected();
      });

      transport.onPeerConnected(() => {
        if (!isActiveReconnect()) return;
        if (!isLocal) {
          this.peerConnectionStatus = 'connected';
          this.emitState();
        }
      });

      transport.onControlMessage((msg) => {
        if (!isActiveReconnect()) return;
        switch (msg.type) {
          case 'host-liveness':
            if (messageMatchesSessionAuthority(msg, session)) {
              this.peerConnectionStatus = isMissedLiveness(msg) ? 'remote-disconnected' : 'connected';
              this.emitState();
            }
            break;
          case 'self-liveness':
            if (messageMatchesSessionAuthority(msg, session)) {
              this.peerConnectionStatus = isMissedLiveness(msg) ? 'local-disconnected' : 'connected';
              this.emitState();
            }
            break;
          case 'player-kicked':
            finishReconnect();
            this.emit({ type: 'leave-requested' });
            break;
          case 'game-started': {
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
            clearTimeout(welcomeTimeout);

            const joinedSession: SavedSession = {
              ...session,
              ...(incomingAuthority ?? {}),
              isHost: false,
            };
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
              const firstUpdate = !gameMounted;
              if (firstUpdate) {
                if (!isActiveReconnect() || settled) return;
                gameMounted = true;
                settled = true;
                finishReconnect();
                this.localRecovery = 'none';
                this.peerConnectionStatus = 'connected';
                this.session = joinedSession;
                if (this.persistenceStarted) void this.deps.persistence.saveSession(joinedSession);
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
              if (this.persistenceStarted) {
                void this.deps.persistence.saveSnapshotBoard(board, joinedSession.mode);
              }
            }
            this.gameNumber = board?.gameNumber ?? null;
            this.emitState();
            break;
          }
          case 'lobby-update': {
            const incomingAuthority = authorityFromMessage(msg);
            if (
              incomingAuthority &&
              isStaleAuthorityForSession(incomingAuthority, session)
            ) {
              retry();
              return;
            }
            settled = true;
            clearTimeout(welcomeTimeout);
            finishReconnect();
            this.localRecovery = 'none';
            this.peerConnectionStatus = 'connected';
            const joinedSession: SavedSession = {
              ...session,
              ...(incomingAuthority ?? {}),
              isHost: false,
            };
            this.session = joinedSession;
            if (this.persistenceStarted) void this.deps.persistence.saveSession(joinedSession);
            this.lobbyPlayers = msg.players as SessionLobbyPlayer[];
            this.screen = { type: 'lobby', roomCode: session.roomCode, isHost: false };
            this.emitState();
            break;
          }
          case 'room-error':
            if (isLocal) {
              retry();
            } else {
              settled = true;
              clearTimeout(welcomeTimeout);
              giveUp();
            }
            break;
        }
      });

      void transport.ready.then((peerId) => {
        if (!isActiveReconnect()) return;
        this.myPeerId = peerId;
        transport.joinRoom(session.roomCode, session.playerName, pickAuthority(session));
      });
    };

    attempt();
  }

  connect(action: 'create' | { join: number }, options: SessionConnectOptions): void {
    const isCancelled = () => options.isCancelled?.() ?? false;
    const { mode, playerName, relayHost, relayPort } = options;
    const textToSpeechEnabled = options.textToSpeechEnabled ?? this.lastTtsEnabled;
    this.lastTtsEnabled = textToSpeechEnabled;

    this.cancelReconnect();
    const keepGameMounted =
      !!options.keepGameMounted &&
      action === 'create' &&
      isLocalSessionMode(mode) &&
      this.screen.type === 'game';

    if (keepGameMounted) {
      this.transport?.stop();
      this.transport = null;
      this.myPeerId = null;
      this.lobbyPlayers = [];
      this.lobbyError = null;
      this.localRecovery = 'promoting';
      this.peerConnectionStatus = 'remote-disconnected';
    } else {
      this.disconnect();
    }

    this.pendingResume = options.resume ?? null;
    this.pendingGameScreen = null;
    this.lobbyFadingOut = false;
    this.session = null;
    this.matchId = options.resume?.matchInstanceId ?? null;
    this.matchStartedAt = options.resume?.matchStartedAt ?? this.now();
    this.persistenceStarted = false;
    if (this.deps.persistence.enabled) void this.deps.persistence.clearSession();
    this.lobbyError = null;
    this.joinError = null;
    if (!keepGameMounted) this.peerConnectionStatus = 'connected';

    let roomCode = action !== 'create' ? action.join : 0;
    let roomAuthority = options.authority ?? null;

    if (action === 'create' && !keepGameMounted) {
      this.screen = { type: 'lobby', roomCode: 0, isHost: true };
    }
    this.emitState();

    const transport = this.deps.createProvider(
      mode,
      action === 'create' ? 'host' : 'guest',
      this.deps.buildRelayWsUrl(relayHost, relayPort),
    );
    this.transport = transport;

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

    transport.onError((err) => {
      if (isCancelled()) return;
      this.deps.onWarn?.(`Session ${action === 'create' ? 'create' : 'join'} failed in ${mode} mode: ${err}`);
      if (abandonKeptMountedRecovery(err)) return;
      if (this.screen.type === 'lobby' && !this.screen.isHost) {
        this.emit({ type: 'leave-requested' });
        return;
      }
      if (this.screen.type === 'game') {
        this.handleSocketLost();
        return;
      }
      if (action !== 'create') {
        this.joinSearching = false;
        this.joinError = err;
      } else {
        this.lobbyError = err;
      }
      this.emitState();
      this.emit({ type: 'connect-failed', action: action === 'create' ? 'create' : 'join', message: err });
    });

    transport.onPeerDisconnected(() => this.handlePeerDisconnected());

    transport.onPeerConnected(() => {
      if (!isLocalSessionMode(mode)) {
        this.peerConnectionStatus = 'connected';
        this.emitState();
      }
    });

    let roomSettled = false;
    const timeout = setTimeout(() => {
      if (isCancelled() || roomSettled) return;
      const err = this.deps.connectionTimeoutMessage(mode);
      this.deps.onWarn?.(`Session ${action === 'create' ? 'create' : 'join'} timed out in ${mode} mode`);
      if (abandonKeptMountedRecovery(err)) return;
      if (action !== 'create') {
        this.joinSearching = false;
        this.joinError = err;
      } else {
        this.lobbyError = err;
      }
      transport.stop();
      this.emitState();
      this.emit({ type: 'connect-failed', action: action === 'create' ? 'create' : 'join', message: err });
    }, options.timeoutMs ?? this.timings.connectionTimeoutMs);

    transport.onMessage((_peerId, message) => {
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
      switch (msg.type) {
        case 'host-liveness':
        case 'guest-liveness':
          if (!this.session || messageMatchesSessionAuthority(msg, this.session)) {
            this.peerConnectionStatus = isMissedLiveness(msg) ? 'remote-disconnected' : 'connected';
            this.emitState();
          }
          break;
        case 'self-liveness':
          if (!this.session || messageMatchesSessionAuthority(msg, this.session)) {
            this.peerConnectionStatus = isMissedLiveness(msg) ? 'local-disconnected' : 'connected';
            this.emitState();
          }
          break;
        case 'client-screen-ready':
          if (!this.session || messageMatchesSessionAuthority(msg, this.session)) {
            this.peerConnectionStatus = 'connected';
            this.emitState();
          }
          break;
        case 'player-kicked':
          roomSettled = true;
          clearTimeout(timeout);
          this.emit({ type: 'leave-requested' });
          break;
        case 'room-created':
          roomSettled = true;
          clearTimeout(timeout);
          roomCode = msg.roomCode as number;
          roomAuthority = authorityFromMessage(msg) ?? roomAuthority;
          if (!keepGameMounted) {
            this.screen = { type: 'lobby', roomCode, isHost: true };
          }
          this.lobbyError = null;
          this.emitState();
          this.emit({ type: 'room-created', roomCode, keepGameMounted });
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
          clearTimeout(timeout);
          roomAuthority = authorityFromMessage(msg) ?? roomAuthority;
          this.lobbyPlayers = msg.players as SessionLobbyPlayer[];
          this.lobbyError = null;
          this.emitState();
          if (action !== 'create') {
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
          this.gameNumber = board?.gameNumber ?? null;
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
              matchInstanceId: this.matchId ?? roomAuthority.roomId,
              matchStartedAt: this.matchStartedAt,
              savedAt: this.now(),
            };
            this.matchId = nextSession.matchInstanceId;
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
          const committedSession: SavedSession = { ...current, ...incomingAuthority };
          this.session = committedSession;
          if (this.deps.persistence.enabled && this.persistenceStarted) {
            void this.deps.persistence.saveSession(committedSession);
          }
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
            matchStartedAt: this.session?.matchStartedAt ?? this.matchStartedAt,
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
          clearTimeout(timeout);
          if (abandonKeptMountedRecovery(msg.message as string)) return;
          if (this.screen.type === 'lobby' && !this.screen.isHost) {
            this.emit({ type: 'leave-requested' });
            return;
          }
          if (action !== 'create') {
            this.joinSearching = false;
            this.joinError = msg.message as string;
          } else {
            this.lobbyError = msg.message as string;
          }
          this.emitState();
          break;
      }
    });

    void transport.ready.then((peerId) => {
      if (isCancelled()) {
        transport.stop();
        return;
      }
      if (action === 'create') clearTimeout(timeout);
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
      if (action === 'create') {
        this.lobbyError = message;
      } else {
        this.joinSearching = false;
        this.joinError = message;
      }
      this.emitState();
      this.emit({ type: 'connect-failed', action: action === 'create' ? 'create' : 'join', message });
    });
  }

  promoteToHost(session: SavedSession): void {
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

    void this.deps.persistence.loadSnapshot().then((snapshot) => {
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
      });
    });
  }

  private emitState(): void {
    this.emit({ type: 'state-changed', state: this.getState() });
  }

  private emit(event: SessionControllerEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}
