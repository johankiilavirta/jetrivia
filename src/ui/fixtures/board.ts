/**
 * Static board definition for the design showcase.
 */

import { clueIdAt, type BoardDefinition } from '../../data/boardTypes';

const VALUES = [200, 400, 600, 800, 1000] as const;

const CATEGORY_NAMES = [
  'POTENT POTABLES',
  'WORLD CAPITALS',
  'BEFORE & AFTER',
  'SCIENCE FICTION',
  '4-LETTER WORDS',
  'MOVIE QUOTES',
] as const;

export const demoBoard: BoardDefinition = {
  categories: CATEGORY_NAMES.map((name, col) => ({
    name,
    clues: VALUES.map((value, row) => ({ id: clueIdAt(col, row), value })),
  })),
};
