export const DEFAULT_CLUE_FONT_SIZE = 26;
export const DEFAULT_CLUE_LINE_HEIGHT = 38;
// Presenter/video clues frequently include a long speaker direction before an
// already-long clue. 16px was only a readability preference, but treating it
// as a hard floor left those clues visibly overflowing the card. Keep a small
// emergency floor for pathological data while allowing the fitter to finish.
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

/**
 * Find the largest fitting integer font size with a bounded search. Long
 * presenter clues can need a large reduction; walking down one pixel per
 * native layout pass leaves oversized copy visible for several frames.
 */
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

/** The clue remains vertically centered while the answer appears below it,
 *  so the reveal needs matching clearance above and below that center line.
 *  The optional allowance exposes card padding below the measured body that
 *  the answer can safely occupy without crossing the clipped card edge. */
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
