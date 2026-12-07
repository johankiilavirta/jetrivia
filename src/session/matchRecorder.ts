/**
 * Tracks per-match persistence metadata (stable matchInstanceId, start time,
 * game number, initial-snapshot latch) and writes ongoing/completed match
 * records plus on-device resume snapshots on every STATE_UPDATE.
 */

import type { GameState } from '../engine/types';
import type { GameData } from '../data/gameLoader';
import type { MatchPlayerResult, MatchResult } from './matchHistory';
import { buildGameKey, computeWinnerNames } from './matchKey';
import { createRoomId } from './sessionAuthority';
import type { SessionMode } from './sessionProvider';
import type { SavedSession, SavedSnapshot } from './sessionStore';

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

export interface RecordStateUpdateInput {
  state: GameState;
  playerId: string | null;
  session: SavedSession | null;
  boardData: GameData | null;
}

export interface RecordStateUpdateOutcome {
  /** True when GAME_OVER cleared the active session and snapshot. */
  clearedSession: boolean;
  /** New resumeAvailable value when persistence is enabled (null when disabled). */
  resumeAvailable: boolean | null;
  /** Promise resolving to the updated match history list, if a record was written. */
  matchesPromise: Promise<MatchResult[]> | null;
}

export class MatchRecorder {
  private readonly persistence: SessionPersistenceStore;
  private readonly now: () => number;

  private matchId: string | null = null;
  private matchStartedAt: number;
  private gameNumber: number | null = null;
  private persistenceStarted = false;

  constructor(persistence: SessionPersistenceStore, now: () => number = () => Date.now()) {
    this.persistence = persistence;
    this.now = now;
    this.matchStartedAt = this.now();
  }

  getMatchId(): string | null {
    return this.matchId;
  }

  setMatchId(matchId: string | null): void {
    this.matchId = matchId;
  }

  getMatchStartedAt(): number {
    return this.matchStartedAt;
  }

  setGameNumber(gameNumber: number | null): void {
    this.gameNumber = gameNumber;
  }

  isPersistenceStarted(): boolean {
    return this.persistenceStarted;
  }

  reset(options?: { matchId?: string | null; matchStartedAt?: number }): void {
    this.matchId = options?.matchId ?? null;
    this.matchStartedAt = options?.matchStartedAt ?? this.now();
    this.persistenceStarted = false;
  }

  recordStateUpdate(input: RecordStateUpdateInput): RecordStateUpdateOutcome {
    if (!this.persistence.enabled) {
      return { clearedSession: false, resumeAvailable: null, matchesPromise: null };
    }

    const { state, playerId, session, boardData } = input;
    const localPlayerName =
      (playerId ? state.players[playerId]?.name : undefined) ??
      session?.playerName;

    if (state.status === 'GAME_OVER') {
      this.persistenceStarted = false;
      void this.persistence.clearSession();
      void this.persistence.clearSnapshot();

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
        session?.matchInstanceId ??
        createRoomId();
      this.matchId = matchInstanceId;

      const matchesPromise = this.persistence.recordMatch({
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
      });

      return { clearedSession: true, resumeAvailable: false, matchesPromise };
    }

    const matchInstanceId =
      this.matchId ??
      session?.matchInstanceId ??
      createRoomId();
    if (!this.matchId) {
      this.matchId = matchInstanceId;
      this.matchStartedAt = session?.matchStartedAt ?? this.now();
    }

    if (!this.persistenceStarted) {
      this.persistenceStarted = true;
      if (session) void this.persistence.saveSession(session);
      void this.persistence.saveInitialSnapshot(
        state,
        boardData,
        session?.mode ?? 'online',
        matchInstanceId,
        this.matchStartedAt,
      );
    } else {
      this.persistence.saveSnapshotState(state, matchInstanceId, this.matchStartedAt);
    }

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

    const matchesPromise = this.persistence.recordOngoingMatch({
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
      board: boardData,
      mode: session?.mode ?? 'online',
    });

    return { clearedSession: false, resumeAvailable: true, matchesPromise };
  }
}
