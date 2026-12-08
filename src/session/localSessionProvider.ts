import type { NearbyNetworkNativeModule, NearbyPeer } from 'nearby-network';
import { getRandomGameNumber, loadGame, loadGameIndex, type GameData } from '../data/gameLoader';
import { buildServerOptions, validateResumeState } from '../engine/gameSetup';
import { InProcessTransport } from '../engine/inProcessTransport';
import { createServer, type GameServer } from '../engine/server';
import type { Transport } from '../engine/transport';
import type { GameState } from '../engine/types';
import type { SessionControlMessage, SessionProvider, StartGameOptions } from './sessionProvider';
import { compareAuthority, compareAuthorityClaims, createLeaderId, createRoomId, nextEpoch, normalizeAuthorityStatus, normalizeEpoch, normalizeLeaderId, type AuthorityClaim, type AuthorityStatus, type SessionAuthority } from './sessionAuthority';

// Keep the wire version at v2 so older builds accept our hello. Newer builds
// advertise board preloading as a capability.
const PROTOCOL_VERSION = 2;
const SUPPORTED_PROTOCOL_VERSIONS = new Set([2, 3]);
const BOARD_PRELOAD_CAPABILITY = 'board-preload-v1';
const SERVER_PEER_ID = 'server';
const AUTHORITY_SCAN_MS = 1000;
/** How long a candidate host serves under the dead host's authority
 *  before committing it (epoch bump + fresh leaderId). Within the lease
 *  the original committed host wins on reappearance and the candidate
 *  silently demotes; a guest joining the candidate commits it early. */
const CANDIDATE_COMMIT_MS = 3000;
export type LocalRole = 'host' | 'guest';
type LivenessState = 'connected' | 'missed' | 'dead';

/** What differs between the local transports. Everything else (lobby,
 *  board preload, heartbeats, host authority and failover) is shared. */
export interface LocalTransportConfig {
  mode: 'bluetooth' | 'nearby';
  /** The Expo native module; null outside an iOS development build. */
  native: NearbyNetworkNativeModule | null;
  /** Transport name used in error messages, e.g. "Bluetooth". */
  label: string;
  /** Peer ids this device reports as host or guest. */
  hostPeerId: string;
  guestPeerId: string;
  /** Range a new room code is drawn from (see roomCodes.ts). */
  roomCodeMin: number;
  roomCodeMax: number;
  /** Bluetooth browse() takes the room code (it scans for a room-specific
   *  service UUID); the Multipeer module's browse() takes no arguments, and
   *  Expo rejects calls with extra arguments. */
  browseByRoomCode: boolean;
  /** Heartbeat cadence. Any gameplay traffic also refreshes liveness. */
  heartbeatMs: number;
  /** UI-only "peer looks gone" threshold (grays the player marker).
   *  Reconnect/promotion still waits for heartbeatTimeoutMs. */
  heartbeatMissedMs: number;
  heartbeatTimeoutMs: number;
}

type LocalControl = {
  __nearby: true;
  type: string;
  protocolVersion?: number;
  capabilities?: string[];
  playerName?: string;
  players?: Array<{ peerId: string; name: string; isHost: boolean }>;
  serverPeerId?: string;
  roomCode?: number;
  roomId?: string;
  epoch?: number;
  leaderId?: string;
  oldLeaderId?: string;
  authorityStatus?: string;
  board?: GameData | null;
  isResume?: boolean;
  startId?: number;
  message?: string;
  sentAt?: number;
  /** Host's authoritative view of whether it can hear the guest. */
  guestLivenessState?: LivenessState;
};

/** A specific game by number, else a random imported game, else Game 0. */
function pickGame(gameId?: number): GameData | null {
  if (gameId != null) return loadGame(gameId);
  const index = loadGameIndex();
  if (index.totalGames === 0) return loadGame(0);
  for (let i = 0; i < 5; i++) {
    const game = loadGame(getRandomGameNumber(index.totalGames));
    if (game) return game;
  }
  return null;
}

function playerNamesFromState(state: GameState | null): string[] {
  return state ? Object.values(state.players).map(player => player.name) : [];
}

function unrefTimer(timer: ReturnType<typeof setInterval>): void {
  (timer as { unref?: () => void }).unref?.();
}

function isControl(message: string): LocalControl | null {
  try {
    const value = JSON.parse(message) as LocalControl;
    return value.__nearby === true ? value : null;
  } catch {
    return null;
  }
}

function isClientScreenReady(message: string): boolean {
  try {
    return (JSON.parse(message) as { type?: string }).type === 'CLIENT_SCREEN_READY';
  } catch {
    return false;
  }
}

class LocalServerTransport implements Transport {
  private connectCbs: ((peerId: string, playerName?: string) => void)[] = [];
  private disconnectCbs: ((peerId: string) => void)[] = [];
  private messageCbs: ((peerId: string, message: string) => void)[] = [];

