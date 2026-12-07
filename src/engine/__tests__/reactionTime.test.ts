import { describe, expect, it } from 'vitest';
import { formatReactionTime } from '../../ui/components/reactionTime';

describe('formatReactionTime', () => {
  it.each([
    [235, false, '235ms'],
    [351, true, '351ms*'],
    [1_000, false, '1s'],
    [5_300, false, '5.3s'],
    [5_349, true, '5.3s*'],
  ])('formats %ims', (reactionMs, earlyBuzz, expected) => {
    expect(formatReactionTime(reactionMs, earlyBuzz)).toBe(expected);
  });
});
