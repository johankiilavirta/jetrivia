import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createRelayServer, type RelayServerHandle } from '../index.js';

interface TestClient {
  ws: WebSocket;
  peerId: string;
  messages: Record<string, unknown>[];
  waitFor: (predicate: (msg: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<Record<string, unknown>>;
  send: (msg: object) => void;
  close: () => Promise<void>;
}

async function connectClient(port: number, room?: number): Promise<TestClient> {
  const query = new URLSearchParams({ v: '1' });
  if (room != null) query.set('room', String(room));
  const ws = new WebSocket(`ws://127.0.0.1:${port}?${query}`);
  const messages: Record<string, unknown>[] = [];
  const waiters: Array<{
    predicate: (msg: Record<string, unknown>) => boolean;
    resolve: (msg: Record<string, unknown>) => void;
  }> = [];

  ws.on('message', (raw) => {
    const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
    messages.push(parsed);
    for (let i = waiters.length - 1; i >= 0; i--) {
      const waiter = waiters[i]!;
      if (waiter.predicate(parsed)) {
        waiters.splice(i, 1);
        waiter.resolve(parsed);
      }
    }
  });

  const waitFor = (
    predicate: (msg: Record<string, unknown>) => boolean,
    timeoutMs = 2000,
  ): Promise<Record<string, unknown>> => {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for relay message')), timeoutMs);
      waiters.push({
        predicate,
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
    });
  };

  const welcome = await waitFor(m => m.type === 'welcome');
  const peerId = String(welcome.peerId);

  return {
    ws,
    peerId,
    messages,
    waitFor,
    send: (msg: object) => ws.send(JSON.stringify(msg)),
    close: () =>
      new Promise<void>((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) {
          resolve();
          return;
        }
        ws.once('close', () => resolve());
        ws.close();
      }),
  };
}

describe('relay server', () => {
  let relay: RelayServerHandle | null = null;
  const openClients: TestClient[] = [];

  afterEach(async () => {
    await Promise.all(openClients.splice(0).map(c => c.close()));
    if (relay) {
      await relay.close();
      relay = null;
    }
  });

  it('serves /health, starter game info (/game-info/0), and 404 for unknown games', async () => {
    relay = await createRelayServer({ port: 0, quiet: true });

    const healthRes = await fetch(`http://127.0.0.1:${relay.port}/health`);
    expect(healthRes.status).toBe(200);
    await expect(healthRes.json()).resolves.toEqual({
      ok: true,
      service: 'je-trivia-relay',
      version: 'dev',
    });

    const game0Res = await fetch(`http://127.0.0.1:${relay.port}/game-info/0`);
    expect(game0Res.status).toBe(200);
    const game0 = await game0Res.json() as { round1: unknown[]; round2: unknown[] };
    expect(game0.round1.length).toBeGreaterThan(0);
    expect(game0.round2.length).toBeGreaterThan(0);

    const missingRes = await fetch(`http://127.0.0.1:${relay.port}/game-info/999999`);
    expect(missingRes.status).toBe(404);
  });

  it('runs a full lobby, kick, game start, gameplay action, and grace-period dissolve lifecycle', async () => {
    relay = await createRelayServer({ port: 0, emptyRoomGraceMs: 80, quiet: true });

    const host = await connectClient(relay.port);
    openClients.push(host);

    host.send({ type: 'create-room', playerName: 'Alice' });
    const created = await host.waitFor(m => m.type === 'room-created');
    const roomCode = Number(created.roomCode);
    expect(roomCode).toBeGreaterThanOrEqual(500);
    expect(roomCode).toBeLessThanOrEqual(999);
    expect(relay.roomCount()).toBe(1);

    const guest = await connectClient(relay.port, roomCode);
    openClients.push(guest);

    guest.send({ type: 'join-room', roomCode, playerName: 'Bob' });
    await guest.waitFor(
      m => m.type === 'lobby-update' && Array.isArray(m.players) && m.players.length === 2,
    );

    host.send({
      type: 'send',
      to: guest.peerId,
      payload: JSON.stringify({ type: 'LOBBY_KICK' }),
    });
    const kickMsg = await guest.waitFor(m => m.type === 'message');
    expect(JSON.parse(String(kickMsg.payload))).toEqual({ type: 'LOBBY_KICK' });

    const guest2 = await connectClient(relay.port, roomCode);
    openClients.push(guest2);
    guest2.send({ type: 'join-room', roomCode, playerName: 'Bob' });
    await guest2.waitFor(
      m => m.type === 'lobby-update' && Array.isArray(m.players) && m.players.length === 2,
    );

    host.send({ type: 'start-game', gameId: 0 });
    const hostStarted = await host.waitFor(m => m.type === 'game-started');
    const guestStarted = await guest2.waitFor(m => m.type === 'game-started');
    expect(hostStarted.serverPeerId).toBe('server');
    expect(guestStarted.serverPeerId).toBe('server');
    expect(hostStarted.board).toBeTruthy();

    const hostStateMsg = await host.waitFor(
      m => m.type === 'message' && String(m.payload).includes('"STATE_UPDATE"'),
    );
    expect(hostStateMsg.from).toBe('server');

    await Promise.all([host.close(), guest2.close()]);
    expect(relay.roomCount()).toBe(1);

    const rejoining = await connectClient(relay.port, roomCode);
    openClients.push(rejoining);
    rejoining.send({ type: 'join-room', roomCode, playerName: 'Alice' });
    const resumed = await rejoining.waitFor(m => m.type === 'game-started');
    expect(resumed.isResume).toBe(true);

    await rejoining.close();
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(relay.roomCount()).toBe(0);
  });

  it('dissolves a lobby room and notifies the guest when the host leaves', async () => {
    relay = await createRelayServer({ port: 0, quiet: true });

    const host = await connectClient(relay.port, 612);
    const guest = await connectClient(relay.port, 612);
    openClients.push(host, guest);

    host.send({ type: 'create-room', playerName: 'Alice', roomCode: 612 });
    await host.waitFor(m => m.type === 'room-created');

    guest.send({ type: 'join-room', roomCode: 612, playerName: 'Bob' });
    await guest.waitFor(
      m => m.type === 'lobby-update' && Array.isArray(m.players) && m.players.length === 2,
    );

    await host.close();
    const errMsg = await guest.waitFor(m => m.type === 'room-error');
    expect(errMsg.message).toBe('Host left the room');
    expect(relay.roomCount()).toBe(0);
  });

  it('keeps each socket in the room it connected to', async () => {
    relay = await createRelayServer({ port: 0, quiet: true });

    const host = await connectClient(relay.port, 701);
    openClients.push(host);

    host.send({ type: 'create-room', playerName: 'Alice', roomCode: 701 });
    await host.waitFor(m => m.type === 'room-created' && m.roomCode === 701);

    host.send({ type: 'create-room', playerName: 'Alice', roomCode: 702 });
    await host.waitFor(m => m.type === 'room-error');
    host.send({ type: 'check-room', roomCode: 702 });
    const check = await host.waitFor(m => m.type === 'room-check' && m.roomCode === 702);
    expect(check.exists).toBe(false);
    expect(relay.roomCount()).toBe(1);
  });

  it('turns away clients speaking an older protocol with an update message', async () => {
    relay = await createRelayServer({ port: 0, quiet: true });

    const ws = new WebSocket(`ws://127.0.0.1:${relay.port}?v=0`);
    const messages: Record<string, unknown>[] = [];
    ws.on('message', raw => messages.push(JSON.parse(String(raw)) as Record<string, unknown>));
    const code = await new Promise<number>(resolve => ws.once('close', c => resolve(c)));
    expect(code).toBe(1008);
    expect(messages).toEqual([expect.objectContaining({ type: 'room-error', message: expect.stringContaining('Update the app') })]);
  });

  it('rejects oversized WebSocket frames without crashing the relay', async () => {
    relay = await createRelayServer({ port: 0, maxPayloadBytes: 1024, quiet: true });

    const attacker = await connectClient(relay.port);
    const healthy = await connectClient(relay.port);
    openClients.push(attacker, healthy);

    const closed = new Promise<number>(resolve => {
      attacker.ws.once('close', code => resolve(code));
    });
    attacker.ws.send('x'.repeat(2048));
    expect(await closed).toBe(1009);

    healthy.send({ type: 'create-room', playerName: 'Alice' });
    const created = await healthy.waitFor(m => m.type === 'room-created');
    expect(Number(created.roomCode)).toBeGreaterThanOrEqual(500);
    expect(relay.roomCount()).toBe(1);
  });
});
