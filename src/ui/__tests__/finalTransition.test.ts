import { describe, expect, it } from 'vitest';
import { createInitialState } from '../../engine/reducer.js';
import type { GameState } from '../../engine/types.js';
import { classifyFinalTransition } from '../networked/finalTransition';

const FINAL_CLUE = {
  id: -1,
  category: 'FINAL',
  text: 'Final clue text',
  answer: 'Final answer',
  value: 0,
  failedPlayerIds: [],
};

function makeState(overrides: Partial<GameState> = {}): GameState {
  return {
    ...createInitialState(['Alice', 'Bob']),
    ...overrides,
  };
}

describe('classifyFinalTransition', () => {
  it('returns enter on forward transition from regular round into FINAL_WAGER', () => {
    const current = makeState({ status: 'REVEAL', activeClue: { ...FINAL_CLUE, id: 29 } });
    const incoming = makeState({ status: 'FINAL_WAGER', activeClue: FINAL_CLUE });
    expect(classifyFinalTransition(current, incoming, false)).toBe('enter');
  });

  it('returns wagerToAnswer on forward transition from FINAL_WAGER to FINAL_ANSWER', () => {
    const current = makeState({ status: 'FINAL_WAGER', activeClue: FINAL_CLUE });
    const incoming = makeState({ status: 'FINAL_ANSWER', activeClue: FINAL_CLUE });
    expect(classifyFinalTransition(current, incoming, false)).toBe('wagerToAnswer');
  });

  it('returns hold while a fade is already active and incoming stays in a final phase', () => {
    const current = makeState({ status: 'REVEAL', activeClue: { ...FINAL_CLUE, id: 29 } });
    const incoming = makeState({ status: 'FINAL_ANSWER', activeClue: FINAL_CLUE });
    expect(classifyFinalTransition(current, incoming, true)).toBe('hold');
  });

  it('returns swap when undo cancels an in-flight fade back to a non-final phase', () => {
    const current = makeState({ status: 'REVEAL', activeClue: { ...FINAL_CLUE, id: 29 } });
    const incoming = makeState({ status: 'REVEAL', activeClue: { ...FINAL_CLUE, id: 29 } });
    expect(classifyFinalTransition(current, incoming, true)).toBe('swap');
  });

  it('returns swap when undoing from final REVEAL back into FINAL_WAGER or FINAL_ANSWER', () => {
    const finalReveal = makeState({ status: 'REVEAL', activeClue: FINAL_CLUE });
    const backToWager = makeState({ status: 'FINAL_WAGER', activeClue: FINAL_CLUE });
    const backToAnswer = makeState({ status: 'FINAL_ANSWER', activeClue: FINAL_CLUE });

    expect(classifyFinalTransition(finalReveal, backToWager, false)).toBe('swap');
    expect(classifyFinalTransition(finalReveal, backToAnswer, false)).toBe('swap');
  });

  it('returns swap when reconnecting directly into FINAL_WAGER or FINAL_ANSWER (no prior state)', () => {
    const wager = makeState({ status: 'FINAL_WAGER', activeClue: FINAL_CLUE });
    const answer = makeState({ status: 'FINAL_ANSWER', activeClue: FINAL_CLUE });

    expect(classifyFinalTransition(null, wager, false)).toBe('swap');
    expect(classifyFinalTransition(null, answer, false)).toBe('swap');
  });

  it('returns swap for ordinary non-final updates', () => {
    const board = makeState({ status: 'CHOOSE_CLUE' });
    const reading = makeState({ status: 'CLUE_READING', activeClue: { ...FINAL_CLUE, id: 5 } });

    expect(classifyFinalTransition(board, reading, false)).toBe('swap');
  });
});
