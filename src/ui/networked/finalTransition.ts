import type { GameState } from '../../engine/types';

export type FinalTransition = 'hold' | 'enter' | 'wagerToAnswer' | 'swap';

function isFinalPhase(state: GameState): boolean {
  return state.status === 'FINAL_WAGER' || state.status === 'FINAL_ANSWER';
}

/**
 * Decides how an incoming authoritative `GameState` should transition onto
 * screen when entering or moving through Final Wager:
 *
 * - `'hold'`: a cinematic fade is already in flight while staying in a final
 *   phase — keep the frozen screen visible (updating scores) until the fade
 *   completes and swaps to the latest state.
 * - `'enter'`: genuine forward entry into Final Wager (1000ms → 1500ms fade).
 * - `'wagerToAnswer'`: forward hand-off from wager to clue (450ms → 900ms fade).
 * - `'swap'`: immediate swap (normal play, undo/redo within final, reconnect
 *   mid-answer, or undo cancelling an in-flight fade).
 */
export function classifyFinalTransition(
  current: GameState | null,
  incoming: GameState,
  fadeActive: boolean,
): FinalTransition {
  if (!isFinalPhase(incoming)) return 'swap';
  if (fadeActive && current) return 'hold';

  const enteringFinal =
    incoming.status === 'FINAL_WAGER' &&
    current != null &&
    !isFinalPhase(current) &&
    current.activeClue?.id !== -1;

  if (enteringFinal) return 'enter';

  const wagerToAnswer =
    incoming.status === 'FINAL_ANSWER' &&
    current?.status === 'FINAL_WAGER';

  if (wagerToAnswer) return 'wagerToAnswer';

  return 'swap';
}
