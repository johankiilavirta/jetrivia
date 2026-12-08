import { createInitialState } from '../../src/engine/reducer.js';
import { RELAY_PROTOCOL_VERSION } from '../../src/engine/relayProtocol.js';
import { createServer } from '../../src/engine/server.js';
import { buildServerOptions, validateResumeState } from '../../src/engine/gameSetup.js';
import type { GameState } from '../../src/engine/types.js';
import type { CategoryData, GameData, GameInfo } from '../../src/data/gameLoader.js';
import { STARTER_GAME } from '../../src/data/starterGame.js';
import { RoomServerTransport, type Room, type RelaySocket } from '../room.js';

// Single-room relay logic for the Cloudflare Durable Object. Everything the
// DO wrapper needs lives here behind plain interfaces so it can be unit
// tested without the Workers runtime. The wire protocol is identical to the
// Node relay in ../index.ts.

export interface RelayConn extends RelaySocket {
  close(code?: number, reason?: string): void;
}

export interface RoomCoreOptions {
  code: number;
  /** Let the host start alone (dev only). */
  allowSolo?: boolean;
  /** How long an in-progress room survives with nobody connected. */
  emptyRoomGraceMs?: number;
  /** Close the room after this long with no client messages at all. */
  idleTimeoutMs?: number;
  /** App-level keepalive so mobile NATs and proxies don't drop quiet sockets. */
  keepaliveMs?: number;
  maxMessageChars?: number;
  maxConnections?: number;
  maxMessagesPerSecond?: number;
  /** Local dev only: boards from season files on disk, by game number. */
  lookupGame?: (gameNumber: number) => GameData | null;
  /** Local dev only: start with every clue but one already played. */
  fastForward?: boolean;
  /** Fired once the room is gone and no sockets remain. */
  onClosed?: () => void;
}

export const DEFAULT_EMPTY_ROOM_GRACE_MS = 5 * 60 * 1000;
export const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_KEEPALIVE_MS = 25_000;
const DEFAULT_MAX_MESSAGE_CHARS = 2_000_000;
const DEFAULT_MAX_CONNECTIONS = 4;
const DEFAULT_MAX_MESSAGES_PER_SECOND = 40;
const OUTDATED_CLIENT_MESSAGE = 'This version of JE Trivia is too old to play online. Update the app to keep playing.';
const MAX_NAME_LENGTH = 24;
const MAX_CATEGORIES = 12;
const MAX_CLUES_PER_CATEGORY = 10;

function cleanName(value: unknown, fallback: string): string {
  const name = typeof value === 'string' ? value.trim().slice(0, MAX_NAME_LENGTH) : '';
  return name || fallback;
}

function isValidCategories(value: unknown): value is CategoryData[] {
  return Array.isArray(value)
    && value.length <= MAX_CATEGORIES
    && value.every(c =>
      c != null
      && typeof c === 'object'
      && typeof (c as CategoryData).name === 'string'
      && Array.isArray((c as CategoryData).clues)
      && (c as CategoryData).clues.length <= MAX_CLUES_PER_CATEGORY);
}

export function isValidBoard(value: unknown): value is GameData {
  if (!value || typeof value !== 'object') return false;
  const board = value as Partial<GameData>;
  return isValidCategories(board.round1)
    && board.round1.length > 0
    && isValidCategories(board.round2);
}

export function starterGameInfo(): GameInfo {
  const toInfo = (c: CategoryData) => ({ name: c.name, clueCount: c.clues.length });
  return {
    airDate: STARTER_GAME.airDate,
    season: null,
    round1: STARTER_GAME.round1.map(toInfo),
    round2: STARTER_GAME.round2.map(toInfo),
  };
}

function starterBoard(): GameData & { season: null } {
  return {
    gameNumber: STARTER_GAME.gameNumber,
    airDate: STARTER_GAME.airDate,
    season: null,
    round1: STARTER_GAME.round1,
    round2: STARTER_GAME.round2,
    ...(STARTER_GAME.final ? { final: STARTER_GAME.final } : {}),
  };
}

export class RoomCore {
  private readonly conns = new Map<string, RelayConn>();
  private readonly messageWindows = new Map<string, { startedAt: number; count: number }>();
  private room: Room | null = null;
  private claimed = false;
  private nextId = 1;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private readonly emptyRoomGraceMs: number;
  private readonly idleTimeoutMs: number;
  private readonly keepaliveMs: number;
  private readonly maxMessageChars: number;
  private readonly maxConnections: number;
  private readonly maxMessagesPerSecond: number;

