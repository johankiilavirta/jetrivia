import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialState } from '../../engine/reducer.js';
import type { GameState } from '../../engine/types.js';
import {
  SessionController,
  type SessionControllerEvent,
  type SessionPersistenceStore,
} from '../sessionController';
import { buildGameKey } from '../matchKey';
import { DEMOTION_PROMOTE_GRACE_MS, RETURNING_GUEST_PROMOTE_MS } from '../timings';
import type { SessionMode } from '../sessionProvider';
import type { SavedSession, SavedSnapshot } from '../sessionStore';
import { FakeSessionProvider } from './fakeSessionProvider';

function createMemoryPersistence(initialSnapshot: SavedSnapshot | null = null) {
  let savedSession: SavedSession | null = null;
  let savedSnapshot: SavedSnapshot | null = initialSnapshot;
  const recordedMatches: Array<{ id: string; status?: string }> = [];

  const store: SessionPersistenceStore = {
    enabled: true,
    saveSession: vi.fn((s: SavedSession) => { savedSession = s; }),
    clearSession: vi.fn(() => { savedSession = null; }),
    saveInitialSnapshot: vi.fn((state, board, mode, matchInstanceId, matchStartedAt) => {
      savedSnapshot = { state, board, mode, matchInstanceId, matchStartedAt, savedAt: Date.now() };
    }),
    saveSnapshotState: vi.fn((state, matchInstanceId, matchStartedAt) => {
      if (savedSnapshot) {
        savedSnapshot = { ...savedSnapshot, state, matchInstanceId, matchStartedAt };
      }
    }),
    saveSnapshotBoard: vi.fn((board, mode) => {
      if (savedSnapshot) savedSnapshot = { ...savedSnapshot, board, mode };
    }),
    clearSnapshot: vi.fn(() => { savedSnapshot = null; }),
    loadSnapshot: vi.fn(async () => savedSnapshot),
    recordMatch: vi.fn(async (match) => {
      recordedMatches.push({ id: match.id, status: match.status });
      return [match];
    }),
    recordOngoingMatch: vi.fn(async (match) => {
      recordedMatches.push({ id: match.id, status: 'ongoing' });
      return [{ ...match, status: 'ongoing' }];
    }),
  };

  return {
    store,
    getSession: () => savedSession,
    getSnapshot: () => savedSnapshot,
    recordedMatches,
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('SessionController', () => {
  let providers: FakeSessionProvider[];
  let events: SessionControllerEvent[];

  beforeEach(() => {
    vi.useFakeTimers();
    providers = [];
    events = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function makeController(
    persistence = createMemoryPersistence(),
    timings?: { localFailoverPromoteMs?: number; demotionPromoteGraceMs?: number },
  ) {
    const controller = new SessionController({
      createProvider: (mode, role, relayUrl) => {
        const p = new FakeSessionProvider(mode, role, relayUrl, `peer-${providers.length + 1}`);
        providers.push(p);
        return p;
      },
      buildRelayWsUrl: (host, port) => `ws://${host}:${port}`,
      connectionTimeoutMessage: (mode) => `Timeout in ${mode}`,
      persistence: persistence.store,
      ...(timings ? { timings } : {}),
    });
    controller.subscribe((e) => events.push(e));
    return { controller, persistence };
  }

  it('creates a room, starts a game, persists session & snapshot, and clears on GAME_OVER', async () => {
    const { controller, persistence } = makeController();
    controller.connect('create', {
      mode: 'bluetooth',
      playerName: 'Alice',
      relayHost: 'localhost',
      relayPort: '8787',
    });

    await flushMicrotasks();
    const hostProvider = providers[0]!;
    expect(hostProvider.createdRooms).toHaveLength(1);
    expect(controller.getState().screen).toEqual({ type: 'lobby', roomCode: 0, isHost: true });

    hostProvider.emitControl({
      type: 'room-created',
      roomCode: 247,
      roomId: 'room-1',
      epoch: 1,
      leaderId: 'leader-a',
    });
    expect(controller.getState().screen).toEqual({ type: 'lobby', roomCode: 247, isHost: true });

    hostProvider.emitControl({
      type: 'game-started',
      serverPeerId: 'server',
      board: null,
      roomId: 'room-1',
      epoch: 1,
      leaderId: 'leader-a',
    });

    const initialState = createInitialState(['Alice', 'Bob']);
    hostProvider.emitStateUpdate(initialState, 'alice');

    expect(controller.getState().lobbyFadingOut).toBe(true);
    expect(controller.getState().pendingGameScreen).toEqual({
      type: 'game',
      serverPeerId: 'server',
      roomCode: 247,
      isResume: false,
    });
    expect(persistence.getSession()).toMatchObject({
      roomCode: 247,
      roomId: 'room-1',
      epoch: 1,
      leaderId: 'leader-a',
      isHost: true,
    });
    expect(persistence.store.saveInitialSnapshot).toHaveBeenCalledTimes(1);

    controller.completeLobbyFadeOut();
    expect(controller.getState().screen).toEqual({
      type: 'game',
      serverPeerId: 'server',
      roomCode: 247,
      isResume: false,
    });

    const gameOverState: GameState = { ...initialState, status: 'GAME_OVER' };
    hostProvider.emitStateUpdate(gameOverState, 'alice');
    await flushMicrotasks();

    expect(controller.getState().session).toBeNull();
    expect(persistence.store.clearSession).toHaveBeenCalled();
    expect(persistence.store.clearSnapshot).toHaveBeenCalled();
    expect(persistence.store.recordMatch).toHaveBeenCalledTimes(1);
    const recordedMatch = vi.mocked(persistence.store.recordMatch).mock.calls[0]![0];
    expect(recordedMatch.gameKey).toBe('demo|alice|bob');
    expect(recordedMatch.gameKey).toBe(
      buildGameKey(null, [{ name: 'Alice' }, { name: 'Bob' }], 'Alice'),
    );
  });

  it('uses canonical matchHistory gameKey format (local player first) for numbered games', async () => {
    const { controller, persistence } = makeController();
    controller.connect('create', {
      mode: 'bluetooth',
      playerName: 'Alice',
      relayHost: 'localhost',
      relayPort: '8787',
    });
    await flushMicrotasks();
    const p = providers[0]!;
    p.emitControl({ type: 'room-created', roomCode: 247, roomId: 'room-42', epoch: 1, leaderId: 'leader-a' });
    p.emitControl({
      type: 'game-started',
      serverPeerId: 'server',
      board: { gameNumber: 42, airDate: '2024-01-01', round1: [], round2: [] },
      roomId: 'room-42',
      epoch: 1,
      leaderId: 'leader-a',
    });
    p.emitStateUpdate(createInitialState(['Bob', 'Alice']), 'alice');
    await flushMicrotasks();

    const ongoing = vi.mocked(persistence.store.recordOngoingMatch).mock.calls[0]![0];
    expect(ongoing.gameKey).toBe('42|alice|bob');
    expect(ongoing.gameKey).toBe(
      buildGameKey(42, [{ name: 'Bob' }, { name: 'Alice' }], 'Alice'),
    );
  });

  it('reconnectReturningGuest waits RETURNING_GUEST_PROMOTE_MS (8s) before promoting a stale snapshot', async () => {
    const snapshot: SavedSnapshot = {
      state: createInitialState(['Alice', 'Bob']),
      board: null,
      mode: 'bluetooth',
      matchInstanceId: 'match-1',
      matchStartedAt: 1000,
      savedAt: 2000,
    };
    const { controller } = makeController(createMemoryPersistence(snapshot));
    const savedSession: SavedSession = {
      mode: 'bluetooth',
      roomCode: 247,
      playerName: 'Bob',
      relayHost: 'localhost',
      relayPort: '8787',
      roomId: 'room-1',
      epoch: 2,
      leaderId: 'leader-a',
      isHost: false,
      matchInstanceId: 'match-1',
      matchStartedAt: 1000,
      savedAt: 2000,
    };
    controller.reconnectReturningGuest(savedSession);
    await flushMicrotasks();

    vi.advanceTimersByTime(RETURNING_GUEST_PROMOTE_MS - 1000);
    await flushMicrotasks();
    expect(providers.every(p => p.role === 'guest')).toBe(true);

    vi.advanceTimersByTime(1000);
    await flushMicrotasks();
    expect(providers[providers.length - 1]!.role).toBe('host');
  });

  it.each([
    ['online', 623],
    ['bluetooth', 247],
    ['nearby', 345],
  ] as const)('times out a silent %s rejoin after 3s and retries 3s later', async (mode, roomCode) => {
    const { controller } = makeController();
    controller.reconnectReturningGuest({
      mode, roomCode, playerName: 'Bob', relayHost: 'localhost', relayPort: '8787',
      roomId: 'room-1', epoch: 1, leaderId: 'leader-a', isHost: false,
      matchInstanceId: 'match-1', matchStartedAt: 1000, savedAt: 2000,
    });
    await flushMicrotasks();
    const first = providers[0]!;
    expect(first.joinedRooms).toHaveLength(1);
    vi.advanceTimersByTime(2999);
    expect(first.stopped).toBe(false);
    vi.advanceTimersByTime(1);
    expect(first.stopped).toBe(true);
    vi.advanceTimersByTime(2999);
    expect(providers).toHaveLength(1);
    vi.advanceTimersByTime(1);
    await flushMicrotasks();
    expect(providers[1]?.joinedRooms[0]?.roomCode).toBe(roomCode);
    controller.dispose();
  });

  it('times out a join attempt when no room response arrives', async () => {
    const { controller } = makeController();
    controller.setScreen({ type: 'join' });
    controller.setJoinSearching(true);
    controller.connect({ join: 247 }, {
      mode: 'bluetooth',
      playerName: 'Bob',
      relayHost: 'localhost',
      relayPort: '8787',
    });

    await flushMicrotasks();
    expect(providers[0]!.joinedRooms).toHaveLength(1);

    vi.advanceTimersByTime(7000);
    expect(providers[0]!.stopped).toBe(true);
    expect(controller.getState().joinSearching).toBe(false);
    expect(controller.getState().joinError).toBe('Timeout in bluetooth');
    expect(events.some(e => e.type === 'connect-failed' && e.action === 'join')).toBe(true);
  });

  it('promotes a local guest immediately (0ms) as a candidate under the dead host authority', async () => {
    const { controller } = makeController();
    controller.connect({ join: 247 }, {
      mode: 'bluetooth',
      playerName: 'Bob',
      relayHost: 'localhost',
      relayPort: '8787',
    });
    await flushMicrotasks();

    const guestProvider = providers[0]!;
    guestProvider.emitControl({
      type: 'lobby-update',
      players: [{ peerId: 'p1', name: 'Alice', isHost: true }, { peerId: 'p2', name: 'Bob', isHost: false }],
      roomId: 'room-1',
      epoch: 2,
      leaderId: 'leader-a',
    });
    controller.setScreen({ type: 'lobby', roomCode: 247, isHost: false });

    guestProvider.emitControl({
      type: 'game-started',
      serverPeerId: 'server',
      board: null,
      roomId: 'room-1',
      epoch: 2,
      leaderId: 'leader-a',
    });
    const state = createInitialState(['Alice', 'Bob']);
    guestProvider.emitStateUpdate(state, 'bob');
    controller.completeLobbyFadeOut();

    // Host dies -> peer disconnects on local Bluetooth guest.
    guestProvider.emitPeerDisconnected();
    await flushMicrotasks();

    // Immediate 0ms candidate promotion: new host provider created with exact dead-host authority + candidate: true.
    expect(providers).toHaveLength(2);
    const candidateProvider = providers[1]!;
    expect(candidateProvider.role).toBe('host');
    expect(candidateProvider.createdRooms[0]).toEqual({
      playerName: 'Bob',
      roomCode: 247,
      authority: { roomId: 'room-1', epoch: 2, leaderId: 'leader-a' },
      options: { candidate: true },
    });
    expect(controller.getState().localRecovery).toBe('promoting');
    expect(controller.getState().screen.type).toBe('game');

    // Once room-created lands, controller auto-starts from in-memory snapshot.
    candidateProvider.emitControl({
      type: 'room-created',
      roomCode: 247,
      roomId: 'room-1',
      epoch: 2,
      leaderId: 'leader-a',
    });
    expect(candidateProvider.startedGames).toHaveLength(1);
    expect((candidateProvider.startedGames[0]!.resume as { state?: GameState } | undefined)?.state).toEqual(state);
  });

  it('upgrades persisted session on authority-committed and ignores lower/wrong epochs', async () => {
    const { controller, persistence } = makeController();
    controller.connect('create', {
      mode: 'bluetooth',
      playerName: 'Alice',
      relayHost: 'localhost',
      relayPort: '8787',
    });
    await flushMicrotasks();
    const p = providers[0]!;
    p.emitControl({ type: 'room-created', roomCode: 247, roomId: 'room-1', epoch: 2, leaderId: 'leader-a' });
    p.emitControl({ type: 'game-started', serverPeerId: 'server', board: null, roomId: 'room-1', epoch: 2, leaderId: 'leader-a' });
    p.emitStateUpdate(createInitialState(['Alice', 'Bob']), 'alice');

    // Wrong roomId -> ignored
    p.emitControl({ type: 'authority-committed', roomId: 'room-other', epoch: 5, leaderId: 'leader-x' });
    expect(controller.getState().session?.epoch).toBe(2);

    // Same epoch -> ignored
    p.emitControl({ type: 'authority-committed', roomId: 'room-1', epoch: 2, leaderId: 'leader-b' });
    expect(controller.getState().session?.leaderId).toBe('leader-a');

    // Higher epoch on same roomId -> upgrades session & persists
    p.emitControl({ type: 'authority-committed', roomId: 'room-1', epoch: 3, leaderId: 'leader-b' });
    expect(controller.getState().session).toMatchObject({
      roomId: 'room-1',
      epoch: 3,
      leaderId: 'leader-b',
    });
    expect(persistence.getSession()?.epoch).toBe(3);
  });

  it('holds demoted host during DEMOTION_PROMOTE_GRACE_MS instead of ping-ponging hostship', async () => {
    const { controller } = makeController();
    controller.connect('create', {
      mode: 'bluetooth',
      playerName: 'Alice',
      relayHost: 'localhost',
      relayPort: '8787',
    });
    await flushMicrotasks();
    const hostProvider = providers[0]!;
    hostProvider.emitControl({ type: 'room-created', roomCode: 247, roomId: 'room-1', epoch: 1, leaderId: 'leader-a' });
    hostProvider.emitControl({ type: 'game-started', serverPeerId: 'server', board: null, roomId: 'room-1', epoch: 1, leaderId: 'leader-a' });
    hostProvider.emitStateUpdate(createInitialState(['Alice', 'Bob']), 'alice');
    controller.completeLobbyFadeOut();

    // Superseded by newer epoch 2 host -> must demote into guest rejoin, NOT insta-promote.
    hostProvider.emitControl({
      type: 'superseded-host',
      roomCode: 247,
      roomId: 'room-1',
      epoch: 2,
      leaderId: 'leader-b',
    });
    await flushMicrotasks();

    expect(providers).toHaveLength(2);
    expect(providers[1]!.role).toBe('guest');
    expect(controller.getState().localRecovery).toBe('reconnecting');
    expect(controller.getState().screen.type).toBe('game');

    // Before 6000ms grace elapses, still trying as guest (no host promotion yet).
    vi.advanceTimersByTime(5000);
    await flushMicrotasks();
    expect(providers.every((p, idx) => idx === 0 || p.role === 'guest')).toBe(true);

    // Once 6000ms elapses with newer host still unreachable, promotes to host.
    vi.advanceTimersByTime(1000);
    await flushMicrotasks();
    const latest = providers[providers.length - 1]!;
    expect(latest.role).toBe('host');
    expect(latest.createdRooms[0]?.options).toEqual({ candidate: true });
  });

  it('rejects stale-authority game-started on reconnect and sends CLIENT_SCREEN_READY once synced', async () => {
    const { controller } = makeController();
    const savedSession: SavedSession = {
      mode: 'bluetooth',
      roomCode: 247,
      playerName: 'Bob',
      relayHost: 'localhost',
      relayPort: '8787',
      roomId: 'room-1',
      epoch: 3,
      leaderId: 'leader-b',
      isHost: false,
      matchInstanceId: 'match-1',
      matchStartedAt: 1000,
      savedAt: 2000,
    };
    controller.setScreen({ type: 'game', serverPeerId: 'server', roomCode: 247 });
    controller.reconnect(savedSession, { keepGameMounted: true, promoteDelayMs: 8000 });
    await flushMicrotasks();

    // First attempt hears a STALE epoch 2 host -> must reject and retry.
    const firstAttempt = providers[0]!;
    firstAttempt.emitControl({
      type: 'game-started',
      serverPeerId: 'server',
      board: null,
      roomId: 'room-1',
      epoch: 2,
      leaderId: 'leader-a',
    });
    expect(firstAttempt.stopped).toBe(true);
    expect(controller.getState().localRecovery).toBe('reconnecting');

    // Retry fires after RECONNECT_RETRY_MS (3000ms).
    vi.advanceTimersByTime(3000);
    await flushMicrotasks();
    const secondAttempt = providers[1]!;

    // Epoch 3 host responds -> accepted, and first STATE_UPDATE completes recovery + sends CLIENT_SCREEN_READY.
    secondAttempt.emitControl({
      type: 'game-started',
      serverPeerId: 'server',
      board: null,
      roomId: 'room-1',
      epoch: 3,
      leaderId: 'leader-b',
    });
    secondAttempt.emitStateUpdate(createInitialState(['Alice', 'Bob']), 'bob');

    expect(controller.getState().localRecovery).toBe('none');
    expect(controller.getState().peerConnectionStatus).toBe('connected');
    expect(secondAttempt.sentMessages).toContainEqual({
      peerId: 'server',
      message: JSON.stringify({ type: 'CLIENT_SCREEN_READY' }),
    });

    // Advancing past the 8s returning-guest window does NOT promote since recovery already succeeded.
    const countAfterSync = providers.length;
    vi.advanceTimersByTime(10000);
    expect(providers).toHaveLength(countAfterSync);
  });

  it('gives up immediately on online room-error during reconnect, but retries on local room-error', async () => {
    const { controller: onlineCtl, persistence: onlinePersistence } = makeController();
    const onlineSession: SavedSession = {
      mode: 'online',
      roomCode: 623,
      playerName: 'Bob',
      relayHost: 'localhost',
      relayPort: '8787',
      roomId: 'room-online',
      epoch: 1,
      leaderId: 'leader-o',
      isHost: false,
      matchInstanceId: 'match-o',
      matchStartedAt: 1000,
      savedAt: 2000,
    };
    onlineCtl.reconnect(onlineSession);
    await flushMicrotasks();

    providers[0]!.emitControl({ type: 'room-error', message: 'Room not found' });
    expect(onlineCtl.getState().screen).toEqual({ type: 'menu' });
    expect(onlinePersistence.store.clearSession).toHaveBeenCalled();

    // Local Bluetooth room-error retries instead of giving up.
    providers = [];
    const { controller: localCtl } = makeController();
    localCtl.reconnect({ ...onlineSession, mode: 'bluetooth', roomCode: 247 }, { promoteDelayMs: 8000 });
    await flushMicrotasks();

    providers[0]!.emitControl({ type: 'room-error', message: 'Temporary BLE miss' });
    expect(localCtl.getState().screen).toEqual({ type: 'reconnecting', roomCode: 247 });
    vi.advanceTimersByTime(3000);
    await flushMicrotasks();
    expect(providers).toHaveLength(2);
  });

  describe('changeLobbyTransport', () => {
    const base = { playerName: 'Alice', relayHost: 'localhost', relayPort: '8787' };

    async function hostLobby(controller: SessionController, mode: SessionMode, resume?: SavedSnapshot) {
      controller.connect('create', { ...base, mode, ...(resume ? { resume } : {}) });
      await flushMicrotasks();
      const host = providers[providers.length - 1]!;
      host.emitControl({ type: 'room-created', roomCode: 142, roomId: 'room-1', epoch: 1, leaderId: 'leader-a' });
      host.emitControl({ type: 'lobby-update', players: [{ peerId: 'host', name: 'Alice', isHost: true }] });
      return host;
    }

    it('re-creates a lone host lobby on the new transport with a new code', async () => {
      const { controller } = makeController();
      const bluetooth = await hostLobby(controller, 'bluetooth');
      expect(controller.canChangeLobbyTransport()).toBe(true);

      controller.changeLobbyTransport({ ...base, mode: 'nearby' });
      await flushMicrotasks();

      expect(bluetooth.stopped).toBe(true);
      const nearby = providers[providers.length - 1]!;
      expect(nearby).not.toBe(bluetooth);
      expect(nearby.mode).toBe('nearby');
      expect(nearby.role).toBe('host');
      expect(nearby.createdRooms).toHaveLength(1);
      expect(controller.getState().screen).toEqual({ type: 'lobby', roomCode: 0, isHost: true });

      nearby.emitControl({ type: 'room-created', roomCode: 342, roomId: 'room-2', epoch: 1, leaderId: 'leader-b' });
      expect(controller.getState().screen).toEqual({ type: 'lobby', roomCode: 342, isHost: true });
      expect(controller.getState().transport?.mode).toBe('nearby');
    });

    it('refuses once a guest has joined, and ignores the current transport', async () => {
      const { controller } = makeController();
      const bluetooth = await hostLobby(controller, 'bluetooth');
      const providerCount = providers.length;

      controller.changeLobbyTransport({ ...base, mode: 'bluetooth' });
      expect(providers).toHaveLength(providerCount);

      bluetooth.emitControl({
        type: 'lobby-update',
        players: [
          { peerId: 'host', name: 'Alice', isHost: true },
          { peerId: 'guest', name: 'Bob', isHost: false },
        ],
      });
      expect(controller.canChangeLobbyTransport()).toBe(false);
      controller.changeLobbyTransport({ ...base, mode: 'nearby' });

      expect(providers).toHaveLength(providerCount);
      expect(bluetooth.stopped).toBe(false);
      expect(controller.getState().screen).toEqual({ type: 'lobby', roomCode: 142, isHost: true });
    });

    it('never lets a guest change the room transport', async () => {
      const { controller } = makeController();
      controller.connect({ join: 142 }, { ...base, mode: 'bluetooth' });
      await flushMicrotasks();
      const guest = providers[providers.length - 1]!;
      // Even a lobby list with no other guest must not unlock it for a guest.
      guest.emitControl({ type: 'lobby-update', players: [{ peerId: 'host', name: 'Bob', isHost: true }] });
      controller.enterJoinedLobby(142);
      const providerCount = providers.length;

      expect(controller.getState().screen).toEqual({ type: 'lobby', roomCode: 142, isHost: false });
      expect(controller.canChangeLobbyTransport()).toBe(false);
      controller.changeLobbyTransport({ ...base, mode: 'nearby' });

      expect(providers).toHaveLength(providerCount);
      expect(guest.stopped).toBe(false);
    });

    it('carries a pending resume over to the new transport', async () => {
      const { controller } = makeController();
      const resume: SavedSnapshot = {
        state: createInitialState(['Alice', 'Bob']),
        board: null,
        mode: 'bluetooth',
        matchInstanceId: 'match-1',
        matchStartedAt: 1000,
        savedAt: 2000,
      };
      await hostLobby(controller, 'bluetooth', resume);

      controller.changeLobbyTransport({ ...base, mode: 'nearby' });
      await flushMicrotasks();
      const nearby = providers[providers.length - 1]!;
      nearby.emitControl({ type: 'room-created', roomCode: 342 });
      controller.startGame({ textToSpeechEnabled: false, buzzPenaltyEnabled: false });

      expect(nearby.startedGames).toHaveLength(1);
      expect(nearby.startedGames[0]?.resume).toEqual({ state: resume.state, board: null });
    });
  });

  it('requests leave on LOBBY_KICK and player-kicked', async () => {
    const { controller } = makeController();
    controller.connect({ join: 247 }, {
      mode: 'bluetooth',
      playerName: 'Bob',
      relayHost: 'localhost',
      relayPort: '8787',
    });
    await flushMicrotasks();
    controller.setScreen({ type: 'lobby', roomCode: 247, isHost: false });

    providers[0]!.emitMessage('host', { type: 'LOBBY_KICK' });
    expect(events.some(e => e.type === 'leave-requested')).toBe(true);

    events = [];
    providers[0]!.emitControl({ type: 'player-kicked' });
    expect(events.some(e => e.type === 'leave-requested')).toBe(true);
  });

  it('caches getState() snapshot reference until state actually changes (useSyncExternalStore contract)', () => {
    const { controller } = makeController();
    const initial = controller.getState();
    expect(controller.getState()).toBe(initial);

    let notifications = 0;
    const unsub = controller.subscribeState(() => { notifications += 1; });

    controller.setJoinSearching(true);
    const afterUpdate = controller.getState();
    expect(afterUpdate).not.toBe(initial);
    expect(afterUpdate.joinSearching).toBe(true);
    expect(controller.getState()).toBe(afterUpdate);
    expect(notifications).toBe(1);

    unsub();
  });

  it('dispose() clears connect timeout, stops active transport, and ignores pending async promoteToHost loadSnapshot', async () => {
    let resolveSnapshot!: (snapshot: SavedSnapshot | null) => void;
    const { controller, persistence } = makeController();
    persistence.store.loadSnapshot = vi.fn(() => new Promise<SavedSnapshot | null>((resolve) => {
      resolveSnapshot = resolve;
    }));

    // Start a connect with a pending timeout, then dispose before it fires.
    controller.connect('create', {
      mode: 'bluetooth',
      playerName: 'Alice',
      relayHost: 'localhost',
      relayPort: '8787',
      timeoutMs: 5000,
    });
    const firstProvider = providers[0]!;

    // Trigger promoteToHost while loadSnapshot is still pending, then dispose.
    controller.promoteToHost({
      mode: 'bluetooth',
      roomCode: 247,
      playerName: 'Bob',
      relayHost: 'localhost',
      relayPort: '8787',
      roomId: 'room-1',
      epoch: 1,
      leaderId: 'leader-a',
      isHost: false,
      matchInstanceId: 'match-1',
      matchStartedAt: 1000,
      savedAt: 2000,
    });

    controller.dispose();
    expect(firstProvider.stopped).toBe(true);

    // Advance past connect timeout — must not emit connect-failed or mutate state.
    events = [];
    vi.advanceTimersByTime(10000);
    expect(events).toHaveLength(0);

    // Resolve the pending loadSnapshot after dispose — must not spawn a new provider.
    const providerCountBefore = providers.length;
    resolveSnapshot({
      state: createInitialState(['Alice', 'Bob']),
      board: null,
      mode: 'bluetooth',
      matchInstanceId: 'match-1',
      matchStartedAt: 1000,
      savedAt: 2000,
    });
    await flushMicrotasks();
    expect(providers).toHaveLength(providerCountBefore);
  });

  it('automatically ignores stale create/join attempts when a newer connect or cancelJoinAttempt runs', async () => {
    const { controller } = makeController();
    controller.connect('create', {
      mode: 'online',
      playerName: 'Alice',
      relayHost: 'localhost',
      relayPort: '8787',
      timeoutMs: 4000,
    });
    const staleCreate = providers[0]!;

    // Start a second create before the first finishes.
    controller.connect('create', {
      mode: 'online',
      playerName: 'Alice',
      relayHost: 'localhost',
      relayPort: '8787',
      timeoutMs: 4000,
    });
    const liveCreate = providers[1]!;
    await flushMicrotasks();

    // Events from the superseded first attempt must be ignored.
    staleCreate.emitControl({ type: 'room-created', roomCode: 111 });
    staleCreate.emitError('stale failure');
    expect(controller.getState().lobbyError).toBeNull();
    expect(controller.getState().screen).toEqual({ type: 'lobby', roomCode: 0, isHost: true });

    // Live attempt still works normally.
    liveCreate.emitControl({ type: 'room-created', roomCode: 222 });
    expect(controller.getState().screen).toEqual({ type: 'lobby', roomCode: 222, isHost: true });
  });

  it('guards completeLobbyFadeOut when player already left lobby and emits join-lobby-ready once per join', async () => {
    const { controller } = makeController();
    controller.openJoinScreen();
    controller.setJoinSearching(true);
    controller.connect({ join: 247 }, {
      mode: 'bluetooth',
      playerName: 'Bob',
      relayHost: 'localhost',
      relayPort: '8787',
    });
    await flushMicrotasks();
    const p = providers[0]!;

    events = [];
    p.emitControl({ type: 'lobby-update', players: [{ peerId: 'h', name: 'Alice', isHost: true }] });
    p.emitControl({
      type: 'lobby-update',
      players: [
        { peerId: 'h', name: 'Alice', isHost: true },
        { peerId: 'g', name: 'Bob', isHost: false },
      ],
    });
    expect(events.filter(e => e.type === 'join-lobby-ready')).toHaveLength(1);
    expect(controller.getState().lobbyPlayers).toHaveLength(2);

    // Move to lobby, trigger game-started fade, then leave mid-fade.
    controller.setScreen({ type: 'lobby', roomCode: 247, isHost: false });
    p.emitControl({ type: 'game-started', serverPeerId: 'server', board: null });
    p.emitStateUpdate(createInitialState(['Alice', 'Bob']), 'bob');
    expect(controller.getState().lobbyFadingOut).toBe(true);

    controller.leave();
    controller.completeLobbyFadeOut();
    expect(controller.getState().screen).toEqual({ type: 'menu' });
  });

  it('keeps snapshot.transport non-null through 0ms Bluetooth failover and the 2.5s demotion rejoin window', async () => {
    const { controller } = makeController();

    // Join a local Bluetooth game as guest and mount the game screen.
    controller.connect({ join: 247 }, {
      mode: 'bluetooth',
      playerName: 'Bob',
      relayHost: 'localhost',
      relayPort: '8787',
    });
    await flushMicrotasks();
    const guestProvider = providers[0]!;
    guestProvider.emitControl({
      type: 'game-started',
      serverPeerId: 'server',
      board: null,
      roomId: 'room-ble',
      epoch: 1,
      leaderId: 'host-a',
    });
    guestProvider.emitStateUpdate(createInitialState(['Alice', 'Bob']), 'bob');
    expect(controller.getState().screen.type).toBe('game');
    expect(controller.getState().transport).toBe(guestProvider);

    // Track every state-changed snapshot emitted while screen stays on 'game'.
    const gameSnapshotsWithoutTransport: number[] = [];
    const unsubscribe = controller.subscribe((event) => {
      if (event.type === 'state-changed' && event.state.screen.type === 'game' && event.state.transport == null) {
        gameSnapshotsWithoutTransport.push(Date.now());
      }
    });

    // 1) Host dies -> instant 0ms Bluetooth candidate failover.
    guestProvider.emitPeerDisconnected();
    const takeoverProvider = providers[1]!;
    expect(takeoverProvider.role).toBe('host');
    expect(controller.getState().screen.type).toBe('game');
    expect(controller.getState().localRecovery).toBe('promoting');
    expect(controller.getState().transport).toBe(takeoverProvider);

    // 2) Two hosts collide -> superseded-host demotes back to guest rejoin.
    await flushMicrotasks();
    takeoverProvider.emitControl({
      type: 'superseded-host',
      roomCode: 247,
      roomId: 'room-ble',
      epoch: 2,
      leaderId: 'host-b',
    });
    const demotionRejoinProvider = providers[2]!;
    expect(demotionRejoinProvider.role).toBe('guest');
    expect(controller.getState().screen.type).toBe('game');
    expect(controller.getState().localRecovery).toBe('reconnecting');
    expect(controller.getState().transport).toBe(demotionRejoinProvider);

    // 3) 2.5s into the demotion rejoin window (before the 6s grace expires).
    vi.advanceTimersByTime(2500);
    await flushMicrotasks();
    expect(controller.getState().screen.type).toBe('game');
    expect(controller.getState().localRecovery).toBe('reconnecting');
    expect(controller.getState().transport).not.toBeNull();

    // 4) If the demotion grace expires (6s total), re-promotion keeps transport non-null too.
    vi.advanceTimersByTime(DEMOTION_PROMOTE_GRACE_MS - 2500);
    expect(controller.getState().screen.type).toBe('game');
    expect(controller.getState().localRecovery).toBe('promoting');
    expect(controller.getState().transport).not.toBeNull();

    expect(gameSnapshotsWithoutTransport).toEqual([]);
    unsubscribe();
  });
  it('applies liveness and screen-ready signals, ignoring ones from another authority', async () => {
    const { controller } = makeController();
    controller.connect('create', { mode: 'bluetooth', playerName: 'Alice', relayHost: 'localhost', relayPort: '8787' });
    await flushMicrotasks();
    const p = providers[0]!;

    // Before any session exists, every signal applies.
    p.emitControl({ type: 'guest-liveness', state: 'missed' });
    expect(controller.getState().peerConnectionStatus).toBe('remote-disconnected');
    p.emitControl({ type: 'client-screen-ready' });
    expect(controller.getState().peerConnectionStatus).toBe('connected');
    p.emitControl({ type: 'self-liveness', state: 'missed' });
    expect(controller.getState().peerConnectionStatus).toBe('local-disconnected');

    p.emitControl({ type: 'room-created', roomCode: 247, roomId: 'room-1', epoch: 1, leaderId: 'leader-a' });
    p.emitControl({ type: 'game-started', serverPeerId: 'server', board: null, roomId: 'room-1', epoch: 1, leaderId: 'leader-a' });
    p.emitControl({ type: 'self-liveness', state: 'connected', roomId: 'room-1', epoch: 1, leaderId: 'leader-a' });
    expect(controller.getState().peerConnectionStatus).toBe('connected');

    // A signal from a different room no longer applies once the session exists.
    p.emitControl({ type: 'guest-liveness', state: 'missed', roomId: 'room-other', epoch: 1, leaderId: 'leader-x' });
    expect(controller.getState().peerConnectionStatus).toBe('connected');
    p.emitControl({ type: 'guest-liveness', state: 'missed', roomId: 'room-1', epoch: 1, leaderId: 'leader-a' });
    expect(controller.getState().peerConnectionStatus).toBe('remote-disconnected');
  });

  it('applies host liveness on a rejoin transport against the rejoining session', async () => {
    const { controller } = makeController();
    const savedSession: SavedSession = {
      mode: 'online',
      roomCode: 247,
      playerName: 'Bob',
      relayHost: 'localhost',
      relayPort: '8787',
      roomId: 'room-1',
      epoch: 2,
      leaderId: 'leader-a',
      isHost: false,
      matchInstanceId: 'match-1',
      matchStartedAt: 1000,
      savedAt: 2000,
    };
    controller.reconnect(savedSession);
    await flushMicrotasks();
    const p = providers[0]!;

    p.emitControl({ type: 'host-liveness', state: 'missed', roomId: 'room-other', epoch: 2, leaderId: 'leader-x' });
    expect(controller.getState().peerConnectionStatus).toBe('connected');
    p.emitControl({ type: 'host-liveness', state: 'missed', roomId: 'room-1', epoch: 2, leaderId: 'leader-a' });
    expect(controller.getState().peerConnectionStatus).toBe('remote-disconnected');
  });

  describe('connection edge cases', () => {
    const localGuest: SavedSession = {
      mode: 'bluetooth',
      roomCode: 247,
      playerName: 'Bob',
      relayHost: 'localhost',
      relayPort: '8787',
      roomId: 'room-1',
      epoch: 3,
      leaderId: 'leader-b',
      isHost: false,
      matchInstanceId: 'match-1',
      matchStartedAt: 1000,
      savedAt: 2000,
    };
    const lobbyPlayers = [
      { peerId: 'p1', name: 'Alice', isHost: true },
      { peerId: 'p2', name: 'Bob', isHost: false },
    ];

    it('rejoins a lobby as a guest and stops retrying', async () => {
      const { controller } = makeController();
      controller.reconnect(localGuest, { promoteDelayMs: 60000 });
      await flushMicrotasks();

      providers[0]!.emitControl({ type: 'lobby-update', players: lobbyPlayers, roomId: 'room-1', epoch: 3, leaderId: 'leader-b' });
      expect(controller.getState().screen).toEqual({ type: 'lobby', roomCode: 247, isHost: false });

      vi.advanceTimersByTime(60000);
      await flushMicrotasks();
      expect(providers).toHaveLength(1);
      expect(providers[0]!.stopped).toBe(false);
    });

    it('times out a local rejoin attempt after the local timeout, then retries', async () => {
      const { controller } = makeController();
      controller.reconnect(localGuest, { promoteDelayMs: 60000 });
      await flushMicrotasks();

      vi.advanceTimersByTime(3000);
      expect(providers[0]!.stopped).toBe(true);
      vi.advanceTimersByTime(3000);
      await flushMicrotasks();
      expect(providers).toHaveLength(2);
    });

    it('retries once when a failing rejoin transport reports several failures', async () => {
      const { controller } = makeController();
      controller.reconnect(localGuest, { promoteDelayMs: 60000 });
      await flushMicrotasks();

      providers[0]!.emitError('Connection lost');
      providers[0]!.emitPeerDisconnected();
      vi.advanceTimersByTime(3000);
      await flushMicrotasks();
      expect(providers).toHaveLength(2);
    });

    it('returns a promoted host to the menu when re-hosting fails before its game is back', async () => {
      const snapshot: SavedSnapshot = {
        state: createInitialState(['Alice', 'Bob']),
        board: null,
        mode: 'bluetooth',
        matchInstanceId: 'match-1',
        matchStartedAt: 1000,
        savedAt: 2000,
      };
      const { controller } = makeController(createMemoryPersistence(snapshot));
      controller.setScreen({ type: 'game', serverPeerId: 'server', roomCode: 247 });
      controller.reconnect(localGuest, { keepGameMounted: true });
      expect(controller.getState().localRecovery).toBe('promoting');
      await flushMicrotasks();
      await flushMicrotasks();

      const host = providers[providers.length - 1]!;
      expect(host.role).toBe('host');
      host.emitControl({ type: 'room-error', message: 'Could not advertise' });
      expect(controller.getState().screen).toEqual({ type: 'menu' });
      expect(controller.getState().lobbyError).toBe('Could not advertise');
      expect(host.stopped).toBe(true);
    });

    it('sends a lobby guest away when the room reports an error', async () => {
      const { controller } = makeController();
      controller.connect({ join: 247 }, { mode: 'bluetooth', playerName: 'Bob', relayHost: 'localhost', relayPort: '8787' });
      await flushMicrotasks();
      providers[0]!.emitControl({ type: 'lobby-update', players: lobbyPlayers });
      controller.enterJoinedLobby(247);

      providers[0]!.emitControl({ type: 'room-error', message: 'Host closed the room' });
      expect(events).toContainEqual({ type: 'leave-requested' });
      expect(controller.getState().joinError).toBeNull();
    });

    it('starts rejoining when the transport errors mid-game', async () => {
      const { controller } = makeController();
      controller.connect({ join: 623 }, { mode: 'online', playerName: 'Bob', relayHost: 'localhost', relayPort: '8787' });
      await flushMicrotasks();
      const guest = providers[0]!;
      guest.emitControl({ type: 'lobby-update', players: lobbyPlayers, roomId: 'room-o', epoch: 1, leaderId: 'leader-o' });
      guest.emitControl({ type: 'game-started', serverPeerId: 'server', board: null, roomId: 'room-o', epoch: 1, leaderId: 'leader-o' });
      guest.emitStateUpdate(createInitialState(['Alice', 'Bob']), 'bob');
      expect(controller.getState().screen.type).toBe('game');

      guest.emitError('Connection to relay lost');
      expect(controller.getState().screen).toEqual({ type: 'reconnecting', roomCode: 623 });
      expect(providers).toHaveLength(2);
      expect(events.some(e => e.type === 'connect-failed')).toBe(false);
    });
  });
});
