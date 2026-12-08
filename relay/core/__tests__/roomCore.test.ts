import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomCore, type RelayConn } from '../roomCore.js';

class FakeSocket implements RelayConn {
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  closed: { code?: number; reason?: string } | null = null;
  send(data: string): void { this.sent.push(JSON.parse(data) as Record<string, unknown>); }
  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closed = { ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) };
  }
  last(type: string): Record<string, unknown> | undefined {
    return [...this.sent].reverse().find(m => m.type === type);
  }
}

function setup(options: Partial<ConstructorParameters<typeof RoomCore>[0]> = {}) {
  const onClosed = vi.fn();
  const core = new RoomCore({ code: 612, onClosed, ...options });
  const join = (): { ws: FakeSocket; peerId: string } => {
    const ws = new FakeSocket();
    const peerId = core.connect(ws);
    if (peerId == null) throw new Error('connection was turned away');
    return { ws, peerId };
  };
  const send = (peerId: string, msg: object) => core.message(peerId, JSON.stringify(msg));
  return { core, onClosed, join, send };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('RoomCore lobby', () => {
  it('welcomes sockets and creates a room under its own code', () => {
    const { join, send } = setup();
    const host = join();
    expect(host.ws.last('welcome')).toMatchObject({ peerId: host.peerId });
    send(host.peerId, { type: 'create-room', playerName: 'Ada' });
    expect(host.ws.last('room-created')).toEqual({ type: 'room-created', roomCode: 612 });
    expect(host.ws.last('lobby-update')?.players).toEqual([{ peerId: host.peerId, name: 'Ada', isHost: true }]);
  });

  it('ignores a requested code that is not this room', () => {
    const { join, send } = setup();
    const host = join();
    send(host.peerId, { type: 'create-room', playerName: 'Ada', roomCode: 700 });
    expect(host.ws.last('room-error')).toBeDefined();
    expect(host.ws.last('room-created')).toBeUndefined();
  });

  it('lets a guest join and caps the room at two players', () => {
    const { join, send } = setup();
    const host = join();
    send(host.peerId, { type: 'create-room', playerName: 'Ada' });
    const guest = join();
    send(guest.peerId, { type: 'join-room', roomCode: 612, playerName: 'Bo' });
    expect(host.ws.last('lobby-update')?.players).toHaveLength(2);

    const third = join();
    send(third.peerId, { type: 'join-room', roomCode: 612, playerName: 'Cy' });
    expect(third.ws.last('room-error')).toMatchObject({ message: 'Room is full' });
  });

  it('reports Room not found before a host exists, and for the wrong code', () => {
    const { join, send } = setup();
    const early = join();
    send(early.peerId, { type: 'join-room', roomCode: 612, playerName: 'Bo' });
    expect(early.ws.last('room-error')).toMatchObject({ message: 'Room not found' });

    const host = join();
    send(host.peerId, { type: 'create-room', playerName: 'Ada' });
    const wrong = join();
    send(wrong.peerId, { type: 'join-room', roomCode: 613, playerName: 'Bo' });
    expect(wrong.ws.last('room-error')).toMatchObject({ message: 'Room not found' });
  });

  it('truncates absurd player names', () => {
    const { join, send } = setup();
    const host = join();
    send(host.peerId, { type: 'create-room', playerName: 'x'.repeat(5000) });
    const players = host.ws.last('lobby-update')?.players as { name: string }[];
    expect(players[0]!.name).toHaveLength(24);
  });

  it('check-room only says joinable for this code with a free seat', () => {
    const { join, send } = setup();
    const host = join();
    send(host.peerId, { type: 'create-room', playerName: 'Ada' });
    const probe = join();
    send(probe.peerId, { type: 'check-room', roomCode: 612 });
    expect(probe.ws.last('room-check')).toMatchObject({ exists: true });
    send(probe.peerId, { type: 'check-room', roomCode: 613 });
    expect(probe.ws.last('room-check')).toMatchObject({ roomCode: 613, exists: false });
  });

  it('dissolves when the host leaves the lobby and closes the guest socket', () => {
    const { core, join, send, onClosed } = setup();
    const host = join();
    send(host.peerId, { type: 'create-room', playerName: 'Ada' });
    const guest = join();
    send(guest.peerId, { type: 'join-room', roomCode: 612, playerName: 'Bo' });

    core.disconnect(host.peerId);
    expect(guest.ws.last('room-error')).toMatchObject({ message: 'Host left the room' });
    expect(guest.ws.closed?.code).toBe(1000);
    expect(core.hasRoom).toBe(false);
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it('only the host can kick, and only with LOBBY_KICK', () => {
    const { join, send } = setup();
    const host = join();
    send(host.peerId, { type: 'create-room', playerName: 'Ada' });
    const guest = join();
    send(guest.peerId, { type: 'join-room', roomCode: 612, playerName: 'Bo' });

    send(guest.peerId, { type: 'send', to: host.peerId, payload: JSON.stringify({ type: 'LOBBY_KICK' }) });
    expect(host.ws.last('message')).toBeUndefined();

    send(host.peerId, { type: 'send', to: guest.peerId, payload: JSON.stringify({ type: 'OTHER' }) });
    expect(guest.ws.last('message')).toBeUndefined();

    send(host.peerId, { type: 'send', to: guest.peerId, payload: JSON.stringify({ type: 'LOBBY_KICK' }) });
    expect(guest.ws.last('message')).toBeDefined();
    expect(host.ws.last('lobby-update')?.players).toHaveLength(1);
  });
});

describe('RoomCore claim', () => {
  it('hands a code to only one host at a time and frees it when they leave', () => {
    const { core, join } = setup();
    expect(core.claim()).toBe(true);
    expect(core.claim()).toBe(false);
    const host = join();
    core.disconnect(host.peerId);
    expect(core.claim()).toBe(true);
  });
});

describe('RoomCore game', () => {
  function startedRoom() {
    const ctx = setup();
    const host = ctx.join();
    ctx.send(host.peerId, { type: 'create-room', playerName: 'Ada' });
    const guest = ctx.join();
    ctx.send(guest.peerId, { type: 'join-room', roomCode: 612, playerName: 'Bo' });
    return { ...ctx, host, guest };
  }

  it('refuses to start with only one player', () => {
    const { join, send } = setup();
    const host = join();
    send(host.peerId, { type: 'create-room', playerName: 'Ada' });
    send(host.peerId, { type: 'start-game' });
    expect(host.ws.last('room-error')).toMatchObject({ message: 'Need 2 players to start' });
  });

  it('starts the starter game for both players', () => {
    const { send, host, guest } = startedRoom();
    send(guest.peerId, { type: 'start-game' });
    expect(guest.ws.last('room-error')).toMatchObject({ message: 'Only the host can start' });

    send(host.peerId, { type: 'start-game' });
    expect(host.ws.last('game-started')).toMatchObject({ serverPeerId: 'server', isResume: false });
    expect(guest.ws.last('game-started')).toBeDefined();
    expect(host.ws.sent.some(m => m.type === 'message')).toBe(true);
  });

  it('rejects oversized or malformed boards and falls back to the starter game', () => {
    const { send, host } = startedRoom();
    const huge = { gameNumber: 1, airDate: 'x', round1: Array.from({ length: 500 }, () => ({ name: 'a', clues: [] })), round2: [] };
    send(host.peerId, { type: 'start-game', board: huge });
    const started = host.ws.last('game-started') as { board: { gameNumber: number } };
    expect(started.board.gameNumber).toBe(0);
  });

  it('holds an emptied game for the grace period, then dissolves', () => {
    const { core, send, host, guest, onClosed } = startedRoom();
    send(host.peerId, { type: 'start-game' });
    core.disconnect(host.peerId);
    core.disconnect(guest.peerId);
    vi.advanceTimersByTime(4 * 60 * 1000);
    expect(core.hasRoom).toBe(true);
    expect(onClosed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2 * 60 * 1000);
    expect(core.hasRoom).toBe(false);
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lets a dropped player rejoin a running game', () => {
    const { core, join, send, host, guest } = startedRoom();
    send(host.peerId, { type: 'start-game' });
    core.disconnect(guest.peerId);
    expect(host.ws.last('peer-disconnected')).toBeDefined();
    const back = join();
    send(back.peerId, { type: 'join-room', roomCode: 612, playerName: 'Bo' });
    expect(back.ws.last('game-started')).toMatchObject({ isResume: true });
    expect(host.ws.last('peer-connected')).toMatchObject({ peerId: back.peerId });
  });
});

describe('RoomCore timers', () => {
  it('closes a room after the idle timeout with a clear message', () => {
    const { core, join, send, onClosed } = setup({ idleTimeoutMs: 30 * 60 * 1000 });
    const host = join();
    send(host.peerId, { type: 'create-room', playerName: 'Ada' });
    vi.advanceTimersByTime(29 * 60 * 1000);
    expect(host.ws.closed).toBeNull();
    vi.advanceTimersByTime(2 * 60 * 1000);
    expect(host.ws.last('room-error')).toMatchObject({ message: expect.stringContaining('inactivity') });
    expect(host.ws.closed?.code).toBe(1000);
    expect(core.hasRoom).toBe(false);
    expect(onClosed).toHaveBeenCalled();
  });

  it('any client message resets the idle clock', () => {
    const { join, send } = setup({ idleTimeoutMs: 30 * 60 * 1000 });
    const host = join();
    send(host.peerId, { type: 'create-room', playerName: 'Ada' });
    vi.advanceTimersByTime(25 * 60 * 1000);
    send(host.peerId, { type: 'check-room', roomCode: 612 });
    vi.advanceTimersByTime(25 * 60 * 1000);
    expect(host.ws.closed).toBeNull();
  });

  it('pings connected sockets so quiet connections stay open', () => {
    const { join } = setup({ keepaliveMs: 25_000 });
    const host = join();
    vi.advanceTimersByTime(50_000);
    expect(host.ws.sent.filter(m => m.type === 'ping')).toHaveLength(2);
  });

  it('stops all timers once the last socket leaves an uncreated room', () => {
    const { core, join, onClosed } = setup();
    const host = join();
    core.disconnect(host.peerId);
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('RoomCore limits', () => {
  it('turns away a client on an older protocol with an update message', () => {
    const { core } = setup();
    const ws = new FakeSocket();
    expect(core.connect(ws, '0')).toBeNull();
    expect(ws.last('room-error')?.message).toMatch(/Update the app/);
    expect(ws.closed?.code).toBe(1008);
    expect(core.connectionCount).toBe(0);
  });

  it('caps how many sockets one room accepts', () => {
    const { core, join } = setup({ maxConnections: 2 });
    join();
    join();
    const extra = new FakeSocket();
    expect(core.connect(extra)).toBeNull();
    expect(extra.last('room-error')?.message).toMatch(/busy/);
    expect(core.connectionCount).toBe(2);
  });

  it('disconnects a socket that floods messages', () => {
    const { core, join, send } = setup({ maxMessagesPerSecond: 5 });
    const spammer = join();
    for (let i = 0; i < 6; i++) send(spammer.peerId, { type: 'check-room', roomCode: 612 });
    expect(spammer.ws.closed?.code).toBe(1008);
    expect(core.connectionCount).toBe(0);

    const steady = join();
    for (let i = 0; i < 5; i++) {
      send(steady.peerId, { type: 'check-room', roomCode: 612 });
      vi.advanceTimersByTime(300);
    }
    expect(steady.ws.closed).toBeNull();
  });

  it('starts a looked-up game by number when the host sends no board', () => {
    const board = {
      gameNumber: 42,
      airDate: '2001-01-01',
      round1: [{ name: 'LOOKED UP', clues: [{ value: 200, text: 'T', answer: 'A' }] }],
      round2: [],
    };
    const lookupGame = vi.fn((n: number) => (n === 42 ? board : null));
    const { join, send } = setup({ allowSolo: true, lookupGame });
    const host = join();
    send(host.peerId, { type: 'create-room', playerName: 'Ada' });
    send(host.peerId, { type: 'start-game', gameId: 42 });
    expect(lookupGame).toHaveBeenCalledWith(42);
    expect(host.ws.last('game-started')?.board).toEqual(board);
  });
});