  constructor(
    private readonly localServer: InProcessTransport,
    private readonly sendRemote: (peerId: string, message: string) => void,
    private readonly stopRemote: () => void,
  ) {
    localServer.onPeerConnected((id, name) => this.connectCbs.forEach(cb => cb(id, name)));
    localServer.onPeerDisconnected(id => this.disconnectCbs.forEach(cb => cb(id)));
    localServer.onMessage((id, message) => this.messageCbs.forEach(cb => cb(id, message)));
  }

  advertise(_displayName: string): void {}
  discover(): void {}
  stop(): void { this.localServer.stop(); this.stopRemote(); }
  send(peerId: string, message: string): void {
    this.localServer.send(peerId, message);
    this.sendRemote(peerId, message);
  }
  broadcast(message: string): void {
    this.localServer.broadcast(message);
    this.sendRemote('*', message);
  }
  onPeerConnected(cb: (peerId: string, playerName?: string) => void): void { this.connectCbs.push(cb); }
  onPeerDisconnected(cb: (peerId: string) => void): void { this.disconnectCbs.push(cb); }
  onMessage(cb: (peerId: string, message: string) => void): void { this.messageCbs.push(cb); }
  connectRemote(peerId: string, playerName: string): void { this.connectCbs.forEach(cb => cb(peerId, playerName)); }
  disconnectRemote(peerId: string): void { this.disconnectCbs.forEach(cb => cb(peerId)); }
  deliverRemote(peerId: string, message: string): void { this.messageCbs.forEach(cb => cb(peerId, message)); }
}

/** Two-player room lifecycle over a local native link (Bluetooth or
 *  Multipeer). The host runs the game server in-process and relays the
 *  guest's traffic over the native link. */
export class LocalSessionProvider implements SessionProvider {
  readonly mode: LocalTransportConfig['mode'];
  readonly ready: Promise<string>;
  private readonly native: NearbyNetworkNativeModule | null;
  private closed = false;
  private roomCode = 0;
  private roomId = '';
  private epoch = 1;
  private leaderId = '';
  private authorityStatus: AuthorityStatus = 'active';
  private candidateCommitTimer: ReturnType<typeof setTimeout> | null = null;
  private playerName = '';
  private remotePeerId: string | null = null;
  private remotePlayerName: string | null = null;
  /** Retained after transport loss so the host can evict a disconnected
   *  seat and reject that player's automatic reconnect. */
  private lastRemotePlayerName: string | null = null;
  private kickedPlayerName: string | null = null;
  private hostAuthorityAccepted = false;
  private targetRoomCode: number | null = null;
  private localEndpoint: InProcessTransport | null = null;
  private localServer: InProcessTransport | null = null;
  private serverTransport: LocalServerTransport | null = null;
  private gameServer: GameServer | null = null;
  private phase: 'lobby' | 'playing' = 'lobby';
  private gameData: GameData | null = null;
  private remoteSupportsBoardPreload = false;
  private preloadedBoard: GameData | null = null;
  private preloadedIsResume = false;
  private nextStartId = 1;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  private guestHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private guestWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  private authorityScanTimer: ReturnType<typeof setInterval> | null = null;
  private lastHostSeenAt = 0;
  private lastGuestSeenAt = 0;
  private hostDisconnectEmitted = false;
  private hostLivenessState: LivenessState = 'connected';
  private guestDisconnectEmitted = false;
  private guestLivenessState: LivenessState = 'connected';
  private reportedSelfLivenessState: LivenessState = 'connected';
  private pendingStart: {
    startId: number;
    gameData: GameData | null;
    resumeState: GameState | null;
    isResume: boolean;
    buzzerDelay?: number;
    textToSpeechEnabled?: boolean;
    buzzPenaltyEnabled?: boolean;
    timeout: ReturnType<typeof setTimeout>;
  } | null = null;
  private controlCbs: ((message: SessionControlMessage) => void)[] = [];
  private errorCbs: ((message: string) => void)[] = [];
  private connectCbs: ((peerId: string, playerName?: string) => void)[] = [];
  private disconnectCbs: ((peerId: string) => void)[] = [];
  private messageCbs: ((peerId: string, message: string) => void)[] = [];
  private subscriptions: { remove(): void }[] = [];

  constructor(
    private readonly role: LocalRole,
    private readonly config: LocalTransportConfig,
  ) {
    this.mode = config.mode;
    this.native = config.native;
    this.ready = this.native
      ? Promise.resolve(role === 'host' ? config.hostPeerId : config.guestPeerId)
      : Promise.reject(new Error(`${config.label} play requires an iOS development build`));
    if (!this.native) return;
    this.subscriptions = [
      this.native.addListener('onPeerFound', peer => this.handlePeerFound(peer)),
      this.native.addListener('onPeerConnected', ({ peerId }) => this.handleNativeConnected(peerId)),
      this.native.addListener('onPeerDisconnected', ({ peerId }) => this.handleNativeDisconnected(peerId)),
      this.native.addListener('onMessage', ({ peerId, message }) => this.handleNativeMessage(peerId, message)),
      this.native.addListener('onError', ({ message }) => this.emitError(message)),
    ];
  }

