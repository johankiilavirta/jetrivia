export const DEFAULT_CLUE_FONT_SIZE = 26;
export const DEFAULT_CLUE_LINE_HEIGHT = 38;
// Presenter clues can be very long. 8px is an emergency floor that still lets
// the fitter finish instead of overflowing the card.
export const MIN_CLUE_FONT_SIZE = 8;
export const REVEAL_ANSWER_GAP = 28;

export interface ClueFontSearch {
  fontSize: number;
  largestFittingSize: number | null;
  smallestOverflowingSize: number | null;
  settled: boolean;
}

export function initialClueFontSearch(): ClueFontSearch {
  return {
    fontSize: DEFAULT_CLUE_FONT_SIZE,
    largestFittingSize: null,
    smallestOverflowingSize: null,
    settled: false,
  };
}

export function nextClueFontSearch(
  current: ClueFontSearch,
  renderedHeight: number,
  availableHeight: number,
): ClueFontSearch {
  if (current.settled) return current;

  if (renderedHeight <= availableHeight) {
    const largestFittingSize = Math.max(
      current.largestFittingSize ?? MIN_CLUE_FONT_SIZE,
      current.fontSize,
    );
    const upper = current.smallestOverflowingSize;

    if (
      current.fontSize === DEFAULT_CLUE_FONT_SIZE ||
      upper == null ||
      upper - largestFittingSize <= 1
    ) {
      return {
        ...current,
        fontSize: largestFittingSize,
        largestFittingSize,
        settled: true,
      };
    }

    return {
      fontSize: Math.floor((largestFittingSize + upper) / 2),
      largestFittingSize,
      smallestOverflowingSize: upper,
      settled: false,
    };
  }

  const smallestOverflowingSize = Math.min(
    current.smallestOverflowingSize ?? DEFAULT_CLUE_FONT_SIZE,
    current.fontSize,
  );
  const lower = current.largestFittingSize;

  if (current.fontSize <= MIN_CLUE_FONT_SIZE) {
    return {
      ...current,
      fontSize: MIN_CLUE_FONT_SIZE,
      smallestOverflowingSize,
      settled: true,
    };
  }

  if (lower != null && smallestOverflowingSize - lower <= 1) {
    return {
      fontSize: lower,
      largestFittingSize: lower,
      smallestOverflowingSize,
      settled: true,
    };
  }

  return {
    fontSize: lower == null
      ? Math.floor((MIN_CLUE_FONT_SIZE + smallestOverflowingSize) / 2)
      : Math.floor((lower + smallestOverflowingSize) / 2),
    largestFittingSize: lower,
    smallestOverflowingSize,
    settled: false,
  };
}

export function clueHeightAvailableForReveal(
  bodyHeight: number,
  answerHeight: number,
  revealBottomAllowance = 0,
): number {
  return Math.min(
    bodyHeight,
    Math.max(
      DEFAULT_CLUE_LINE_HEIGHT,
      bodyHeight + 2 * revealBottomAllowance - 2 * (REVEAL_ANSWER_GAP + answerHeight),
    ),
  );
}

export function clueLineHeight(fontSize: number): number {
  return Math.round(DEFAULT_CLUE_LINE_HEIGHT * fontSize / DEFAULT_CLUE_FONT_SIZE);
}
