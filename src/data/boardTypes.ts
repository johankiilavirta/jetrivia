export interface BoardDefinition {
  categories: {
    name: string;
    clues: { id: number; value: number }[];
  }[];
}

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