  get isClosed(): boolean { return this.closed; }

  createRoom(playerName: string, requestedRoomCode?: number, authority?: SessionAuthority, options?: { candidate?: boolean }): void {
    if (this.role !== 'host' || !this.native) return this.emitError(`${this.config.label} hosting is unavailable`);
    this.playerName = playerName;
    const { roomCodeMin, roomCodeMax } = this.config;
    this.roomCode = requestedRoomCode ?? (roomCodeMin + Math.floor(Math.random() * (roomCodeMax - roomCodeMin + 1)));
    this.roomId = authority?.roomId ?? createRoomId();
    this.epoch = normalizeEpoch(authority?.epoch);
    // A candidate serves under the dead host's EXACT triple — including its
    // leaderId. Guests validate hosts with a lexicographic leaderId
    // tiebreak, so a fresh leaderId at the same epoch would be rejected as
    // stale about half the time. The fresh leaderId comes at commit.
    this.leaderId = normalizeLeaderId(authority?.leaderId, createLeaderId());
    if (options?.candidate && authority) {
      this.authorityStatus = 'candidate';
      this.candidateCommitTimer = setTimeout(() => this.commitAuthority(), CANDIDATE_COMMIT_MS);
      unrefTimer(this.candidateCommitTimer);
    }
    this.native.host(this.roomCode, playerName);
    this.emitControl({ type: 'room-created', ...this.authorityFields() });
    this.emitLobby();
  }

  joinRoom(roomCode: number, playerName: string, authority?: SessionAuthority): void {
    if (this.role !== 'guest' || !this.native) return this.emitError(`${this.config.label} joining is unavailable`);
    this.roomCode = roomCode;
    this.playerName = playerName;
    this.roomId = authority?.roomId ?? '';
    this.epoch = normalizeEpoch(authority?.epoch, 0);
    this.leaderId = normalizeLeaderId(authority?.leaderId);
    this.hostAuthorityAccepted = false;
    this.targetRoomCode = roomCode;
    this.browse(roomCode);
  }

  startGame(options?: StartGameOptions): void {
    if (this.role !== 'host' || !this.native) return;

    // Resuming a saved game? The snapshot carries the full GameState plus
    // the board it was playing (mirrors the relay's start-game handling).
    const resume = options?.resume as { state?: GameState; board?: GameData | null } | undefined;
    const resumeState = resume ? validateResumeState(resume.state) : null;
    if (resume && !resumeState) return this.emitError('Saved game data is invalid');
    if ((!this.remotePeerId || !this.remotePlayerName) && !resumeState) return this.emitError('Need 2 players to start');

    const gameData = resumeState ? (resume?.board ?? null) : pickGame(options?.gameId);
    if (!this.remotePeerId || !this.remoteSupportsBoardPreload) {
      this.beginGame(
        gameData,
        resumeState,
        !!resumeState,
        !!this.remotePeerId,
        options?.buzzerDelay,
        options?.textToSpeechEnabled,
        options?.buzzPenaltyEnabled,
      );
      return;
    }

    const remotePeerId = this.remotePeerId;
    const startId = this.nextStartId++;
    if (this.pendingStart) clearTimeout(this.pendingStart.timeout);
    this.pendingStart = {
      startId,
      gameData,
      resumeState,
      isResume: !!resumeState,
      ...(options?.buzzerDelay != null ? { buzzerDelay: options.buzzerDelay } : {}),
      ...(options?.textToSpeechEnabled != null ? { textToSpeechEnabled: options.textToSpeechEnabled } : {}),
      ...(options?.buzzPenaltyEnabled != null ? { buzzPenaltyEnabled: options.buzzPenaltyEnabled } : {}),
      timeout: setTimeout(() => {
        if (this.pendingStart?.startId !== startId) return;
        this.pendingStart = null;
        this.emitError(`${this.config.label} start timed out`);
      }, 10_000),
    };
    this.sendControl(remotePeerId, {
      type: 'board-preload',
      board: gameData,
      isResume: !!resumeState,
      startId,
      ...this.authorityFields(),
    });
  }

