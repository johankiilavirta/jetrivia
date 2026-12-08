/**
 * Named mock GameStates for the design showcase.
 *
 * All fixtures are CHOOSE_CLUE states for two players (`you` / `opponent`)
 * on the 6x5 demo board (totalClues: 30).
 *
 * The fixture uses the same 30-clue shape as a standard live board.
 */

import type { GameState } from '../../engine/types';

export const LOCAL_PLAYER_ID = 'you';

function makeState(opts: {
  currentTurnPlayerId: string;
  yourScore: number;
  opponentScore: number;
  burnedClueIds: number[];
}): GameState {
  return {
    status: 'CHOOSE_CLUE',
    players: {
      you: { id: 'you', name: 'You', score: opts.yourScore, correct: 0, incorrect: 0, scoreHistory: [0] },
      opponent: { id: 'opponent', name: 'Opponent', score: opts.opponentScore, correct: 0, incorrect: 0, scoreHistory: [0] },
    },
    currentTurnPlayerId: opts.currentTurnPlayerId,
    clueSelectPlayerId: null,
    activeClue: null,
    buzzes: [],
    burnedClueIds: opts.burnedClueIds,
    totalClues: 30,
  };
}

/** Game just started: your pick, empty board, 0–0. */
export const yourTurnFresh = makeState({
  currentTurnPlayerId: 'you',
  yourScore: 0,
  opponentScore: 0,
  burnedClueIds: [],
});
