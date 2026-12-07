import { describe, expect, it, vi } from 'vitest';
import { createInitialState } from '../reducer.js';
import type { GameState } from '../types.js';
import { MatchRecorder, type SessionPersistenceStore } from '../../session/matchRecorder';
import type { SavedSession } from '../../session/sessionStore';

function makePersistence(enabled = true): SessionPersistenceStore {
  return {
    enabled,
    saveSession: vi.fn(),
    clearSession: vi.fn(),
    saveInitialSnapshot: vi.fn(),
    saveSnapshotState: vi.fn(),
    saveSnapshotBoard: vi.fn(),
    clearSnapshot: vi.fn(),
    loadSnapshot: vi.fn(async () => null),
    recordMatch: vi.fn(async (match) => [match]),
    recordOngoingMatch: vi.fn(async (match) => [{ ...match, status: 'ongoing' as const }]),
  };
}

const sampleSession: SavedSession = {
  mode: 'bluetooth',
  roomCode: 247,
  playerName: 'Alice',
  relayHost: 'localhost',
  relayPort: '8787',
  roomId: 'room-1',
  epoch: 1,
  leaderId: 'leader-a',
  isHost: true,
  matchInstanceId: 'match-42',
  matchStartedAt: 1000,
  savedAt: 1000,
};

describe('MatchRecorder', () => {
  it('is a no-op when persistence is disabled', () => {
    const store = makePersistence(false);
    const recorder = new MatchRecorder(store, () => 5000);
    const state = createInitialState(['Alice', 'Bob']);

    const outcome = recorder.recordStateUpdate({
      state,
      playerId: 'alice',
      session: sampleSession,
      boardData: null,
    });

    expect(outcome).toEqual({ clearedSession: false, resumeAvailable: null, matchesPromise: null });
    expect(store.saveInitialSnapshot).not.toHaveBeenCalled();
    expect(store.recordOngoingMatch).not.toHaveBeenCalled();
  });

  it('writes initial snapshot once, incremental snapshots afterwards, and clears on GAME_OVER', async () => {
    let now = 2000;
    const store = makePersistence(true);
    const recorder = new MatchRecorder(store, () => now);
    recorder.setGameNumber(42);

    const state = createInitialState(['Alice', 'Bob']);
    const first = recorder.recordStateUpdate({
      state,
      playerId: 'alice',
      session: sampleSession,
      boardData: null,
    });
    expect(first.clearedSession).toBe(false);
    expect(first.resumeAvailable).toBe(true);
    expect(recorder.isPersistenceStarted()).toBe(true);
    expect(store.saveSession).toHaveBeenCalledTimes(1);
    expect(store.saveInitialSnapshot).toHaveBeenCalledTimes(1);
    expect(store.saveSnapshotState).not.toHaveBeenCalled();

    const second = recorder.recordStateUpdate({
      state,
      playerId: 'alice',
      session: sampleSession,
      boardData: null,
    });
    expect(second.resumeAvailable).toBe(true);
    expect(store.saveInitialSnapshot).toHaveBeenCalledTimes(1);
    expect(store.saveSnapshotState).toHaveBeenCalledTimes(1);

    now = 9000;
    const gameOverState: GameState = {
      ...state,
      status: 'GAME_OVER',
      players: {
        alice: { ...state.players.alice!, score: 2400 },
        bob: { ...state.players.bob!, score: 1200 },
      },
    };
    const finalOutcome = recorder.recordStateUpdate({
      state: gameOverState,
      playerId: 'alice',
      session: sampleSession,
      boardData: null,
    });

    expect(finalOutcome.clearedSession).toBe(true);
    expect(finalOutcome.resumeAvailable).toBe(false);
    expect(recorder.isPersistenceStarted()).toBe(false);
    expect(store.clearSession).toHaveBeenCalledTimes(1);
    expect(store.clearSnapshot).toHaveBeenCalledTimes(1);

    const matches = await finalOutcome.matchesPromise;
    expect(matches?.[0]?.id).toBe('match-42|completed');
    expect(matches?.[0]?.gameKey).toBe('42|alice|bob');
    expect(matches?.[0]?.winnerNames).toEqual(['Alice']);
    expect(matches?.[0]?.finishedAt).toBe(9000);
  });
});
