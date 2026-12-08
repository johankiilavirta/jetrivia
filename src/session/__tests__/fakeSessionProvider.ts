import type { GameState } from '../../engine/types.js';
import type { SessionAuthority } from '../sessionAuthority';
import type {
  SessionControlMessage,
  SessionMode,
  SessionProvider,
  StartGameOptions,
} from '../sessionProvider';

/**
 * Shared in-memory `SessionProvider` double for unit tests in `src/session/__tests__/`.
 * Records outgoing calls (`createdRooms`, `joinedRooms`, `startedGames`, `sentMessages`)
 * and exposes `emit*` helpers to drive inbound control/game/disconnect events.
 */
export class FakeSessionProvider implements SessionProvider {
  readonly mode: SessionMode;
  readonly role: 'host' | 'guest';
  readonly relayUrl: string;
  readonly ready: Promise<string>;
  private resolveReady!: (peerId: string) => void;

  stopped = false;
  get isClosed(): boolean {
    return this.stopped;
  }

  createdRooms: Array<{
    playerName: string;
    roomCode?: number | undefined;
    authority?: SessionAuthority | undefined;
    options?: { candidate?: boolean } | undefined;
  }> = [];
  joinedRooms: Array<{
    roomCode: number;
    playerName: string;
    authority?: SessionAuthority | undefined;
  }> = [];
  startedGames: StartGameOptions[] = [];
  sentMessages: Array<{ peerId: string; message: string }> = [];

  private messageHandlers: Array<(peerId: string, message: string) => void> = [];
  private controlHandlers: Array<(message: SessionControlMessage) => void> = [];
  private errorHandlers: Array<(message: string) => void> = [];
  private peerConnectHandlers: Array<(peerId: string) => void> = [];
  private peerDisconnectHandlers: Array<(peerId: string) => void> = [];

  constructor(
    mode: SessionMode = 'online',
    role: 'host' | 'guest' = 'guest',
    relayUrl = 'ws://localhost:8787',
    peerId = 'peer-1',
  ) {
    this.mode = mode;
    this.role = role;
    this.relayUrl = relayUrl;
    this.ready = new Promise<string>((resolve) => {
      this.resolveReady = resolve;
    });
    // Resolve on microtask to mimic real provider startup.
    queueMicrotask(() => this.resolveReady(peerId));
  }

  send(peerId: string, message: string): void {
    this.sentMessages.push({ peerId, message });
  }

  broadcast(message: string): void {
    this.sentMessages.push({ peerId: '*', message });
  }

  onMessage(cb: (peerId: string, message: string) => void): void {
    this.messageHandlers.push(cb);
  }

  onPeerConnected(cb: (peerId: string) => void): void {
    this.peerConnectHandlers.push(cb);
  }

  onPeerDisconnected(cb: (peerId: string) => void): void {
    this.peerDisconnectHandlers.push(cb);
  }

  advertise(): void {}

  discover(): void {}

  stop(): void {
    this.stopped = true;
  }

  createRoom(
    playerName: string,
    roomCode?: number,
    authority?: SessionAuthority,
    options?: { candidate?: boolean },
  ): void {
    this.createdRooms.push({ playerName, roomCode, authority, options });
  }

  joinRoom(roomCode: number, playerName: string, authority?: SessionAuthority): void {
    this.joinedRooms.push({ roomCode, playerName, authority });
  }

  startGame(options: StartGameOptions = {}): void {
    this.startedGames.push(options);
  }

  kickPlayer(_peerId: string): void {}

  onControlMessage(cb: (message: SessionControlMessage) => void): void {
    this.controlHandlers.push(cb);
  }

  onError(cb: (message: string) => void): void {
    this.errorHandlers.push(cb);
  }

  // ── Test helpers ──
  emitControl(msg: SessionControlMessage): void {
    for (const h of this.controlHandlers) h(msg);
  }

  emitMessage(peerId: string, payload: Record<string, unknown>): void {
    const raw = JSON.stringify(payload);
    for (const h of this.messageHandlers) h(peerId, raw);
  }

  emitStateUpdate(state: GameState, playerId = 'alice', canUndo = false, canRedo = false): void {
    this.emitMessage('server', {
      type: 'STATE_UPDATE',
      state,
      playerId,
      canUndo,
      canRedo,
    });
  }

  emitError(message: string): void {
    for (const h of this.errorHandlers) h(message);
  }

  emitPeerConnected(peerId = 'peer-remote'): void {
    for (const h of this.peerConnectHandlers) h(peerId);
  }

  emitPeerDisconnected(peerId = 'peer-remote'): void {
    for (const h of this.peerDisconnectHandlers) h(peerId);
  }
}