  constructor(private readonly options: RoomCoreOptions) {
    this.emptyRoomGraceMs = options.emptyRoomGraceMs ?? DEFAULT_EMPTY_ROOM_GRACE_MS;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.keepaliveMs = options.keepaliveMs ?? DEFAULT_KEEPALIVE_MS;
    this.maxMessageChars = options.maxMessageChars ?? DEFAULT_MAX_MESSAGE_CHARS;
    this.maxConnections = options.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
    this.maxMessagesPerSecond = options.maxMessagesPerSecond ?? DEFAULT_MAX_MESSAGES_PER_SECOND;
  }

  get code(): number {
    return this.options.code;
  }

  get hasRoom(): boolean {
    return this.room != null;
  }

  get connectionCount(): number {
    return this.conns.size;
  }

  /**
   * Reserve this code for a host that is about to create a room. Prevents two
   * hosts being handed the same Worker-allocated code at the same moment.
   */
  claim(): boolean {
    if (this.room || this.claimed) return false;
    this.claimed = true;
    return true;
  }

  /** Returns null when the socket was turned away (outdated client or a full room). */
  connect(ws: RelayConn, protocolVersion: string | null = String(RELAY_PROTOCOL_VERSION)): string | null {
    if (protocolVersion !== String(RELAY_PROTOCOL_VERSION)) {
      this.sendTo(ws, { type: 'room-error', message: OUTDATED_CLIENT_MESSAGE });
      ws.close(1008, 'Outdated client');
      return null;
    }
    if (this.conns.size >= this.maxConnections) {
      this.sendTo(ws, { type: 'room-error', message: 'Room is busy, try again shortly' });
      ws.close(1013, 'Room busy');
      return null;
    }
    const peerId = `peer-${this.nextId++}`;
    this.conns.set(peerId, ws);
    this.touch();
    this.ensureKeepalive();
    this.sendTo(ws, { type: 'welcome', peerId });
    return peerId;
  }

  disconnect(peerId: string): void {
    this.messageWindows.delete(peerId);
    if (!this.conns.delete(peerId)) return;
    this.removeFromRoom(peerId);
    this.maybeFinish();
  }

  message(peerId: string, raw: string): void {
    if (!this.conns.has(peerId) || raw.length > this.maxMessageChars) return;
    if (this.exceedsMessageRate(peerId)) {
      this.conns.get(peerId)?.close(1008, 'Too many messages');
      this.disconnect(peerId);
      return;
    }
    this.touch();

    let msg: Record<string, unknown>;
    try { msg = JSON.parse(raw) as Record<string, unknown>; } catch { return; }
    if (msg === null || typeof msg !== 'object') return;

    const ws = this.conns.get(peerId)!;
    switch (msg.type) {
      case 'create-room': return this.handleCreate(peerId, ws, msg);
      case 'check-room': return this.handleCheck(ws, msg);
      case 'join-room': return this.handleJoin(peerId, ws, msg);
      case 'start-game': return this.handleStart(peerId, ws, msg);
      case 'send': return this.handleSend(peerId, msg);
    }
  }

  /** Tear everything down (used when the runtime is shutting the room down). */
  dispose(): void {
    this.dissolve();
    for (const ws of this.conns.values()) ws.close(1001, 'Relay shutting down');
    this.conns.clear();
    this.clearTimers();
  }

  // --- message handlers ---

  private handleCreate(peerId: string, ws: RelayConn, msg: Record<string, unknown>): void {
    if (this.room) {
      this.sendTo(ws, { type: 'room-error', message: 'Room code already in use' });
      return;
    }
    // A requested code only matters for routing; this object *is* the code.
    if (msg.roomCode != null && Number(msg.roomCode) !== this.code) {
      this.sendTo(ws, { type: 'room-error', message: 'Room code already in use' });
      return;
    }
    this.claimed = true;
    this.room = {
      code: this.code,
      hostPeerId: peerId,
      players: [{ peerId, name: cleanName(msg.playerName, 'Host'), ws }],
      phase: 'lobby',
    };
    this.sendTo(ws, { type: 'room-created', roomCode: this.code });
    this.broadcastLobbyUpdate();
  }

  private handleCheck(ws: RelayConn, msg: Record<string, unknown>): void {
    const code = Number(msg.roomCode);
    const joinable = code === this.code && !!this.room && this.room.players.length < 2;
    this.sendTo(ws, { type: 'room-check', roomCode: code, exists: joinable });
  }

