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

/** One player's attempt at the active clue, in buzz order. */
export interface Buzz {
  playerId: string;
  /** The answer typed so far (final once `locked`). */
  answer: string;
  /** Input is closed: swiped down, or the applicable answer deadline expired. */
  locked: boolean;
  /** Time from the buzz window opening to this accepted buzz. */
  reactionMs?: number;
  /** This player attempted to buzz during the reading lockout. */
  earlyBuzz?: boolean;
}

export interface GameState {
  status: GameStatus;
  players: Record<string, Player>;
  /** Who picks the next clue (null = anyone can pick first clue) */
  currentTurnPlayerId: string | null;
  /** Who originally selected this clue */
  clueSelectPlayerId: string | null;
  activeClue: ActiveClue | null;
  /** Everyone who buzzed on the active clue, in buzz order */
  buzzes: Buzz[];
  burnedClueIds: number[];
  /** Players who have passed on the active clue via the pull-down skip. */
  passedPlayerIds?: string[];
  /** Early attempts lock that player out for 250ms when enabled. */
  buzzPenaltyEnabled?: boolean;
  /** Board dimensions */
  totalClues: number;
  /** Exact Round One clue ids, used for the authoritative Round Two handoff. */
  round1ClueIds?: number[];
  /** Final Wager clue if available */
  finalClue?: { category: string; text: string; answer: string } | null;
  /** Final wagers submitted by players */
  finalWagers?: Record<string, number>;
}

// --- Actions ---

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
  /** Client observed this tap before its buzz window opened. */
  earlyAttempt?: boolean;
  /** Server-only marker copied onto the accepted buzz. */
  earlyBuzz?: boolean;
}

/** Live keystroke sync while a buzzed player types (dispatched transiently) */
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

/** Server timer: reading lockout is over, the buzz window opens */
export interface BuzzerOpenAction {
  type: 'BUZZER_OPEN';
}

/** Server timer: the expired clue's linger is over, burn it and return to the board */
export interface DismissClueAction {
  type: 'DISMISS_CLUE';
}

/** Host right-clicks a clue to burn it without entering the reading/buzzing flow */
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
