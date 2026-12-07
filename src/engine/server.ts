import type { Transport } from './transport.js';
import type { Action, GameState, GameStatus } from './types.js';
import { createInitialState } from './reducer.js';
import { createHistory, dispatch, undo, redo, canUndo, canRedo, type GameHistory } from './history.js';
import { computeReadingMs } from './readingTime.js';

export interface Timer {
  set(cb: () => void, ms: number): unknown;
  clear(id: unknown): void;
}

const defaultTimer: Timer = {
  set: (cb, ms) => setTimeout(cb, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export interface GameServer {
  history: GameHistory;
  playerPeers: Map<string, string>; // peerId -> playerId
  stop(): void;
}

export interface ServerOptions {
  timer?: Timer;
  /** Peer id of the room host. Only this peer may control clue narration. */
  hostPeerId?: string;
  /** Safety fallback if a narrating host disappears without finishing. */
  narrationMaxMs?: number;
  /** Hold every regular clue for host-device narration. */
  narrationEnabled?: boolean;
  /** Reading lockout: time before the buzz window opens */
  readingMs?: number;
  /** How long the buzz window stays open */
  buzzerMs?: number;
  /** How long an expired clue lingers before returning to the board */
  dismissMs?: number;
  /** Fallback lock timeout when a restored answer has no known shared buzz-window start */
  answerMs?: number;
  /** Total number of clues on the board (default 30) */
  totalClues?: number;
  /** Exact Round One clue ids for assigning the first Round Two selection. */
  round1ClueIds?: number[];
  /** Resume a saved game: start from this state instead of a fresh board.
   *  When set, `playerNames` is ignored — seats reattach to the state's
   *  players by name matching on connect. */
  initialState?: GameState;
  /** Final Wager clue if available */
  finalClue?: { category: string; text: string; answer: string } | null;
  /** Penalize a buzz during clue reading with a 250ms player lockout. */
  buzzPenaltyEnabled?: boolean;
}

/** Actions clients are allowed to send. Timer actions are server-only. */
const CLIENT_ACTIONS = new Set(['SELECT_CLUE', 'BUZZ', 'SET_ANSWER', 'LOCK_ANSWER', 'UNLOCK_ANSWER', 'JUDGE_ANSWER', 'SKIP_CLUE', 'PASS_CLUE', 'DISMISS_CLUE']);

/** Undo/redo land only on these statuses; the transient in-clue phases
 *  (CLUE_READING, BUZZ_OPEN, ANSWERING, CLUE_EXPIRED) are skipped over.
 *  The Final Wager phases are boundaries too: each step un-does one
 *  locked wager/answer instead of blowing through the whole final round
 *  back to the regular board. */
const UNDO_BOUNDARY_STATUSES: ReadonlySet<GameStatus> = new Set([
  'CHOOSE_CLUE',
  'REVEAL',
  'FINAL_WAGER',
  'FINAL_ANSWER',
]);

export function createServer(
  transport: Transport,
  playerNames: string[],
  options: ServerOptions = {},
): GameServer {
  const {
    timer = defaultTimer,
    hostPeerId,
    narrationMaxMs = 60000,
    narrationEnabled: initialNarrationEnabled = false,
    readingMs,          // undefined → dynamic per-clue computation
    buzzerMs = 20000,
    dismissMs = 5000,
    answerMs = 20000,
    totalClues,
    round1ClueIds,
    finalClue,
  } = options;
  const baseInitialState = options.initialState ?? createInitialState(playerNames, totalClues, finalClue, round1ClueIds);
  const buzzPenaltyEnabled = options.buzzPenaltyEnabled ?? baseInitialState.buzzPenaltyEnabled ?? false;
  const initialState = options.buzzPenaltyEnabled != null && baseInitialState.buzzPenaltyEnabled !== options.buzzPenaltyEnabled
    ? { ...baseInitialState, buzzPenaltyEnabled: options.buzzPenaltyEnabled }
    : baseInitialState;
  const server: GameServer = {
    history: createHistory(initialState),
    playerPeers: new Map(),
    stop() {
      clearPhaseTimer();
      clearAnswerTimers();
      transport.stop();
    },
  };

  let phaseTimerId: unknown = null;
  let narratedClueId: number | null = null;
  let narrationEnabled = initialNarrationEnabled;
  /** Wall-clock time when the current buzz window opened (Date.now()). */
  let buzzWindowOpenAt: number | null = null;
  /** Wall-clock time just before the active clue was first broadcast. Used
   *  only as a conservative fallback/upper bound for client elapsed times. */
  let clueWindowStartedAt: number | null = null;
  /** Latency-normalized elapsed time for each accepted buzz on this clue.
   *  Kept server-side so transport metadata never pollutes saved game state. */
  const buzzOrderMsByPlayer = new Map<string, number>();
  /** Players who attempted to buzz before the current window opened. */
  const earlyBuzzPlayerIds = new Set<string>();
  /** Server-clock deadline for each active early-buzz penalty. */
  const earlyBuzzLockedUntil = new Map<string, number>();

  /** One lock timer per unlocked buzzer during ordinary clues. */
  const answerTimerIds = new Map<string, unknown>();

  function clearPhaseTimer(): void {
    if (phaseTimerId != null) {
      timer.clear(phaseTimerId);
      phaseTimerId = null;
    }
  }

  function clearAnswerTimers(): void {
    for (const id of answerTimerIds.values()) timer.clear(id);
    answerTimerIds.clear();
  }

  /** Arm (or disarm) the phase timer based on the current status. Called
   *  only when the status changed (the phases are sequential and never
   *  re-enter themselves), so mid-phase actions like BUZZ or SET_ANSWER
   *  never reset a running window. At most one phase timer is pending. */
  function armPhaseTimer(): void {
    clearPhaseTimer();
    narratedClueId = null;
    switch (server.history.current.status) {
      case 'CLUE_READING': {
        const clueStartedAt = Date.now();
        clueWindowStartedAt = clueStartedAt;
        buzzOrderMsByPlayer.clear();
        earlyBuzzPlayerIds.clear();
        earlyBuzzLockedUntil.clear();
        if (narrationEnabled) {
          narratedClueId = server.history.current.activeClue?.id ?? null;
          phaseTimerId = timer.set(
            () => fireTimerAction({ type: 'BUZZER_OPEN' }),
            narrationMaxMs,
          );
          break;
        }
        const text = server.history.current.activeClue?.text ?? '';
        const ms = readingMs != null
          ? Math.round(readingMs * 0.7)
          : computeReadingMs(text);
        phaseTimerId = timer.set(() => fireTimerAction({ type: 'BUZZER_OPEN' }), ms);
        break;
      }
      case 'BUZZ_OPEN':
        buzzWindowOpenAt = Date.now();
        phaseTimerId = timer.set(() => fireTimerAction({ type: 'TIMEOUT' }), buzzerMs);
        break;
      case 'FINAL_WAGER':
      case 'FINAL_ANSWER':
        // Final input is one shared phase, not a timer per keyboard/player.
        // The reducer atomically locks every unfinished entry at the deadline.
        phaseTimerId = timer.set(() => fireTimerAction({ type: 'TIMEOUT' }), 30000);
        break;
      case 'CLUE_EXPIRED':
        phaseTimerId = timer.set(
          () => fireTimerAction({ type: 'DISMISS_CLUE' }),
          (server.history.current.passedPlayerIds?.length ?? 0) > 0 ? 3000 : dismissMs,
        );
        break;
      // ANSWERING is not phase-timed: it ends via the ordinary clue's
      // per-player lock timers below. REVEAL ends via manual judging.
    }
  }

  /** Differentially reconcile lock timers with the buzz list. Non-Final
   *  players all use the original buzz-window deadline, so buzzing never
   *  resets or extends the available answer time. Locked (or judged-away)
   *  entries are cleared. A timer-fired lock keeps the last synced answer. */
  function syncAnswerTimers(): void {
    const state = server.history.current;
    if (state.status !== 'BUZZ_OPEN' && state.status !== 'ANSWERING') {
      clearAnswerTimers();
      return;
    }
    for (const [playerId, id] of answerTimerIds) {
      const buzz = state.buzzes.find(b => b.playerId === playerId);
      if (!buzz || buzz.locked) {
        timer.clear(id);
        answerTimerIds.delete(playerId);
      }
    }
    for (const buzz of state.buzzes) {
      if (!buzz.locked && !answerTimerIds.has(buzz.playerId)) {
        const playerId = buzz.playerId;
        const remainingMs = buzzWindowOpenAt != null
          ? Math.max(50, Math.round((buzzWindowOpenAt + buzzerMs - Date.now()) / 100) * 100)
          : answerMs;
        answerTimerIds.set(playerId, timer.set(() => {
          answerTimerIds.delete(playerId);
          applyAction({ type: 'LOCK_ANSWER', playerId });
        }, remainingMs));
      }
    }
  }

  /** Unified post-dispatch path: phase timer re-arms only on a status
   *  change, answer timers reconcile differentially, then broadcast. */
  function applyAction(action: Action, opts: { transient?: boolean } = {}): void {
    const prevStatus = server.history.current.status;
    const next = dispatch(server.history, action, opts);
    if (next === server.history) return;
    server.history = next;
    const nextStatus = server.history.current.status;
    if (nextStatus !== prevStatus) {
      armPhaseTimer();
    }
    syncAnswerTimers();
    // Typing is the wire's hot path: a SET_ANSWER only rewrites one buzz's
    // answer text, so broadcast a small delta instead of the full snapshot
    // (~100 bytes vs several KB — on Bluetooth that's 1 chunk vs dozens).
    // Clients apply it through the same reducer; peers that don't know the
    // type ignore it and self-heal at the next full snapshot (every other
    // action, including LOCK_ANSWER which carries the final text).
    if (action.type === 'SET_ANSWER') {
      broadcastAnswerUpdate(action.playerId, action.text);
    } else {
      broadcastState(transport, server);
    }
  }

  function broadcastAnswerUpdate(playerId: string, text: string): void {
    const clueId = server.history.current.activeClue?.id;
    if (clueId == null) {
      // SET_ANSWER only applies with an active clue, so this can't happen;
      // fall back to the always-correct full snapshot if it somehow does.
      broadcastState(transport, server);
      return;
    }
    const message = JSON.stringify({ type: 'ANSWER_UPDATE', playerId, clueId, text });
    for (const peerId of server.playerPeers.keys()) {
      transport.send(peerId, message);
    }
  }

  function fireTimerAction(action: Action): void {
    phaseTimerId = null;
    applyAction(action);
  }

  /** Peers that connected but couldn't get a player slot yet. */
  const waitingPeers = new Set<string>();

  function tryAssign(peerId: string, playerName?: string): void {
    const players = server.history.current.players;
    const playerIds = Object.keys(players);
    
    // Try to match by name first (even if already assigned to a stale peer)
    const byName = playerName
      ? playerIds.find(id => players[id]?.name === playerName)
      : undefined;

    if (byName) {
      // Clean up old peer mapping for this player slot
      for (const [pId, plId] of server.playerPeers.entries()) {
        if (plId === byName && pId !== peerId) {
          server.playerPeers.delete(pId);
        }
      }
    }

    const assignedIds = new Set(server.playerPeers.values());
    const available = byName ?? playerIds.find(id => !assignedIds.has(id));
    if (available) {
      server.playerPeers.set(peerId, available);
      waitingPeers.delete(peerId);
    }
    transport.send(peerId, JSON.stringify({
      type: 'STATE_UPDATE',
      state: server.history.current,
      playerId: server.playerPeers.get(peerId) ?? null,
      canUndo: canUndo(server.history),
      canRedo: canRedo(server.history),
    }));
  }

  transport.onPeerDisconnected((peerId) => {
    server.playerPeers.delete(peerId);
    waitingPeers.delete(peerId);
    // A slot freed up — assign any peers that were waiting.
    for (const waiting of waitingPeers) {
      tryAssign(waiting);
    }
  });

  transport.onPeerConnected((peerId, playerName) => {
    waitingPeers.add(peerId);
    tryAssign(peerId, playerName);
  });

  transport.onMessage((peerId, message) => {
    let parsed: { type: string; clueId?: unknown; enabled?: unknown };
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }

    if (parsed.type === 'SET_NARRATION_ENABLED') {
      if (hostPeerId == null || peerId !== hostPeerId || typeof parsed.enabled !== 'boolean') return;
      narrationEnabled = parsed.enabled;
      if (server.history.current.status === 'CLUE_READING') {
        if (narrationEnabled) {
          clearPhaseTimer();
          narratedClueId = server.history.current.activeClue?.id ?? null;
          phaseTimerId = timer.set(
            () => fireTimerAction({ type: 'BUZZER_OPEN' }),
            narrationMaxMs,
          );
        } else if (narratedClueId != null) {
          clearPhaseTimer();
          narratedClueId = null;
          applyAction({ type: 'BUZZER_OPEN' });
        }
      }
      return;
    }

    // Narration is a host-device concern rather than a player action. Once
    // speech starts, replace the estimated reading timer with a generous
    // safety timeout; the buzz window normally opens on NARRATION_FINISHED.
    if (parsed.type === 'NARRATION_STARTED') {
      const clueId = typeof parsed.clueId === 'number' ? parsed.clueId : null;
      if (
        hostPeerId != null &&
        peerId === hostPeerId &&
        server.history.current.status === 'CLUE_READING' &&
        server.history.current.activeClue?.id === clueId
      ) {
        narrationEnabled = true;
        clearPhaseTimer();
        narratedClueId = clueId;
        phaseTimerId = timer.set(
          () => fireTimerAction({ type: 'BUZZER_OPEN' }),
          narrationMaxMs,
        );
      }
      return;
    }

    if (parsed.type === 'NARRATION_FINISHED') {
      const clueId = typeof parsed.clueId === 'number' ? parsed.clueId : null;
      if (
        hostPeerId != null &&
        peerId === hostPeerId &&
        server.history.current.status === 'CLUE_READING' &&
        narratedClueId === clueId &&
        server.history.current.activeClue?.id === clueId
      ) {
        clearPhaseTimer();
        narratedClueId = null;
        applyAction({ type: 'BUZZER_OPEN' });
      }
      return;
    }

    if (parsed.type === 'UNDO') {
      if (!canUndo(server.history)) return;
      const prev = server.history;
      // Step back once to leave the current state, then skip intermediate
      // states and stop at the next meaningful boundary.
      server.history = undo(server.history);
      while (
        canUndo(server.history) &&
        !UNDO_BOUNDARY_STATUSES.has(server.history.current.status)
      ) {
        server.history = undo(server.history);
      }
      if (server.history === prev) return;
      clearPhaseTimer();
      clearAnswerTimers();
      armPhaseTimer();
      syncAnswerTimers();
      broadcastState(transport, server);
      return;
    }

    if (parsed.type === 'REDO') {
      if (!canRedo(server.history)) return;
      // Step forward once, then skip intermediate states and stop at
      // the next meaningful boundary.
      server.history = redo(server.history);
      while (
        canRedo(server.history) &&
        !UNDO_BOUNDARY_STATUSES.has(server.history.current.status)
      ) {
        server.history = redo(server.history);
      }
      clearPhaseTimer();
      clearAnswerTimers();
      armPhaseTimer();
      syncAnswerTimers();
      broadcastState(transport, server);
      return;
    }

    // Clients may only send player actions — timer actions are server-only
    if (!CLIENT_ACTIONS.has(parsed.type)) return;

    // A tap may only accelerate the dedicated three-second shared-skip
    // reveal. Ordinary timeout reveals keep their existing server timer.
    if (
      parsed.type === 'DISMISS_CLUE' &&
      (
        server.history.current.status !== 'CLUE_EXPIRED' ||
        (server.history.current.passedPlayerIds?.length ?? 0) === 0
      )
    ) return;

    const playerId = server.playerPeers.get(peerId);
    if (!playerId) return;

    // For most actions, playerId is the sender (you can only buzz, type,
    // lock as yourself). For JUDGE_ANSWER, playerId means "who is being
    // judged" — the client sends the judged player's id, not its own.
    const action = parsed.type === 'JUDGE_ANSWER' || parsed.type === 'DISMISS_CLUE'
      ? { ...parsed } as Action
      : { ...parsed, playerId } as Action;
    // Both buzz ordering and reactionMs use the same latency-normalized
    // duration: time from this device observing BUZZ_OPEN to tapping, capped
    // by the server's elapsed time since BUZZ_OPEN. This removes host-vs-phone
    // transport latency without requiring synchronized epoch clocks and keeps
    // displayed reaction times, stats, and judging order strictly aligned.
    if (action.type === 'BUZZ') {
      delete action.buzzPosition;
      delete action.reactionMs;
      delete action.earlyBuzz;
      const state = server.history.current;
      const now = Date.now();
      const isEarlyAttempt = action.earlyAttempt === true || state.status === 'CLUE_READING';
      delete action.earlyAttempt;

      // Early attempts never turn into accepted buzzes, even if transport
      // delay means the message arrives just after the window opens. A tap
      // during an existing lockout is ignored instead of extending it.
      if (isEarlyAttempt) {
        if (
          state.activeClue != null &&
          (state.status === 'CLUE_READING' || state.status === 'BUZZ_OPEN')
        ) {
          if (buzzPenaltyEnabled && now < (earlyBuzzLockedUntil.get(playerId) ?? 0)) return;
          earlyBuzzPlayerIds.add(playerId);
          if (buzzPenaltyEnabled) earlyBuzzLockedUntil.set(playerId, now + 250);
        }
        return;
      }

      if (
        state.status === 'BUZZ_OPEN' &&
        state.activeClue != null &&
        !state.buzzes.some(buzz => buzz.playerId === playerId) &&
        buzzWindowOpenAt != null
      ) {
        if (buzzPenaltyEnabled && now < (earlyBuzzLockedUntil.get(playerId) ?? 0)) return;
        const serverReactionMs = Math.max(0, now - buzzWindowOpenAt);
        const claimedReactionMs = action.buzzReactionMs;
        let resolvedReactionMs: number;
        if (
          typeof claimedReactionMs === 'number' &&
          Number.isFinite(claimedReactionMs) &&
          claimedReactionMs >= 0
        ) {
          resolvedReactionMs = Math.min(claimedReactionMs, serverReactionMs);
        } else if (
          typeof action.buzzElapsedMs === 'number' &&
          Number.isFinite(action.buzzElapsedMs) &&
          action.buzzElapsedMs >= 0 &&
          clueWindowStartedAt != null
        ) {
          // Legacy client fallback: elapsed since CLUE_READING receipt minus
          // the server's reading duration, bounded by serverReactionMs.
          const serverElapsedMs = Math.max(0, now - clueWindowStartedAt);
          const readingDurationMs = Math.max(0, buzzWindowOpenAt - clueWindowStartedAt);
          const clampedElapsedMs = Math.min(action.buzzElapsedMs, serverElapsedMs);
          resolvedReactionMs = Math.max(
            0,
            Math.min(clampedElapsedMs - readingDurationMs, serverReactionMs),
          );
        } else {
          resolvedReactionMs = serverReactionMs;
        }
        delete action.buzzReactionMs;
        delete action.buzzElapsedMs;

        action.reactionMs = Math.round(resolvedReactionMs);
        if (earlyBuzzPlayerIds.has(playerId)) action.earlyBuzz = true;
        const earlierIndex = state.buzzes.findIndex(existing => {
          const existingOrderMs = buzzOrderMsByPlayer.get(existing.playerId);
          return existingOrderMs != null && resolvedReactionMs < existingOrderMs;
        });
        action.buzzPosition = earlierIndex === -1 ? state.buzzes.length : earlierIndex;
        buzzOrderMsByPlayer.set(playerId, resolvedReactionMs);
      } else {
        delete action.reactionMs;
      }
    }
    // Keystrokes are transient: they update state without growing the
    // undo stack.
    applyAction(action, { transient: action.type === 'SET_ANSWER' });
  });

  return server;
}

function broadcastState(transport: Transport, server: GameServer): void {
  const cu = canUndo(server.history);
  const cr = canRedo(server.history);
  for (const [peerId, playerId] of server.playerPeers) {
    transport.send(peerId, JSON.stringify({
      type: 'STATE_UPDATE',
      state: server.history.current,
      playerId,
      canUndo: cu,
      canRedo: cr,
    }));
  }
}