  private handleJoin(peerId: string, ws: RelayConn, msg: Record<string, unknown>): void {
    const room = this.room;
    if (!room || Number(msg.roomCode) !== this.code) {
      this.sendTo(ws, { type: 'room-error', message: 'Room not found' });
      return;
    }
    if (room.players.some(p => p.peerId === peerId)) return;
    if (room.players.length >= 2) {
      this.sendTo(ws, { type: 'room-error', message: 'Room is full' });
      return;
    }
    const name = cleanName(msg.playerName, 'Guest');
    room.players.push({ peerId, name, ws });
    if (room.emptyTimer) {
      clearTimeout(room.emptyTimer);
      room.emptyTimer = null;
    }

    if (room.phase === 'playing') {
      this.sendTo(ws, {
        type: 'game-started',
        serverPeerId: 'server',
        board: room.gameData ?? null,
        isResume: true,
      });
      room.serverTransport?.notifyConnect(peerId, name);
      for (const p of room.players) {
        if (p.peerId !== peerId) this.sendTo(p.ws, { type: 'peer-connected', peerId });
      }
      if (room.players.length < 2) {
        this.sendTo(ws, { type: 'peer-disconnected', peerId: 'other' });
      }
    } else {
      this.broadcastLobbyUpdate();
    }
  }

  private handleStart(peerId: string, ws: RelayConn, msg: Record<string, unknown>): void {
    const room = this.room;
    if (!room || room.phase !== 'lobby') return;
    if (room.hostPeerId !== peerId) {
      this.sendTo(ws, { type: 'room-error', message: 'Only the host can start' });
      return;
    }
    const minPlayers = this.options.allowSolo ? 1 : 2;
    if (room.players.length < minPlayers) {
      this.sendTo(ws, { type: 'room-error', message: 'Need 2 players to start' });
      return;
    }

    const resume = msg.resume as { state?: GameState; board?: GameData | null } | undefined;
    const resumeState = resume ? validateResumeState(resume.state) : null;
    if (resume && !resumeState) {
      this.sendTo(ws, { type: 'room-error', message: 'Saved game data is invalid' });
      return;
    }
    if (resume?.board != null && !isValidBoard(resume.board)) {
      this.sendTo(ws, { type: 'room-error', message: 'Saved game data is invalid' });
      return;
    }

    // No season files on the edge: clients send the board they picked. Only
    // the built-in starter game can be looked up by number.
    const providedBoard = isValidBoard(msg.board) ? msg.board : null;
    const gameId = msg.gameId != null && msg.gameId !== '' ? Number(msg.gameId) : null;
    const lookedUp = gameId != null && Number.isFinite(gameId) ? this.options.lookupGame?.(gameId) ?? null : null;
    const gameData: GameData | null = resumeState
      ? (resume?.board ?? null)
      : providedBoard ?? lookedUp ?? starterBoard();

    const buzzerDelay = Number(msg.buzzerDelay);
    const serverOptions = buildServerOptions(
      gameData,
      resumeState,
      Number.isFinite(buzzerDelay) && buzzerDelay >= 0 ? buzzerDelay : undefined,
      msg.textToSpeechEnabled === true,
      typeof msg.buzzPenaltyEnabled === 'boolean' ? msg.buzzPenaltyEnabled : undefined,
    );

    room.phase = 'playing';
    room.gameData = gameData ?? null;
    const serverTransport = new RoomServerTransport(room);
    room.serverTransport = serverTransport;

    const playerNames = room.players.map(p => p.name);
    if (this.options.fastForward && !serverOptions.initialState) {
      const clueIds = (cats: CategoryData[], offset: number) =>
        cats.flatMap((c, col) => c.clues.map((_, row) => offset + col * 5 + row));
      const allIds = gameData
        ? [...clueIds(gameData.round1, 0), ...clueIds(gameData.round2, 30)]
        : Array.from({ length: serverOptions.totalClues }, (_, i) => i);
      const initial = createInitialState(playerNames, serverOptions.totalClues, gameData?.final ?? null);
      initial.burnedClueIds = allIds.slice(0, -1);
      serverOptions.initialState = initial;
    }
    room.gameServer = createServer(serverTransport, playerNames, {
      ...serverOptions,
      hostPeerId: room.hostPeerId,
    });

    for (const p of room.players) {
      this.sendTo(p.ws, {
        type: 'game-started',
        serverPeerId: 'server',
        board: gameData ?? null,
        isResume: !!resumeState,
      });
    }
    for (const p of room.players) {
      serverTransport.notifyConnect(p.peerId, p.name);
    }
  }