  private beginGame(
    gameData: GameData | null,
    resumeState: GameState | null,
    isResume: boolean,
    sendBoardInStart = false,
    buzzerDelay?: number,
    textToSpeechEnabled?: boolean,
    buzzPenaltyEnabled?: boolean,
  ): void {
    if (!this.native) return;
    const playerNames = this.remotePlayerName
      ? [this.playerName, this.remotePlayerName]
      : playerNamesFromState(resumeState);
    if (playerNames.length < 2) return this.emitError('Need 2 players to start');
    this.gameData = gameData;
    this.phase = 'playing';

    this.localServer = new InProcessTransport(SERVER_PEER_ID);
    this.localEndpoint = new InProcessTransport(this.config.hostPeerId, this.playerName);
    this.localEndpoint.onPeerConnected((id, name) => this.connectCbs.forEach(cb => cb(id, name)));
    this.localEndpoint.onPeerDisconnected(id => this.disconnectCbs.forEach(cb => cb(id)));
    this.localEndpoint.onMessage((id, message) => this.messageCbs.forEach(cb => cb(id, message)));
    const native = this.native;
    this.serverTransport = new LocalServerTransport(
      this.localServer,
      (peerId, message) => {
        if (this.remotePeerId && (peerId === '*' || peerId === this.remotePeerId)) native.send(this.remotePeerId, message);
      },
      () => native.stop(),
    );
    this.gameServer = createServer(
      this.serverTransport,
      playerNames,
      {
        ...buildServerOptions(gameData, resumeState, buzzerDelay, textToSpeechEnabled, buzzPenaltyEnabled),
        hostPeerId: this.config.hostPeerId,
      },
    );

    const started = { type: 'game-started', serverPeerId: SERVER_PEER_ID, board: gameData, isResume, ...this.authorityFields() };
    this.emitControl(started);
    if (this.remotePeerId) {
      this.sendControl(this.remotePeerId, {
        type: 'game-started',
        serverPeerId: SERVER_PEER_ID,
        isResume,
        ...(sendBoardInStart ? { board: gameData } : {}),
        ...this.authorityFields(),
      });
    } else {
      this.startAuthorityScan();
    }
    // The local control callback synchronously installs createClient first.
    InProcessTransport.link(this.localServer, this.localEndpoint);
  }

  advertise(_displayName: string): void {}
  discover(): void { this.native?.browse(); }
  send(peerId: string, message: string): void {
    if (this.role === 'host') {
      if (this.localEndpoint) this.localEndpoint.send(peerId, message);
      // The lobby has no in-process game endpoint yet. Kicks and other
      // lobby messages still need to use the native link directly.
      else if (this.native && this.remotePeerId === peerId) this.native.send(peerId, message);
    }
    else if (this.native && this.remotePeerId && peerId === SERVER_PEER_ID) this.native.send(this.remotePeerId, message);
  }
  broadcast(message: string): void {
    if (this.role === 'host') this.localEndpoint?.broadcast(message);
    else if (this.native && this.remotePeerId) this.native.send(this.remotePeerId, message);
  }
  kickRemotePlayer(): void {
    if (this.role !== 'host') return;
    const peerId = this.remotePeerId;
    const playerName = this.remotePlayerName ?? this.lastRemotePlayerName;
    if (!peerId && !playerName) return;

    // Send the removal before detaching the peer. The guest handles this as
    // an intentional leave, so it clears its saved auto-rejoin session.
    if (peerId) {
      this.sendControl(peerId, {
        type: 'player-kicked',
        ...this.authorityFields(),
      });
    }

    this.kickedPlayerName = playerName;
    this.stopHeartbeat();
    this.guestDisconnectEmitted = true;
    this.guestLivenessState = 'dead';
    this.remotePeerId = null;
    this.remotePlayerName = null;
    this.remoteSupportsBoardPreload = false;
    if (peerId) this.serverTransport?.disconnectRemote(peerId);
    this.emitControl({ type: 'guest-liveness', state: 'dead', ...this.authorityFields() });
    if (this.phase === 'lobby') this.emitLobby();
    if (this.phase === 'playing') this.startAuthorityScan();
  }
  onPeerConnected(cb: (peerId: string, playerName?: string) => void): void { this.connectCbs.push(cb); }
  onPeerDisconnected(cb: (peerId: string) => void): void { this.disconnectCbs.push(cb); }
  onMessage(cb: (peerId: string, message: string) => void): void { this.messageCbs.push(cb); }
  onControlMessage(cb: (message: SessionControlMessage) => void): void { this.controlCbs.push(cb); }
  onError(cb: (message: string) => void): void { this.errorCbs.push(cb); }

  stop(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopHeartbeat();
    this.stopHeartbeatWatchdog();
    this.stopGuestHeartbeat();
    this.stopGuestWatchdog();
    this.stopAuthorityScan();
    this.cancelCandidateCommit();
    this.gameServer?.stop();
    if (this.pendingStart) clearTimeout(this.pendingStart.timeout);
    this.native?.stop();
    this.subscriptions.forEach(subscription => subscription.remove());
    this.subscriptions = [];
  }

