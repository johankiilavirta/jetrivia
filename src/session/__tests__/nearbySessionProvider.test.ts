import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient, sendAction, type GameClient } from '../../engine/client.js';
import { createInitialState } from '../../engine/reducer.js';
import type { GameData } from '../../data/gameLoader';
import type { SessionControlMessage } from '../sessionProvider';

/**
 * Fake in-JS "native layer" standing in for the NearbyNetwork Expo module
 * (which is null under vitest — no iOS runtime). The real module is one
 * singleton per device; here several providers share one mock, so the bus
 * tracks which fake device is "running" (set explicitly around provider
 * calls, and automatically while delivering events) and routes host(),
 * browse(), connect(), send() and stop() between devices accordingly.
 */
const bus = vi.hoisted(() => {
  interface Device {
    peerId: string;
    dead: boolean;
    listeners: Map<string, ((payload: never) => void)[]>;
  }
  const state = {
    devices: [] as Device[],
    current: null as Device | null,
    hosting: null as { device: Device; name: string; roomCode: number } | null,
  };
  function emit(device: Device, event: string, payload: unknown): void {
    const prev = state.current;
    state.current = device;
    try {
      for (const cb of [...(device.listeners.get(event) ?? [])]) (cb as (p: unknown) => void)(payload);
    } finally {
      state.current = prev;
    }
  }
  const find = (peerId: string) => state.devices.find(d => d.peerId === peerId);
  const module = {
    addListener(event: string, cb: (payload: never) => void) {
      const device = state.current!;
      const arr = device.listeners.get(event) ?? [];
      arr.push(cb);
      device.listeners.set(event, arr);
      return {
        remove() {
          const list = device.listeners.get(event) ?? [];
          const i = list.indexOf(cb);
          if (i >= 0) list.splice(i, 1);
        },
      };
    },
    host(roomCode: number, displayName: string) {
      state.hosting = { device: state.current!, name: displayName, roomCode };
    },
    // The Multipeer module's Swift browse() declares no arguments, and Expo
    // rejects calls that pass extra ones, so the fake does too.
    browse(...args: unknown[]) {
      if (args.length > 0) throw new Error(`NearbyNetwork.browse() takes no arguments, got ${args.length}`);
      const browser = state.current!;
      const h = state.hosting;
      if (h) emit(browser, 'onPeerFound', { peerId: h.device.peerId, name: h.name, roomCode: h.roomCode });
    },
    connect(peerId: string) {
      const caller = state.current!;
      const target = find(peerId);
      if (!target || target.dead) return;
      emit(target, 'onPeerConnected', { peerId: caller.peerId });
      emit(caller, 'onPeerConnected', { peerId: target.peerId });
    },
    send(peerId: string, message: string) {
      const sender = state.current!;
      if (sender.dead) return;
      const target = find(peerId);
      if (!target || target.dead) return;
      emit(target, 'onMessage', { peerId: sender.peerId, message });
    },
    stop() {
      const caller = state.current!;
      caller.dead = true;
      if (state.hosting?.device === caller) state.hosting = null;
      for (const other of state.devices) {
        if (other !== caller && !other.dead) emit(other, 'onPeerDisconnected', { peerId: caller.peerId });
      }
    },
  };
  return {
    module,
    begin(peerId: string): Device {
      const device: Device = { peerId, dead: false, listeners: new Map() };
      state.devices.push(device);
      state.current = device;
      return device;
    },
    run<T>(device: Device, fn: () => T): T {
      const prev = state.current;
      state.current = device;
      try { return fn(); } finally { state.current = prev; }
    },
    killSilently(peerId: string) {
      const device = find(peerId);
      if (!device) return;
      device.dead = true;
      state.current = device;
      if (state.hosting?.device === device) state.hosting = null;
    },
    activate(peerId: string) {
      state.current = find(peerId) ?? state.current;
    },
    emitTo(peerId: string, event: string, payload: unknown) {
      const device = find(peerId);
      if (device) emit(device, event, payload);
    },
    reset() {
      state.devices = [];
      state.current = null;
      state.hosting = null;
    },
  };
});

vi.mock('nearby-network', () => ({ default: bus.module }));

/** Small two-round fixture standing in for the bundled season data:
 *  2+2 clues in round 1, 2 in round 2 → totalClues 6, plus a final. */
