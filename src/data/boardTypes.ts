/**
 * Board and clue shapes shared by the data, session, and UI layers.
 *
 * `GameState` carries no clue content (only `burnedClueIds` / `totalClues`),
 * so the board layout — category names and per-cell dollar values — comes
 * from this separate structure.
 */

export interface BoardDefinition {
  categories: {
    name: string;
    clues: { id: number; value: number }[];
  }[];
}

/**
 * Clue ids are laid out column-major: `clueIdAt(col, row) = col * 5 + row`.
 * Column = category index (0–4), row = value tier (0–4).
 */
export function clueIdAt(col: number, row: number): number {
  return col * 5 + row;
}

export interface ClueContent {
  id: number;
  category: string;
  text: string;
  answer: string;
  value: number;
}