  private handlePeerFound(peer: NearbyPeer): void {
    if (!this.native) return;
    if (this.role === 'guest') {
      if (peer.roomCode !== this.targetRoomCode) return;
      this.targetRoomCode = null;
      this.remotePeerId = peer.peerId;
      this.native.connect(peer.peerId);
      return;
    }
    if (
      this.role === 'host' &&
      this.phase === 'playing' &&
      peer.roomCode === this.roomCode &&
      peer.peerId !== this.remotePeerId
    ) {
      this.native.connect(peer.peerId);
    }
  }

  private handleNativeConnected(peerId: string): void {
    if (this.role === 'host') {
      this.sendControl(peerId, { type: 'authority-hello', ...this.authorityFields() });
    } else {
      this.remotePeerId = peerId;
    }
    if (this.role === 'guest') {
      this.notePotentialHostSeen();
      this.connectCbs.forEach(cb => cb(SERVER_PEER_ID));
    }
    if (this.role === 'guest') {
      this.sendControl(peerId, {
        type: 'hello',
        protocolVersion: PROTOCOL_VERSION,
        capabilities: [BOARD_PRELOAD_CAPABILITY],
        playerName: this.playerName,
        ...this.knownAuthorityFields(),
      });
    }
  }

  private handleNativeDisconnected(peerId: string): void {
    // A watchdog may already have declared this exact peer dead and cleared
    // remotePeerId. Ignore the later native disconnect in that case; emitting
    // it twice used to start two competing reconnect/promote flows in App.
    const wasGameplayPeer = this.remotePeerId === peerId;
    if (this.remotePeerId === peerId) {
      this.remotePeerId = null;
      this.remotePlayerName = null;
      this.remoteSupportsBoardPreload = false;
      this.hostAuthorityAccepted = false;
      this.stopHeartbeat();
      this.stopGuestHeartbeat();
      this.stopGuestWatchdog();
    }
    if (this.pendingStart) {
      clearTimeout(this.pendingStart.timeout);
      this.pendingStart = null;
    }
    if (wasGameplayPeer && this.serverTransport) this.serverTransport.disconnectRemote(peerId);
    if (wasGameplayPeer) this.disconnectCbs.forEach(cb => cb(this.role === 'guest' ? SERVER_PEER_ID : peerId));
    if (this.role === 'host' && this.phase === 'lobby') this.emitLobby();
    if (this.role === 'host' && this.phase === 'playing' && wasGameplayPeer) this.startAuthorityScan();
  }