const fixtures = vi.hoisted(() => {
  const cat = (name: string, n: number) => ({
    name,
    clues: Array.from({ length: n }, (_, r) => ({ value: (r + 1) * 200, text: `${name} Q${r}`, answer: `A${r}` })),
  });
  return {
    game: (gameNumber: number) => ({
      gameNumber,
      airDate: '1984-09-10',
      round1: [cat('R1A', 2), cat('R1B', 2)],
      round2: [cat('R2A', 2)],
      final: { category: 'FJ', text: 'FJ Q', answer: 'FJ A' },
    }),
  };
});

vi.mock('../../data/gameLoader', () => ({
  loadGameIndex: () => ({ totalGames: 3, seasons: [{ file: 'season-test.json', startGame: 1, endGame: 3 }] }),
  loadGame: (n: number) => (n >= 1 && n <= 3 ? fixtures.game(n) : null),
  getRandomGameNumber: (total: number) => Math.floor(Math.random() * total) + 1,
}));

// Import after the mocks so the provider binds to the fake native module.
import { NearbySessionProvider } from '../nearbySessionProvider';

interface TestPeer {
  provider: NearbySessionProvider;
  controls: SessionControlMessage[];
  client: GameClient | null;
  run<T>(fn: () => T): T;
}

/** Construct a provider on its own fake device, mirroring App.tsx's
 *  handlers: collect control messages and install the game client
 *  synchronously on game-started (before the host links transports). */
function createPeer(role: 'host' | 'guest', peerId: string): TestPeer {
  const device = bus.begin(peerId);
  const provider = bus.run(device, () => new NearbySessionProvider(role));
  const peer: TestPeer = {
    provider,
    controls: [],
    client: null,
    run: fn => bus.run(device, fn),
  };
  provider.onControlMessage(msg => {
    peer.controls.push(msg);
    if (msg.type === 'game-started' && !peer.client) peer.client = createClient(provider);
  });
  return peer;
}

function lastOfType(peer: TestPeer, type: string): SessionControlMessage | undefined {
  return [...peer.controls].reverse().find(m => m.type === type);
}

/** Host creates room 423, guest browses and joins, lobby settles. */
function setupLobby(): { host: TestPeer; guest: TestPeer } {
  const host = createPeer('host', 'HOST');
  const guest = createPeer('guest', 'GUEST-1');
  host.run(() => host.provider.createRoom('Alice', 423));
  guest.run(() => guest.provider.joinRoom(423, 'Bob'));
  return { host, guest };
}

const clue = { id: 0, category: 'R1A', text: 'R1A Q0', answer: 'A0', value: 200 };
const auth = (epoch: number, leaderId = `leader-${epoch}`) => ({ roomId: 'room-a', epoch, leaderId });

