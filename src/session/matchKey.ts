/**
 * Pure, storage-free helpers for canonical match-history keys and winners.
 * Shared by `matchHistory.ts` (AsyncStorage) and `sessionController.ts` (Node-testable).
 */

export function normalizePlayerName(name: string): string {
  return name.trim().toLowerCase();
}

/** Canonical identity for one board and one set of players. The local player
 * is first so records from different usernames remain independently scoped. */
export function buildGameKey<T extends { name: string }>(
  gameNumber: number | null,
  players: T[],
  localPlayerName?: string,
): string {
  const names = players.map(player => normalizePlayerName(player.name));
  const localName = localPlayerName ? normalizePlayerName(localPlayerName) : '';
  if (localName) {
    const localIndex = names.indexOf(localName);
    if (localIndex >= 0) names.splice(localIndex, 1);
    names.sort();
    names.unshift(localName);
  } else {
    names.sort();
  }
  return `${gameNumber ?? 'demo'}|${names.join('|')}`;
}

export function computeWinnerNames<T extends { name: string; score: number }>(players: T[]): string[] {
  if (players.length === 0) return [];
  const maxScore = Math.max(...players.map(p => p.score));
  return players.filter(p => p.score === maxScore).map(p => p.name);
}
