import { useCallback, useLayoutEffect, useState } from 'react';
import { Platform, type LayoutChangeEvent, type TextLayoutEvent } from 'react-native';
import {
  clueHeightAvailableForReveal,
  clueLineHeight,
  initialClueFontSearch,
  nextClueFontSearch,
} from './clueTextFit';

export interface UseClueTextFitOptions {
  clueId: number;
  isFinalWagerPhase: boolean;
  revealBottomAllowance: number;
}

export interface ClueTextFitResult {
  fitKey: string;
  clueFontSize: number;
  clueFitReady: boolean;
  handleBodyLayout: (event: LayoutChangeEvent) => void;
  handleAnswerMeasureLayout: (event: LayoutChangeEvent) => void;
  handleClueTextLines: (event: TextLayoutEvent) => void;
  recordClueWebLayout: (event: LayoutChangeEvent) => void;
}

/**
 * Finds the largest integer font size that keeps the clue text and its
 * eventual gold answer reveal inside the card without clipping.
 *
 * Normal clues retain the default 26px typography; only measured overflow
 * shrinks via bounded hidden layout passes driven by `clueTextFit`.
 */
export function useClueTextFit({
  clueId,
  isFinalWagerPhase,
  revealBottomAllowance,
}: UseClueTextFitOptions): ClueTextFitResult {
  const [bodyHeight, setBodyHeight] = useState(0);
  const [bodyWidth, setBodyWidth] = useState(0);
  const [answerMeasureHeight, setAnswerMeasureHeight] = useState(0);
  const fitKey = `${clueId}:${bodyHeight}:${bodyWidth}:${answerMeasureHeight}`;
  const [clueMeasurement, setClueMeasurement] = useState<{
    fitKey: string;
    fontSize: number;
    height: number;
  } | null>(null);
  const [clueFit, setClueFit] = useState(() => ({
    fitKey,
    search: initialClueFontSearch(),
  }));

  const activeFit = clueFit.fitKey === fitKey
    ? clueFit.search
    : initialClueFontSearch();
  const clueFontSize = activeFit.fontSize;
  const clueFitReady = isFinalWagerPhase || (
    clueFit.fitKey === fitKey && clueFit.search.settled
  );

  // Always choose the reveal-safe size before showing the clue. Reveal state
  // is deliberately absent: the chosen typography must remain frozen when
  // the gold answer appears.
  const availableClueHeight = clueHeightAvailableForReveal(
    bodyHeight,
    answerMeasureHeight,
    revealBottomAllowance,
  );

  useLayoutEffect(() => {
    setClueFit(current => current.fitKey === fitKey
      ? current
      : { fitKey, search: initialClueFontSearch() });
  }, [fitKey]);

  // Search the integer font range in a few hidden layout passes. Measurements
  // are tagged with both the geometry and candidate size so stale native
  // events cannot settle a new clue or window size incorrectly.
  useLayoutEffect(() => {
    if (
      isFinalWagerPhase ||
      bodyHeight <= 0 ||
      answerMeasureHeight <= 0 ||
      clueMeasurement == null ||
      clueMeasurement.fitKey !== fitKey ||
      clueMeasurement.fontSize !== clueFontSize ||
      clueMeasurement.height <= 0
    ) return;
    setClueFit(current => {
      if (current.fitKey !== fitKey || current.search.fontSize !== clueFontSize) {
        return current;
      }
      const search = nextClueFontSearch(
        current.search,
        clueMeasurement.height,
        availableClueHeight,
      );
      return search === current.search ? current : { fitKey, search };
    });
  }, [
    answerMeasureHeight,
    availableClueHeight,
    bodyHeight,
    clueMeasurement,
    clueFontSize,
    fitKey,
    isFinalWagerPhase,
  ]);

  const handleBodyLayout = useCallback((event: LayoutChangeEvent) => {
    const nextHeight = Math.round(event.nativeEvent.layout.height);
    const nextWidth = Math.round(event.nativeEvent.layout.width);
    setBodyHeight(current => current === nextHeight ? current : nextHeight);
    setBodyWidth(current => current === nextWidth ? current : nextWidth);
  }, []);

  const handleAnswerMeasureLayout = useCallback((event: LayoutChangeEvent) => {
    const measured = Math.ceil(event.nativeEvent.layout.height);
    setAnswerMeasureHeight(current => current === measured ? current : measured);
  }, []);

  const recordClueMeasurement = useCallback((renderedHeight: number) => {
    setClueMeasurement(current =>
      current?.fitKey === fitKey &&
      current.fontSize === clueFontSize &&
      current.height === renderedHeight
        ? current
        : { fitKey, fontSize: clueFontSize, height: renderedHeight },
    );
  }, [clueFontSize, fitKey]);

  const handleClueTextLines = useCallback((event: TextLayoutEvent) => {
    const { lines } = event.nativeEvent;
    if (lines.length === 0) return;
    const lineBoxHeight = lines.length * clueLineHeight(clueFontSize);
    const nativeHeight = Math.max(...lines.map(line => line.y + line.height));
    recordClueMeasurement(Math.ceil(Math.max(lineBoxHeight, nativeHeight)));
  }, [clueFontSize, recordClueMeasurement]);

  const recordClueWebLayout = useCallback((event: LayoutChangeEvent) => {
    if (Platform.OS === 'web') {
      recordClueMeasurement(Math.ceil(event.nativeEvent.layout.height));
    }
  }, [recordClueMeasurement]);

  return {
    fitKey,
    clueFontSize,
    clueFitReady,
    handleBodyLayout,
    handleAnswerMeasureLayout,
    handleClueTextLines,
    recordClueWebLayout,
  };
}
