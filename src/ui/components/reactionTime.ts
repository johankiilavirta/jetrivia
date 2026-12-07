/** Compact score-card timing: milliseconds below one second, then tenths. */
export function formatReactionTime(reactionMs: number, earlyBuzz = false): string {
  const roundedMs = Math.max(0, Math.round(reactionMs));
  const value = roundedMs < 1000
    ? `${roundedMs}ms`
    : `${Math.round(roundedMs / 100) / 10}s`;
  return earlyBuzz ? `${value}*` : value;
}