  private handleNativeMessage(peerId: string, message: string): void {
    const control = isControl(message);
    if (!control) {
      if (this.role === 'host' && isClientScreenReady(message)) {
        const name = this.remotePlayerName;
        this.markGuestSeen(peerId);
        if (name) this.connectCbs.forEach(cb => cb(peerId, name));
        this.emitControl({ type: 'client-screen-ready', ...this.authorityFields() });
        return;
      }
      if (this.role === 'host') {
        if (this.remotePeerId === peerId) this.markGuestSeen(peerId);
        this.serverTransport?.deliverRemote(peerId, message);
      }
      else {
        if (this.hostAuthorityAccepted) this.markHostSeen();
        this.messageCbs.forEach(cb => cb(SERVER_PEER_ID, message));
      }
      return;
    }

    if (this.role === 'host' && control.type === 'hello') {
      if (this.handleHostAuthorityConflict(peerId, control)) return;
      if (!SUPPORTED_PROTOCOL_VERSIONS.has(control.protocolVersion ?? 0) || !control.playerName) {
        this.sendControl(peerId, { type: 'room-error', message: `Incompatible ${this.config.label} game version` });
        return;
      }
      if (this.kickedPlayerName === control.playerName) {
        this.sendControl(peerId, { type: 'player-kicked', ...this.authorityFields() });
        return;
      }
      this.remotePeerId = peerId;
      this.remotePlayerName = control.playerName;
      this.lastRemotePlayerName = control.playerName;
      this.remoteSupportsBoardPreload = control.capabilities?.includes(BOARD_PRELOAD_CAPABILITY) ?? false;
      this.markGuestSeen(peerId);
      // A joining guest ends the candidate lease early: the room now has a
      // player relying on this host, so commit before sending it the game.
      this.commitAuthority();
      this.stopAuthorityScan();
      this.startHeartbeat();
      if (this.phase === 'playing') {
        // Guest rejoining mid-game (the host keeps advertising): skip the
        // lobby and go straight to the game. The guest replies game-ready,
        // which reattaches its seat by name below.
        if (this.remoteSupportsBoardPreload) {
          this.sendControl(peerId, {
            type: 'board-preload',
            board: this.gameData,
            isResume: true,
            ...this.authorityFields(),
          });
        } else {
          this.sendControl(peerId, {
            type: 'game-started',
            serverPeerId: SERVER_PEER_ID,
            board: this.gameData,
            isResume: true,
            ...this.authorityFields(),
          });
        }
        return;
      }
      this.emitLobby();
      return;
    }
    if (this.role === 'host' && control.type === 'authority-hello') {
      if (this.handleHostAuthorityConflict(peerId, control)) return;
      return;
    }
    if (this.role === 'host' && control.type === 'guest-heartbeat') {
      if (this.handleHostAuthorityConflict(peerId, control)) return;
      if (this.remotePeerId === peerId) this.markGuestSeen(peerId);
      return;
    }
    if (this.role === 'host' && control.type === 'board-ready') {
      if (this.remotePeerId === peerId) this.markGuestSeen(peerId);
      const pending = this.pendingStart;
      if (pending && control.startId === pending.startId) {
        clearTimeout(pending.timeout);
        this.pendingStart = null;
        this.beginGame(
          pending.gameData,
          pending.resumeState,
          pending.isResume,
          false,
          pending.buzzerDelay,
          pending.textToSpeechEnabled,
          pending.buzzPenaltyEnabled,
        );
        return;
      }
      if (this.phase === 'playing') {
        this.sendControl(peerId, { type: 'game-started', serverPeerId: SERVER_PEER_ID, isResume: true, ...this.authorityFields() });
      }
      return;
    }
    if (this.role === 'host' && control.type === 'game-ready' && this.remotePlayerName) {
      this.markGuestSeen(peerId);
      this.serverTransport?.connectRemote(peerId, this.remotePlayerName);
      return;
    }
    if (this.role === 'guest' && control.type === 'board-preload') {
      if (!this.acceptHostAuthority(control)) return;
      this.markHostSeen();
      this.preloadedBoard = control.board ?? null;
      this.preloadedIsResume = !!control.isResume;
      this.sendControl(peerId, {
        type: 'board-ready',
        ...(control.startId != null ? { startId: control.startId } : {}),
      });
      return;
    }
    if (this.role === 'guest' && control.type === 'game-started') {
      if (!this.acceptHostAuthority(control)) return;
      this.markHostSeen();
      this.emitControl({
        type: 'game-started',
        serverPeerId: SERVER_PEER_ID,
        board: control.board ?? this.preloadedBoard,
        isResume: control.isResume ?? this.preloadedIsResume,
        ...this.authorityFields(),
      });
      this.preloadedBoard = null;
      this.preloadedIsResume = false;
      this.sendControl(peerId, { type: 'game-ready' });
      return;
    }
    if (this.role === 'guest' && control.type === 'heartbeat') {
      if (!this.acceptHostAuthority(control)) return;
      this.markHostSeen();
      this.startGuestHeartbeat();
      if (
        control.guestLivenessState &&
        control.guestLivenessState !== this.reportedSelfLivenessState
      ) {
        this.reportedSelfLivenessState = control.guestLivenessState;
        this.emitControl({
          type: 'self-liveness',
          state: control.guestLivenessState,
          ...this.authorityFields(),
        });
      }
      return;
    }
    if (this.role === 'guest' && control.type === 'lobby-update') {
      if (!this.acceptHostAuthority(control)) return;
      this.markHostSeen();
      this.emitControl(control as SessionControlMessage);
      return;
    }
    if (this.role === 'guest' && control.type === 'authority-committed') {
      // Our candidate host committed: adopt its bumped authority so future
      // hellos/rejoins carry the new triple, and let the app re-save it.
      if (!this.acceptHostAuthority(control)) return;
      this.markHostSeen();
      this.emitControl(control as SessionControlMessage);
      return;
    }
    this.emitControl(control as SessionControlMessage);
  }

  private emitLobby(): void {
    const players = [
      { peerId: this.config.hostPeerId, name: this.playerName, isHost: true },
      ...(this.remotePeerId && this.remotePlayerName
        ? [{ peerId: this.remotePeerId, name: this.remotePlayerName, isHost: false }]
        : []),
    ];
    const message = { type: 'lobby-update', players, ...this.authorityFields() };
    this.emitControl(message);
    if (this.remotePeerId) this.sendControl(this.remotePeerId, message);
  }

  private authorityFields(): { roomCode: number; roomId: string; epoch: number; leaderId: string; authorityStatus: AuthorityStatus } {
    return { roomCode: this.roomCode, roomId: this.roomId, epoch: this.epoch, leaderId: this.leaderId, authorityStatus: this.authorityStatus };
  }

  private knownAuthorityFields(): Partial<SessionAuthority> {
    return this.roomId ? { roomId: this.roomId, epoch: this.epoch, leaderId: this.leaderId } : {};
  }

  private controlAuthority(control: LocalControl): AuthorityClaim | null {
    return control.roomId
      ? {
        roomId: control.roomId,
        epoch: normalizeEpoch(control.epoch, 0),
        leaderId: normalizeLeaderId(control.leaderId),
        status: normalizeAuthorityStatus(control.authorityStatus),
      }
      : null;
  }

  private currentAuthority(): SessionAuthority | null {
    return this.roomId ? { roomId: this.roomId, epoch: this.epoch, leaderId: this.leaderId } : null;
  }

