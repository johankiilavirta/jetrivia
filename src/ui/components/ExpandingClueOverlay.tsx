import { useLayoutEffect, useMemo, useRef } from 'react';
import { Animated, Easing, Platform, StyleSheet, useWindowDimensions } from 'react-native';
import type { CellRect } from './BoardCell';
import { CARD_SIDE_INSET } from './clue/layout';

const EXPAND_MS = 250;

interface ExpandingClueOverlayProps {
  fromRect: CellRect | null;
  animate: boolean;
  bottomInset?: number | undefined;
  onExpanded?: (() => void) | undefined;
  children: React.ReactNode;
}

const CARD_WIDTH_FRACTION = 1 - 2 * CARD_SIDE_INSET;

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
  const startCx = initialFromRect ? initialFromRect.x + initialFromRect.width / 2 : null;
  const startCy = initialFromRect ? initialFromRect.y + initialFromRect.height / 2 : null;
  const startK = initialFromRect ? initialFromRect.width / cardWidth : null;

  // Scale is uniform and anchored at the overlay's center, so we translate
  // to put the card's center over the cell's center at the start. The card's
  // visual center sits bottomInset/2 above the overlay center (its layout
  // leaves bottomInset clear at the bottom), and that offset shrinks with
  // the scale — hence the `k` term.
  const transform = useMemo(() => (
    startCx != null && startCy != null && startK != null
      ? [
          {
            translateX: progress.interpolate({
              inputRange: [0, 1],
              outputRange: [startCx - ow / 2, 0],
            }),
          },
          {
            translateY: progress.interpolate({
              inputRange: [0, 1],
              outputRange: [startCy - oh / 2 + (bottomInset / 2) * startK, 0],
            }),
          },
          {
            scale: progress.interpolate({
              inputRange: [0, 1],
              outputRange: [startK, 1],
            }),
          },
        ]
      : []
  ), [bottomInset, oh, ow, progress, startCx, startCy, startK]);

  const webWillChange = Platform.OS === 'web' && willAnimate
    ? ({ willChange: 'transform' } as unknown as object)
    : undefined;

  return (
    <Animated.View
      style={[
        styles.fill,
        webWillChange,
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