  private handleSend(peerId: string, msg: Record<string, unknown>): void {
    const room = this.room;
    if (!room || !room.players.some(p => p.peerId === peerId)) return;

    if (room.phase === 'lobby') {
      // Only the host's LOBBY_KICK is meaningful before the game starts.
      if (room.hostPeerId !== peerId || typeof msg.to !== 'string') return;
      const target = room.players.find(p => p.peerId === msg.to);
      if (!target || target.peerId === peerId) return;
      const payload = String(msg.payload ?? '');
      try {
        if ((JSON.parse(payload) as { type?: string }).type !== 'LOBBY_KICK') return;
      } catch {
        return;
      }
      this.sendTo(target.ws, { type: 'message', from: peerId, payload });
      this.removeFromRoom(target.peerId);
      return;
    }

    if (room.phase === 'playing' && room.serverTransport && msg.to === 'server') {
      room.serverTransport.deliverMessage(peerId, String(msg.payload));
    }
  }

  // --- room lifecycle ---

  private removeFromRoom(peerId: string): void {
    const room = this.room;
    if (!room) return;
    const wasMember = room.players.some(p => p.peerId === peerId);
    if (!wasMember) return;
    room.players = room.players.filter(p => p.peerId !== peerId);

    if (room.phase === 'playing') {
      room.serverTransport?.notifyDisconnect(peerId);
      for (const p of room.players) this.sendTo(p.ws, { type: 'peer-disconnected', peerId });
      if (room.players.length === 0) {
        // Both phones may have dropped at once (e.g. a tunnel); hold the room
        // so they can rejoin before it dissolves.
        if (room.emptyTimer) clearTimeout(room.emptyTimer);
        room.emptyTimer = setTimeout(() => {
          if (room.players.length > 0) return;
          this.dissolve();
          this.maybeFinish();
        }, this.emptyRoomGraceMs);
      }
    } else if (peerId === room.hostPeerId) {
      for (const p of room.players) {
        this.sendTo(p.ws, { type: 'room-error', message: 'Host left the room' });
        this.conns.get(p.peerId)?.close(1000, 'Host left');
        this.conns.delete(p.peerId);
      }
      this.dissolve();
    } else {
      this.broadcastLobbyUpdate();
    }
  }

  private dissolve(): void {
    const room = this.room;
    if (!room) return;
    if (room.emptyTimer) clearTimeout(room.emptyTimer);
    room.emptyTimer = null;
    room.gameServer?.stop();
    room.serverTransport?.stop();
    this.room = null;
    this.claimed = false;
  }

  private maybeFinish(): void {
    if (this.conns.size > 0) return;
    // An empty in-progress room is kept for the grace period; a room that
    // never got created (or was dissolved) has nothing left to hold.
    if (this.room) return;
    this.claimed = false;
    this.clearTimers();
    this.options.onClosed?.();
  }

  private closeForInactivity(): void {
    for (const ws of this.conns.values()) {
      this.sendTo(ws, { type: 'room-error', message: 'Room closed after 30 minutes of inactivity' });
      ws.close(1000, 'Inactive');
    }
    this.conns.clear();
    this.dissolve();
    this.maybeFinish();
  }

  private exceedsMessageRate(peerId: string): boolean {
    const now = Date.now();
    const window = this.messageWindows.get(peerId);
    if (!window || now - window.startedAt >= 1000) {
      this.messageWindows.set(peerId, { startedAt: now, count: 1 });
      return false;
    }
    window.count += 1;
    return window.count > this.maxMessagesPerSecond;
  }

  // --- timers and sending ---

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.closeForInactivity(), this.idleTimeoutMs);
  }

  private ensureKeepalive(): void {
    if (this.keepaliveTimer) return;
    this.keepaliveTimer = setInterval(() => {
      for (const ws of this.conns.values()) this.sendTo(ws, { type: 'ping' });
    }, this.keepaliveMs);
  }

  private clearTimers(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    this.idleTimer = null;
    this.keepaliveTimer = null;
  }

  private broadcastLobbyUpdate(): void {
    const room = this.room;
    if (!room) return;
    const players = room.players.map(p => ({
      peerId: p.peerId,
      name: p.name,
      isHost: p.peerId === room.hostPeerId,
    }));
    for (const p of room.players) this.sendTo(p.ws, { type: 'lobby-update', players });
  }

  private sendTo(ws: RelaySocket, msg: object): void {
    if (ws.readyState === 1) {
      try { ws.send(JSON.stringify(msg)); } catch { /* socket closing; its close handler cleans up */ }
    }
  }
}