  private handleHostAuthorityConflict(peerId: string, control: LocalControl): boolean {
    const incoming = this.controlAuthority(control);
    if (!incoming) return false;
    if (this.roomId && incoming.roomId !== this.roomId) {
      this.sendControl(peerId, { type: 'room-error', message: `Different ${this.config.label} game is using this room code` });
      return true;
    }
    const current = this.currentAuthority();
    // Host-to-host (authority-hello) uses claim comparison: at an equal
    // triple a committed host beats a candidate, so a returning original
    // host silently reclaims the room from its lease-holding stand-in.
    // Guest-sourced controls (hello/guest-heartbeat) keep the plain triple
    // comparison: a rejoining guest carries the dead host's triple with no
    // status, and must join the candidate — not supersede it.
    const superseded = current && (control.type === 'authority-hello'
      ? compareAuthorityClaims(incoming, { ...current, status: this.authorityStatus }) > 0
      : compareAuthority(incoming, current) > 0);
    if (superseded) {
      this.cancelCandidateCommit();
      this.emitControl({ type: 'superseded-host', roomCode: this.roomCode, ...incoming, oldEpoch: this.epoch, oldLeaderId: this.leaderId });
      // Tell a searching guest to keep looking for the newer host, but never
      // send this to the newer host itself: its app treats room-error as
      // fatal and would abandon the very game we are about to rejoin.
      if (control.type !== 'authority-hello') {
        this.sendControl(peerId, { type: 'room-error', message: `A newer ${this.config.label} host is active`, ...this.authorityFields() });
      }
      return true;
    }
    return false;
  }

  private acceptHostAuthority(control: LocalControl): boolean {
    const incoming = this.controlAuthority(control);
    if (incoming && this.roomId && incoming.roomId !== this.roomId) {
      this.emitError(`Different ${this.config.label} game is using this room code`);
      return false;
    }
    if (!incoming) {
      this.hostAuthorityAccepted = true;
      return true;
    }
    const current = this.currentAuthority();
    if (current && compareAuthority(incoming, current) < 0) return false;
    this.roomId = incoming.roomId;
    this.epoch = incoming.epoch;
    this.leaderId = incoming.leaderId;
    this.hostAuthorityAccepted = true;
    return true;
  }

  /** Candidate → committed: take a fresh epoch + leaderId and announce it.
   *  Fires when the lease expires or a guest joins the candidate. */
  private commitAuthority(): void {
    this.cancelCandidateCommit();
    if (this.closed || this.authorityStatus !== 'candidate') return;
    this.epoch = nextEpoch(this.epoch);
    this.leaderId = createLeaderId();
    this.authorityStatus = 'active';
    this.emitControl({ type: 'authority-committed', ...this.authorityFields() });
    if (this.remotePeerId) this.sendControl(this.remotePeerId, { type: 'authority-committed', ...this.authorityFields() });
  }

  private cancelCandidateCommit(): void {
    if (this.candidateCommitTimer != null) {
      clearTimeout(this.candidateCommitTimer);
      this.candidateCommitTimer = null;
    }
  }