describe('NearbySessionProvider', () => {
  beforeEach(() => bus.reset());
  afterEach(() => vi.useRealTimers());

  it('runs the lobby handshake over the fake native link', () => {
    const { host, guest } = setupLobby();
    const hostLobby = lastOfType(host, 'lobby-update');
    const guestLobby = lastOfType(guest, 'lobby-update');
    const names = (m: SessionControlMessage | undefined) =>
      (m?.players as { name: string }[] | undefined)?.map(p => p.name);
    expect(typeof lastOfType(host, 'room-created')?.roomId).toBe('string');
    expect(lastOfType(host, 'room-created')?.epoch).toBe(1);
    expect(names(hostLobby)).toEqual(['Alice', 'Bob']);
    expect(names(guestLobby)).toEqual(['Alice', 'Bob']);

    guest.run(() => guest.provider.stop());

    expect(names(lastOfType(host, 'lobby-update'))).toEqual(['Alice']);
  });

  it('starts a game with a real board on both sides (gameId)', () => {
    const { host, guest } = setupLobby();
    host.run(() => host.provider.startGame({ gameId: 2, buzzPenaltyEnabled: true }));

    const hostStarted = lastOfType(host, 'game-started');
    const guestStarted = lastOfType(guest, 'game-started');
    expect((hostStarted?.board as GameData).gameNumber).toBe(2);
    expect((guestStarted?.board as GameData).gameNumber).toBe(2);
    expect(hostStarted?.isResume).toBe(false);
    expect(guestStarted?.isResume).toBe(false);

    // The server was armed from the board: fixture clue count + final clue.
    expect(host.client?.state?.totalClues).toBe(6);
    expect(guest.client?.state?.totalClues).toBe(6);
    expect(host.client?.state?.buzzPenaltyEnabled).toBe(true);
    expect(guest.client?.state?.buzzPenaltyEnabled).toBe(true);
    expect(guest.client?.state?.finalClue).toEqual({ category: 'FJ', text: 'FJ Q', answer: 'FJ A' });
    expect(host.client?.playerId).toBe('alice');
    expect(guest.client?.playerId).toBe('bob');

    host.run(() => host.provider.stop());
  });

  it('round-trips gameplay between guest and the host-side server', () => {
    const { host, guest } = setupLobby();
    host.run(() => host.provider.startGame({ gameId: 1 }));

    guest.run(() => sendAction(guest.provider, 'server', { type: 'SELECT_CLUE', clue }));
    expect(host.client?.state?.status).toBe('CLUE_READING');
    expect(guest.client?.state?.status).toBe('CLUE_READING');
    expect(guest.client?.state?.clueSelectPlayerId).toBe('bob');

    host.run(() => host.provider.stop());
  });

  it('picks a random real game when no gameId is given', () => {
    const { host, guest } = setupLobby();
    host.run(() => host.provider.startGame());

    const board = lastOfType(guest, 'game-started')?.board as GameData;
    expect(board.gameNumber).toBeGreaterThanOrEqual(1);
    expect(board.gameNumber).toBeLessThanOrEqual(3);
    expect(host.client?.state?.totalClues).toBe(6);

    host.run(() => host.provider.stop());
  });

  it('falls back to the demo board for an unknown game number', () => {
    const { host, guest } = setupLobby();
    host.run(() => host.provider.startGame({ gameId: 99 }));

    expect(lastOfType(host, 'game-started')?.board).toBeNull();
    expect(lastOfType(guest, 'game-started')?.board).toBeNull();
    expect(host.client?.state?.totalClues).toBe(30);
    expect(host.client?.state?.finalClue).toBeNull();

    host.run(() => host.provider.stop());
  });

  it('reattaches a rejoining guest mid-game with the original board and state', () => {
    const { host, guest } = setupLobby();
    host.run(() => host.provider.startGame({ gameId: 1 }));

    // Burn a clue, then the guest's device dies mid-game.
    guest.run(() => sendAction(guest.provider, 'server', { type: 'SKIP_CLUE', clueId: 5 }));
    expect(host.client?.state?.burnedClueIds).toContain(5);

    let hostSawDisconnect = false;
    let hostSawReconnect = false;
    host.provider.onPeerDisconnected(() => { hostSawDisconnect = true; });
    host.provider.onPeerConnected(() => { hostSawReconnect = true; });

    guest.run(() => guest.provider.stop());
    expect(hostSawDisconnect).toBe(true);

    // A fresh guest provider (relaunched app) browses back in by name.
    const rejoined = createPeer('guest', 'GUEST-2');
    rejoined.run(() => rejoined.provider.joinRoom(423, 'Bob'));

    const started = lastOfType(rejoined, 'game-started');
    expect(started?.isResume).toBe(true);
    expect((started?.board as GameData).gameNumber).toBe(1);
    // No lobby detour on rejoin.
    expect(rejoined.controls.some(m => m.type === 'lobby-update')).toBe(false);

    // game-ready reattached the seat by name and pushed the live state.
    expect(rejoined.client?.playerId).toBe('bob');
    expect(rejoined.client?.state?.burnedClueIds).toContain(5);
    expect(hostSawReconnect).toBe(false);

    // The host UI clears its disconnected state only once the rejoining
    // app confirms the game screen has mounted.
    rejoined.run(() => sendAction(rejoined.provider, 'server', { type: 'CLIENT_SCREEN_READY' }));
    expect(hostSawReconnect).toBe(true);

    // The re-linked connection carries gameplay both ways again.
    rejoined.run(() => sendAction(rejoined.provider, 'server', { type: 'SKIP_CLUE', clueId: 6 }));
    expect(host.client?.state?.burnedClueIds).toContain(6);
    expect(rejoined.client?.state?.burnedClueIds).toContain(6);

    host.run(() => host.provider.stop());
  });

  it('resumes from a saved snapshot: server seeded, both sides told isResume', () => {
    const { host, guest } = setupLobby();
    const saved = {
      ...createInitialState(['Alice', 'Bob'], 6, { category: 'FJ', text: 'FJ Q', answer: 'FJ A' }),
      burnedClueIds: [0, 5],
    };
    saved.players['alice']!.score = 400;

    host.run(() => host.provider.startGame({ resume: { state: saved, board: fixtures.game(3) } }));

    expect(lastOfType(host, 'game-started')?.isResume).toBe(true);
    expect(lastOfType(guest, 'game-started')?.isResume).toBe(true);
    expect((lastOfType(guest, 'game-started')?.board as GameData).gameNumber).toBe(3);

    // Seats reattach by name; scores and burned clues carry over.
    expect(host.client?.playerId).toBe('alice');
    expect(host.client?.state?.players['alice']?.score).toBe(400);
    expect(guest.client?.state?.burnedClueIds).toEqual([0, 5]);
    expect(guest.client?.state?.totalClues).toBe(6);

    host.run(() => host.provider.stop());
  });

  it('lets a surviving guest promote a saved nearby game and the old host rejoin', () => {
    const promoted = createPeer('host', 'GUEST-PROMOTED');
    const saved = {
      ...createInitialState(['Alice', 'Bob'], 6, { category: 'FJ', text: 'FJ Q', answer: 'FJ A' }),
      burnedClueIds: [0, 5],
    };
    saved.players['alice']!.score = 400;

    promoted.run(() => promoted.provider.createRoom('Bob', 423, auth(2, 'leader-bob')));
    promoted.run(() => promoted.provider.startGame({ resume: { state: saved, board: fixtures.game(3) } }));

    const promotedStarted = lastOfType(promoted, 'game-started');
    expect(promotedStarted?.isResume).toBe(true);
    expect(promotedStarted?.roomId).toBe('room-a');
    expect(promotedStarted?.epoch).toBe(2);
    expect((promotedStarted?.board as GameData).gameNumber).toBe(3);
    expect(promoted.client?.playerId).toBe('bob');
    expect(promoted.client?.state?.players['alice']?.score).toBe(400);
    expect(promoted.client?.state?.burnedClueIds).toEqual([0, 5]);

    const formerHost = createPeer('guest', 'HOST-REJOIN');
    formerHost.run(() => formerHost.provider.joinRoom(423, 'Alice', auth(1, 'leader-alice')));

    const rejoinStarted = lastOfType(formerHost, 'game-started');
    expect(rejoinStarted?.isResume).toBe(true);
    expect(rejoinStarted?.roomId).toBe('room-a');
    expect(rejoinStarted?.epoch).toBe(2);
    expect((rejoinStarted?.board as GameData).gameNumber).toBe(3);
    expect(formerHost.client?.playerId).toBe('alice');
    expect(formerHost.client?.state?.players['alice']?.score).toBe(400);

    formerHost.run(() => sendAction(formerHost.provider, 'server', { type: 'SKIP_CLUE', clueId: 6 }));
    expect(promoted.client?.state?.burnedClueIds).toContain(6);
    expect(formerHost.client?.state?.burnedClueIds).toContain(6);

    promoted.run(() => promoted.provider.stop());
  });

  it('surfaces a newer epoch so a stale nearby host can demote', () => {
    const staleHost = createPeer('host', 'HOST');
    const newerAuthority = createPeer('guest', 'GUEST-PROMOTED');

    staleHost.run(() => staleHost.provider.createRoom('Alice', 423, auth(1, 'leader-alice')));
    newerAuthority.run(() => newerAuthority.provider.joinRoom(423, 'Bob', auth(2, 'leader-bob')));

    const superseded = lastOfType(staleHost, 'superseded-host');
    expect(superseded?.roomId).toBe('room-a');
    expect(superseded?.epoch).toBe(2);
    expect(superseded?.oldEpoch).toBe(1);
    expect(lastOfType(newerAuthority, 'room-error')?.message).toBe('A newer Nearby host is active');
  });

  it('uses leader id to demote a same-epoch stale nearby host', () => {
    const staleHost = createPeer('host', 'HOST');

    staleHost.run(() => staleHost.provider.createRoom('Alice', 423, auth(2, 'leader-a')));
    bus.emitTo('HOST', 'onMessage', {
      peerId: 'OTHER-HOST',
      message: JSON.stringify({
        __nearby: true,
        type: 'authority-hello',
        roomCode: 423,
        roomId: 'room-a',
        epoch: 2,
        leaderId: 'leader-z',
      }),
    });

    const superseded = lastOfType(staleHost, 'superseded-host');
    expect(superseded?.roomId).toBe('room-a');
    expect(superseded?.epoch).toBe(2);
    expect(superseded?.leaderId).toBe('leader-z');
    expect(superseded?.oldLeaderId).toBe('leader-a');
  });

  it('does not mark a stale lower-epoch host connected while recovering', async () => {
    vi.useFakeTimers();
    const host = createPeer('host', 'HOST');
    const guest = createPeer('guest', 'GUEST');

    host.run(() => host.provider.createRoom('Alice', 423, auth(2, 'leader-bob')));
    guest.run(() => guest.provider.joinRoom(423, 'Bob', auth(2, 'leader-bob')));
    bus.killSilently('HOST');
    await vi.advanceTimersByTimeAsync(3200);

    expect(lastOfType(guest, 'host-liveness')?.state).toBe('dead');
    const controlsAfterDead = guest.controls.length;

    const staleHost = createPeer('host', 'STALE-HOST');
    staleHost.run(() => staleHost.provider.createRoom('Alice', 423, auth(1, 'leader-alice')));
    guest.run(() => guest.provider.joinRoom(423, 'Bob', auth(2, 'leader-bob')));

    const emittedAfterDead = guest.controls.slice(controlsAfterDead);
    expect(emittedAfterDead.some(m => m.type === 'host-liveness' && m.state === 'connected')).toBe(false);
    expect(lastOfType(guest, 'room-error')?.message).toBe('A newer Nearby host is active');
  });

  it('does not mark a lower-leader same-epoch host connected while recovering', async () => {
    vi.useFakeTimers();
    const host = createPeer('host', 'HOST');
    const guest = createPeer('guest', 'GUEST');

    host.run(() => host.provider.createRoom('Alice', 423, auth(2, 'leader-z')));
    guest.run(() => guest.provider.joinRoom(423, 'Bob', auth(2, 'leader-z')));
    bus.killSilently('HOST');
    await vi.advanceTimersByTimeAsync(3200);

    expect(lastOfType(guest, 'host-liveness')?.state).toBe('dead');
    const controlsAfterDead = guest.controls.length;

    const lowerLeaderHost = createPeer('host', 'LOWER-HOST');
    lowerLeaderHost.run(() => lowerLeaderHost.provider.createRoom('Alice', 423, auth(2, 'leader-a')));
    guest.run(() => guest.provider.joinRoom(423, 'Bob', auth(2, 'leader-z')));

    const emittedAfterDead = guest.controls.slice(controlsAfterDead);
    expect(emittedAfterDead.some(m => m.type === 'host-liveness' && m.state === 'connected')).toBe(false);
    expect(lastOfType(guest, 'room-error')?.message).toBe('A newer Nearby host is active');
  });

  it('detects a silent host death with the heartbeat watchdog', async () => {
    vi.useFakeTimers();
    const { guest } = setupLobby();
    const disconnected: string[] = [];
    guest.provider.onPeerDisconnected(peerId => disconnected.push(peerId));

    bus.killSilently('HOST');
    await vi.advanceTimersByTimeAsync(3200);

    expect(disconnected).toEqual(['server']);
    expect(lastOfType(guest, 'host-liveness')?.state).toBe('dead');
  });

  it('detects silent host death after native connect even before authority arrives', async () => {
    vi.useFakeTimers();
    createPeer('host', 'HOST');
    const guest = createPeer('guest', 'GUEST');
    const disconnected: string[] = [];

    guest.provider.onPeerDisconnected(peerId => disconnected.push(peerId));
    guest.run(() => guest.provider.joinRoom(423, 'Bob', auth(2, 'leader-bob')));
    bus.emitTo('GUEST', 'onPeerConnected', { peerId: 'HOST' });
    bus.killSilently('HOST');

    await vi.advanceTimersByTimeAsync(3200);

    expect(disconnected).toEqual(['server']);
    expect(lastOfType(guest, 'host-liveness')?.state).toBe('dead');
  });

  it('candidate defers to the returning committed host within the lease and never commits', async () => {
    vi.useFakeTimers();
    const saved = createInitialState(['Alice', 'Bob'], 6, null);

    // Alice's committed host survived a blip; Bob's side declared it dead
    // and instantly re-hosted as a CANDIDATE under Alice's exact triple.
    const committed = createPeer('host', 'ORIGINAL-HOST');
    committed.run(() => committed.provider.createRoom('Alice', 423, auth(1, 'leader-alice')));
    committed.run(() => committed.provider.startGame({ resume: { state: saved, board: fixtures.game(1) } }));

    const candidate = createPeer('host', 'CANDIDATE');
    candidate.run(() => candidate.provider.createRoom('Bob', 423, auth(1, 'leader-alice'), { candidate: true }));
    candidate.run(() => candidate.provider.startGame({ resume: { state: saved, board: fixtures.game(1) } }));

    // The candidate's authority scan finds the original host again.
    bus.emitTo('CANDIDATE', 'onPeerFound', { peerId: 'ORIGINAL-HOST', name: 'Alice', roomCode: 423 });

    // Committed beats candidate at the identical triple: the candidate
    // demotes via the usual superseded-host path...
    const superseded = lastOfType(candidate, 'superseded-host');
    expect(superseded?.epoch).toBe(1);
    expect(superseded?.leaderId).toBe('leader-alice');
    // ...while the committed host is untouched.
    expect(committed.controls.some(m => m.type === 'superseded-host')).toBe(false);
    expect(lastOfType(committed, 'room-error')).toBeUndefined();

    // A superseded candidate must never commit its lease afterwards.
    await vi.advanceTimersByTimeAsync(3200);
    expect(candidate.controls.some(m => m.type === 'authority-committed')).toBe(false);
  });

  it('commits the candidate lease after ~3s and demotes a later-returning stale host', async () => {
    vi.useFakeTimers();
    const saved = createInitialState(['Alice', 'Bob'], 6, null);

    const candidate = createPeer('host', 'CANDIDATE');
    candidate.run(() => candidate.provider.createRoom('Bob', 423, auth(1, 'leader-alice'), { candidate: true }));
    candidate.run(() => candidate.provider.startGame({ resume: { state: saved, board: fixtures.game(1) } }));

    // During the lease the candidate serves under the dead host's triple.
    const started = lastOfType(candidate, 'game-started');
    expect(started?.epoch).toBe(1);
    expect(started?.leaderId).toBe('leader-alice');
    expect(candidate.controls.some(m => m.type === 'authority-committed')).toBe(false);

    await vi.advanceTimersByTimeAsync(3200);

    // Lease expired: epoch bump plus a fresh leaderId, announced to the app.
    const committed = lastOfType(candidate, 'authority-committed');
    expect(committed?.epoch).toBe(2);
    expect(typeof committed?.leaderId).toBe('string');
    expect(committed?.leaderId).not.toBe('leader-alice');

    // Alice's host relaunches still claiming epoch 1 → the existing
    // old-host-return supersession flow demotes it.
    const staleHost = createPeer('host', 'OLD-HOST');
    staleHost.run(() => staleHost.provider.createRoom('Alice', 423, auth(1, 'leader-alice')));
    bus.emitTo('CANDIDATE', 'onPeerFound', { peerId: 'OLD-HOST', name: 'Alice', roomCode: 423 });

    const superseded = lastOfType(staleHost, 'superseded-host');
    expect(superseded?.epoch).toBe(2);
    expect(superseded?.oldEpoch).toBe(1);
    expect(candidate.controls.some(m => m.type === 'superseded-host')).toBe(false);
  });

  it('rejects an invalid resume state without starting a server', () => {
    const { host, guest } = setupLobby();
    const errors: string[] = [];
    host.provider.onError(msg => errors.push(msg));

    host.run(() => host.provider.startGame({ resume: { state: { garbage: true } } }));

    expect(errors).toEqual(['Saved game data is invalid']);
    expect(host.controls.some(m => m.type === 'game-started')).toBe(false);
    expect(guest.controls.some(m => m.type === 'game-started')).toBe(false);
  });
  // ── Behavior shared with Bluetooth through LocalSessionProvider ──────────

  it('lets the host kick a guest mid-game without stopping local play', () => {
    const { host, guest } = setupLobby();
    host.run(() => host.provider.startGame({ gameId: 1 }));

    host.run(() => host.provider.kickRemotePlayer());

    expect(lastOfType(guest, 'player-kicked')).toBeDefined();
    expect(lastOfType(host, 'guest-liveness')?.state).toBe('dead');
    host.run(() => sendAction(host.provider, 'server', { type: 'SKIP_CLUE', clueId: 1 }));
    expect(host.client?.state?.burnedClueIds).toContain(1);

    // The kicked player's automatic reconnect is refused.
    const rejoined = createPeer('guest', 'GUEST-2');
    rejoined.run(() => rejoined.provider.joinRoom(423, 'Bob'));
    expect(lastOfType(rejoined, 'player-kicked')).toBeDefined();
    expect(lastOfType(rejoined, 'game-started')).toBeUndefined();

    host.run(() => host.provider.stop());
  });

  it('detects a silent guest death with the guest heartbeat watchdog', async () => {
    vi.useFakeTimers();
    const { host } = setupLobby();
    const disconnected: string[] = [];
    host.provider.onPeerDisconnected(peerId => disconnected.push(peerId));

    bus.killSilently('GUEST-1');
    bus.activate('HOST');
    await vi.advanceTimersByTimeAsync(3200);

    expect(disconnected).toEqual(['GUEST-1']);
    // The host grayed the guest's marker before dropping it.
    expect(host.controls.filter(m => m.type === 'guest-liveness').map(m => m.state)).toEqual(['missed']);
    const names = (lastOfType(host, 'lobby-update')?.players as { name: string }[] | undefined)?.map(p => p.name);
    expect(names).toEqual(['Alice']);
  });

  it('keeps both sides connected while heartbeats flow', async () => {
    vi.useFakeTimers();
    const { host, guest } = setupLobby();
    const hostDisconnected: string[] = [];
    const guestDisconnected: string[] = [];
    host.provider.onPeerDisconnected(peerId => hostDisconnected.push(peerId));
    guest.provider.onPeerDisconnected(peerId => guestDisconnected.push(peerId));

    await vi.advanceTimersByTimeAsync(5000);

    expect(hostDisconnected).toEqual([]);
    expect(guestDisconnected).toEqual([]);
    expect(host.controls.some(m => m.type === 'guest-liveness' && m.state !== 'connected')).toBe(false);
    expect(guest.controls.some(m => m.type === 'host-liveness' && m.state !== 'connected')).toBe(false);

    host.run(() => host.provider.stop());
  });

  it('does not mark the gameplay guest disconnected when an authority probe disconnects', () => {
    const { host } = setupLobby();
    const disconnected: string[] = [];
    host.provider.onPeerDisconnected(peerId => disconnected.push(peerId));

    bus.emitTo('HOST', 'onPeerConnected', { peerId: 'OTHER-HOST' });
    bus.emitTo('HOST', 'onPeerDisconnected', { peerId: 'OTHER-HOST' });

    expect(disconnected).toEqual([]);
    const names = (lastOfType(host, 'lobby-update')?.players as { name: string }[] | undefined)?.map(p => p.name);
    expect(names).toEqual(['Alice', 'Bob']);
  });
  it('keeps the Nearby peer ids and room-code range', async () => {
    const random = vi.spyOn(Math, 'random');
    try {
      const low = createPeer('host', 'HOST-LOW');
      random.mockReturnValue(0);
      low.run(() => low.provider.createRoom('Alice'));
      expect(lastOfType(low, 'room-created')?.roomCode).toBe(300);
      low.run(() => low.provider.stop());

      const high = createPeer('host', 'HOST-HIGH');
      random.mockReturnValue(0.9999);
      high.run(() => high.provider.createRoom('Alice'));
      expect(lastOfType(high, 'room-created')?.roomCode).toBe(499);
      high.run(() => high.provider.stop());
    } finally {
      random.mockRestore();
    }

    const { host, guest } = setupLobby();
    expect(host.provider.mode).toBe('nearby');
    await expect(host.provider.ready).resolves.toBe('local-host');
    await expect(guest.provider.ready).resolves.toBe('nearby-guest');
    const hostSeat = (lastOfType(guest, 'lobby-update')?.players as { peerId: string; isHost: boolean }[] | undefined)
      ?.find(p => p.isHost);
    expect(hostSeat?.peerId).toBe('local-host');
  });
});
