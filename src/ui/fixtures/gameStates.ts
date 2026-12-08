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

export const yourTurnFresh = makeState({
  currentTurnPlayerId: 'you',
  yourScore: 0,
  opponentScore: 0,
  burnedClueIds: [],
});