  private startHeartbeat(): void {
    if (this.role !== 'host' || !this.remotePeerId) return;
    this.stopHeartbeat();
    const send = () => {
      if (this.remotePeerId) {
        this.sendControl(this.remotePeerId, {
          type: 'heartbeat',
          sentAt: Date.now(),
          guestLivenessState: this.guestLivenessState,
          ...this.authorityFields(),
        });
      }
    };
    send();
    this.heartbeatTimer = setInterval(send, this.config.heartbeatMs);
    unrefTimer(this.heartbeatTimer);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer != null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private startGuestHeartbeat(): void {
    if (this.role !== 'guest' || !this.remotePeerId || this.guestHeartbeatTimer != null) return;
    const send = () => {
      if (this.remotePeerId) {
        this.sendControl(this.remotePeerId, {
          type: 'guest-heartbeat',
          sentAt: Date.now(),
          ...this.authorityFields(),
        });
      }
    };
    send();
    this.guestHeartbeatTimer = setInterval(send, this.config.heartbeatMs);
    unrefTimer(this.guestHeartbeatTimer);
  }

  private stopGuestHeartbeat(): void {
    if (this.guestHeartbeatTimer != null) {
      clearInterval(this.guestHeartbeatTimer);
      this.guestHeartbeatTimer = null;
    }
  }

  private markGuestSeen(peerId: string): void {
    if (this.role !== 'host') return;
    this.remotePeerId = peerId;
    this.lastGuestSeenAt = Date.now();
    this.guestDisconnectEmitted = false;
    if (this.guestLivenessState !== 'connected') {
      this.guestLivenessState = 'connected';
      this.emitControl({ type: 'guest-liveness', state: 'connected', ...this.authorityFields() });
    }
    this.ensureGuestWatchdog();
  }

  private ensureGuestWatchdog(): void {
    if (this.guestWatchdogTimer != null) return;
    this.guestWatchdogTimer = setInterval(() => {
      if (this.closed || this.role !== 'host' || this.guestDisconnectEmitted || !this.remotePeerId) return;
      const silentMs = Date.now() - this.lastGuestSeenAt;
      if (silentMs >= this.config.heartbeatMissedMs && this.guestLivenessState === 'connected') {
        this.guestLivenessState = 'missed';
        // Locally-emitted UI hint only: the host app grays the guest's
        // marker right away, long before the death watchdog acts.
        this.emitControl({ type: 'guest-liveness', state: 'missed', ...this.authorityFields() });
      }
      if (silentMs < this.config.heartbeatTimeoutMs) return;
      const deadPeerId = this.remotePeerId;
      this.guestDisconnectEmitted = true;
      this.guestLivenessState = 'dead';
      this.remotePeerId = null;
      this.remotePlayerName = null;
      this.remoteSupportsBoardPreload = false;
      this.serverTransport?.disconnectRemote(deadPeerId);
      this.disconnectCbs.forEach(cb => cb(deadPeerId));
      if (this.phase === 'lobby') this.emitLobby();
      if (this.phase === 'playing') this.startAuthorityScan();
    }, this.config.heartbeatMs);
    unrefTimer(this.guestWatchdogTimer);
  }

  private stopGuestWatchdog(): void {
    if (this.guestWatchdogTimer != null) {
      clearInterval(this.guestWatchdogTimer);
      this.guestWatchdogTimer = null;
    }
  }

  private markHostSeen(): void {
    this.lastHostSeenAt = Date.now();
    this.hostDisconnectEmitted = false;
    // Start the reverse heartbeat as soon as any authenticated host traffic
    // arrives. Waiting for the first heartbeat specifically creates a rejoin
    // race when a large board/state payload is ahead of it on the native queue.
    this.startGuestHeartbeat();
    if (this.hostLivenessState !== 'connected') {
      this.hostLivenessState = 'connected';
      this.emitControl({ type: 'host-liveness', state: 'connected', ...this.authorityFields() });
    }
    this.ensureHeartbeatWatchdog();
  }

  private notePotentialHostSeen(): void {
    this.lastHostSeenAt = Date.now();
    this.ensureHeartbeatWatchdog();
  }

  private ensureHeartbeatWatchdog(): void {
    if (this.heartbeatWatchdogTimer != null) return;
    this.heartbeatWatchdogTimer = setInterval(() => {
      if (this.closed || this.role !== 'guest' || this.hostDisconnectEmitted) return;
      const silentMs = Date.now() - this.lastHostSeenAt;
      if (silentMs >= this.config.heartbeatMissedMs && this.hostLivenessState === 'connected') {
        this.hostLivenessState = 'missed';
        this.emitControl({ type: 'host-liveness', state: 'missed', ...this.authorityFields() });
      }
      if (silentMs < this.config.heartbeatTimeoutMs) return;
      this.hostDisconnectEmitted = true;
      this.hostLivenessState = 'dead';
      this.emitControl({ type: 'host-liveness', state: 'dead', ...this.authorityFields() });
      this.remotePeerId = null;
      this.remotePlayerName = null;
      this.remoteSupportsBoardPreload = false;
      this.stopGuestHeartbeat();
      this.disconnectCbs.forEach(cb => cb(SERVER_PEER_ID));
    }, this.config.heartbeatMs);
    unrefTimer(this.heartbeatWatchdogTimer);
  }

  private stopHeartbeatWatchdog(): void {
    if (this.heartbeatWatchdogTimer != null) {
      clearInterval(this.heartbeatWatchdogTimer);
      this.heartbeatWatchdogTimer = null;
    }
  }

  private startAuthorityScan(): void {
    if (this.role !== 'host' || this.authorityScanTimer != null) return;
    const browse = () => this.browse(this.roomCode);
    browse();
    this.authorityScanTimer = setInterval(browse, AUTHORITY_SCAN_MS);
    unrefTimer(this.authorityScanTimer);
  }

  private stopAuthorityScan(): void {
    if (this.authorityScanTimer != null) {
      clearInterval(this.authorityScanTimer);
      this.authorityScanTimer = null;
    }
  }

  private browse(roomCode: number): void {
    if (this.config.browseByRoomCode) this.native?.browse(roomCode);
    else this.native?.browse();
  }

  private sendControl(peerId: string, message: Omit<LocalControl, '__nearby'>): void {
    this.native?.send(peerId, JSON.stringify({ __nearby: true, ...message }));
  }
  private emitControl(message: SessionControlMessage): void { this.controlCbs.forEach(cb => cb(message)); }
  private emitError(message: string): void { this.errorCbs.forEach(cb => cb(message)); }
}
