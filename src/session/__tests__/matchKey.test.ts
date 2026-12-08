import { describe, expect, it } from 'vitest';
import { buildGameKey, computeWinnerNames, normalizePlayerName } from '../matchKey';

describe('matchKey', () => {
  it('normalizes whitespace and casing in player names', () => {
    expect(normalizePlayerName('  Alice  ')).toBe('alice');
    expect(normalizePlayerName('BOB')).toBe('bob');
  });

  it('builds deterministic game keys with local player pinned first', () => {
    const players = [{ name: 'Zoe' }, { name: 'Alice' }, { name: 'Bob' }];
    expect(buildGameKey(42, players, 'Bob')).toBe('42|bob|alice|zoe');
    expect(buildGameKey(42, [{ name: 'Bob' }, { name: 'Zoe' }, { name: 'Alice' }], '  bob ')).toBe(
      '42|bob|alice|zoe',
    );
  });

  it('sorts all names alphabetically when no local player is given and falls back to demo for null game', () => {
    expect(buildGameKey(null, [{ name: 'Bob' }, { name: 'Alice' }])).toBe('demo|alice|bob');
    expect(buildGameKey(0, [{ name: 'Bob' }, { name: 'Alice' }])).toBe('0|alice|bob');
  });

  it('computes single winners, ties, negative scores, and empty player lists', () => {
    expect(computeWinnerNames([])).toEqual([]);
    expect(computeWinnerNames([{ name: 'Alice', score: 1200 }, { name: 'Bob', score: 800 }])).toEqual(['Alice']);
    expect(computeWinnerNames([{ name: 'Alice', score: -200 }, { name: 'Bob', score: -600 }])).toEqual(['Alice']);
    expect(computeWinnerNames([{ name: 'Alice', score: 400 }, { name: 'Bob', score: 400 }])).toEqual([
      'Alice',
      'Bob',
    ]);
  });
});
