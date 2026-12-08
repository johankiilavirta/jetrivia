export type GameStatus =
  | 'CHOOSE_CLUE'
  | 'CLUE_READING'
  | 'BUZZ_OPEN'
  | 'CLUE_EXPIRED'
  | 'ANSWERING'
  | 'REVEAL'
  | 'GAME_OVER'
  | 'FINAL_WAGER'
  | 'FINAL_ANSWER';

export interface Player {
  id: string;
  name: string;
  score: number;
  correct: number;
  incorrect: number;
  scoreHistory: number[];
  /** Buzz stats (optional: absent on states saved before they existed). */
  buzzCount?: number;
  firstBuzzCount?: number;
  reactionMsTotal?: number;
}

export interface ActiveClue {
  id: number;
  category: string;
  text: string;
  answer: string;
  value: number;
  /** Which players have already been retired from judging on this clue. */
  failedPlayerIds: string[];
  /** Players explicitly judged wrong (as opposed to skipped with no penalty). */
  wrongPlayerIds?: string[];
}

export interface Buzz {
  playerId: string;
  answer: string;
  locked: boolean;
  reactionMs?: number;
  earlyBuzz?: boolean;
}

export interface GameState {
  status: GameStatus;
  players: Record<string, Player>;
  /** Who picks the next clue (null = anyone can pick first clue) */
  currentTurnPlayerId: string | null;
  clueSelectPlayerId: string | null;
  activeClue: ActiveClue | null;
  buzzes: Buzz[];
  burnedClueIds: number[];
  passedPlayerIds?: string[];
  buzzPenaltyEnabled?: boolean;
  totalClues: number;
  round1ClueIds?: number[];
  finalClue?: { category: string; text: string; answer: string } | null;
  finalWagers?: Record<string, number>;
}

export interface SelectClueAction {
  type: 'SELECT_CLUE';
  playerId: string;
  clue: { id: number; category: string; text: string; answer: string; value: number };
}

export interface BuzzAction {
  type: 'BUZZ';
  playerId: string;
  /** Elapsed time from this client receiving BUZZ_OPEN to its tap.
   *  The server caps this against its own elapsed time and uses it for both
   *  latency-neutral buzz ordering and the recorded reactionMs. */
  buzzReactionMs?: number;
  /** Legacy elapsed time from this client receiving the active clue to its
   *  tap, retained as a fallback for older clients that omit buzzReactionMs. */
  buzzElapsedMs?: number;
  /** Latency-normalized time from the buzz window opening to this buzz,
   *  stamped by the server (client-sent values are always overwritten). */
  reactionMs?: number;
  /** Server-only insertion point after latency-normalized ordering.
   *  Client-sent values are always overwritten. */
  buzzPosition?: number;
  earlyAttempt?: boolean;
  /** Server-only marker copied onto the accepted buzz. */
  earlyBuzz?: boolean;
}

export interface SetAnswerAction {
  type: 'SET_ANSWER';
  playerId: string;
  text: string;
}

export interface JudgeAnswerAction {
  type: 'JUDGE_ANSWER';
  playerId: string;
  correct: boolean;
  penalty?: boolean;
}

export interface TimeoutAction {
  type: 'TIMEOUT';
}

export interface BuzzerOpenAction {
  type: 'BUZZER_OPEN';
}

export interface DismissClueAction {
  type: 'DISMISS_CLUE';
}

export interface SkipClueAction {
  type: 'SKIP_CLUE';
  playerId: string;
  clueId: number;
}

/** A player passes on the active clue. Once every player has either passed
 *  or locked an answer, the correct answer is shown without judging. */
export interface PassClueAction {
  type: 'PASS_CLUE';
  playerId: string;
}

/** A player's input closes. Swipe-down sends the final text in `answer`;
 *  a server deadline may omit it, preserving the last synced text. */
export interface LockAnswerAction {
  type: 'LOCK_ANSWER';
  playerId: string;
  answer?: string;
}

export interface UnlockAnswerAction {
  type: 'UNLOCK_ANSWER';
  playerId: string;
}

export type Action =
  | SelectClueAction
  | BuzzAction
  | SetAnswerAction
  | JudgeAnswerAction
  | TimeoutAction
  | BuzzerOpenAction
  | DismissClueAction
  | LockAnswerAction
  | UnlockAnswerAction
  | SkipClueAction
  | PassClueAction;
