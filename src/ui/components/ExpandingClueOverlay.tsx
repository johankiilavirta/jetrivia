import { useLayoutEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, useWindowDimensions } from 'react-native';
import type { CellRect } from './BoardCell';

const EXPAND_MS = 250;

interface ExpandingClueOverlayProps {
  /** The tapped grid cell's rect in window coords — the card grows from here.
   *  Null (e.g. reconnecting into an active clue) means no animation. */
  fromRect: CellRect | null;
  animate: boolean;
  /** How much space the child's layout keeps clear at the bottom (the
   *  player bar). The overlay itself fills the whole screen — so bottom
   *  sheets inside can dock to the true bottom edge and stay tappable —
   *  and this is only used to aim the grow animation at the card's
   *  visual center. */
  bottomInset?: number | undefined;
  onExpanded?: (() => void) | undefined;
  children: React.ReactNode;
}

/** The card's width as a fraction of the screen — must equal
 *  1 - 2 * CARD_H_PAD (the card's 5% side margins in ClueScreen). */
const CARD_WIDTH_FRACTION = 0.9;

/** Full-screen clue overlay that grows out of the tapped board cell. Mount it
 *  keyed by clue id so each pick replays the grow. */
export function ExpandingClueOverlay({ fromRect, animate, bottomInset = 0, onExpanded, children }: ExpandingClueOverlayProps) {
  const { width: ow, height: oh } = useWindowDimensions();
  // Decide at mount. A reconnect may finish measuring its board after the
  // already-open clue appears; that late rect must not shrink the full card
  // back into a cell and replay the expansion.
  const initialFromRect = useRef(fromRect).current;
  const willAnimate = useRef(animate && !!initialFromRect).current;
  const progress = useRef(new Animated.Value(willAnimate ? 0 : 1)).current;
  const onExpandedRef = useRef(onExpanded);
  onExpandedRef.current = onExpanded;

  useLayoutEffect(() => {
    if (!willAnimate) {
      onExpandedRef.current?.();
      return;
    }

    progress.setValue(0);
    let animation: Animated.CompositeAnimation | null = null;
    const frame = requestAnimationFrame(() => {
      animation = Animated.timing(progress, {
        toValue: 1,
        duration: EXPAND_MS,
        easing: Easing.linear,
        useNativeDriver: true,
      });
      animation.start(({ finished }) => {
        if (finished) onExpandedRef.current?.();
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      animation?.stop();
    };
  }, [willAnimate, progress]);

  const cardWidth = ow * CARD_WIDTH_FRACTION;
  const start = initialFromRect
    ? {
        cx: initialFromRect.x + initialFromRect.width / 2,
        cy: initialFromRect.y + initialFromRect.height / 2,
        k: initialFromRect.width / cardWidth,
      }
    : null;

  // Scale is uniform and anchored at the overlay's center, so we translate
  // to put the card's center over the cell's center at the start. The card's
  // visual center sits bottomInset/2 above the overlay center (its layout
  // leaves bottomInset clear at the bottom), and that offset shrinks with
  // the scale — hence the `k` term.
  const transform = start
    ? [
        {
          translateX: progress.interpolate({
            inputRange: [0, 1],
            outputRange: [start.cx - ow / 2, 0],
          }),
        },
        {
          translateY: progress.interpolate({
            inputRange: [0, 1],
            outputRange: [start.cy - oh / 2 + (bottomInset / 2) * start.k, 0],
          }),
        },
        {
          scale: progress.interpolate({
            inputRange: [0, 1],
            outputRange: [start.k, 1],
          }),
        },
      ]
    : [];

  return (
    <Animated.View
      style={[
        styles.fill,
        {
          transformOrigin: 'center',
          transform,
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
});
