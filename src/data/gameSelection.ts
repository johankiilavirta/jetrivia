import type { GameInfo } from './gameLoader';

export function hasCompleteCategories(info: GameInfo | null): boolean {
  if (!info) return false;
  return [...info.round1, ...info.round2].every(category => category.clueCount >= 5);
}

export function nextCompleteGameNumber(
  start: number,
  direction: -1 | 1,
  steps: number,
  totalGames: number,
  getInfo: (gameNumber: number) => GameInfo | null,
  minimumGame = 1,
): number {
  let candidate = Math.max(minimumGame, Math.min(totalGames, Math.trunc(start)));
  let remaining = Math.max(1, Math.trunc(steps));

  while (remaining > 0) {
    const next = candidate + direction;
    if (next < minimumGame || next > totalGames) return candidate;
    candidate = next;
    if (hasCompleteCategories(getInfo(candidate))) remaining -= 1;
  }
  return candidate;
}
