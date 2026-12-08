import { useMemo } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { colors } from '../theme/tokens';

export type ChevronDirection = 'right' | 'left' | 'down' | 'up';

const DIRECTION_STYLE: Record<ChevronDirection, object | null> = {
  right: null,
  left: { transform: [{ scaleX: -1 }] },
  down: { transform: [{ rotate: '90deg' }] },
  up: { transform: [{ rotate: '-90deg' }] },
};

/** Pure-View geometric chevron glyph used across swipe-to-exit indicators. */
export function ChevronIcon({
  direction = 'right',
  color = '#FFFFFF',
}: {
  direction?: ChevronDirection;
  color?: string;
}) {
  return (
    <View style={[styles.chevron, DIRECTION_STYLE[direction]]}>
      <View style={[styles.chevronStroke, styles.chevronTop, { backgroundColor: color }]} />
      <View style={[styles.chevronStroke, styles.chevronBottom, { backgroundColor: color }]} />
    </View>
  );
}

export interface HorizontalExitChevronsProps {
  /** Horizontal drag offset (negative = swipe left, positive = swipe right). */
  pageX: Animated.Value;
  /** Drag distance at which the chevron reaches full opacity and resting offset. */
  commitDistance: number;
  /** Optional master visibility gate (e.g. flipped to 0 on committed exit). */
  visible?: Animated.Value | undefined;
}

/**
 * Paired left/right edge chevron pills driven by a horizontal drag `Animated.Value`.
 * All four interpolations are memoized so parent re-renders never recreate them mid-drag.
 */
export function HorizontalExitChevrons({
  pageX,
  commitDistance,
  visible,
}: HorizontalExitChevronsProps) {
  const anims = useMemo(
    () => ({
      // Drag LEFT → right-side ">" pill slides in from the right edge
      rightOpacity: pageX.interpolate({
        inputRange: [-commitDistance, -20, 0],
        outputRange: [1, 0.4, 0],
        extrapolate: 'clamp',
      }),
      rightTranslateX: pageX.interpolate({
        inputRange: [-commitDistance, 0],
        outputRange: [0, 68],
        extrapolate: 'clamp',
      }),
      // Drag RIGHT → left-side "<" pill slides in from the left edge
      leftOpacity: pageX.interpolate({
        inputRange: [0, 20, commitDistance],
        outputRange: [0, 0.4, 1],
        extrapolate: 'clamp',
      }),
      leftTranslateX: pageX.interpolate({
        inputRange: [0, commitDistance],
        outputRange: [-68, 0],
        extrapolate: 'clamp',
      }),
    }),
    [commitDistance, pageX],
  );

  return (
    <Animated.View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, visible ? { opacity: visible } : null]}
    >
      <Animated.View
        style={[
          styles.exitIcon,
          styles.exitIconRight,
          { opacity: anims.rightOpacity, transform: [{ translateX: anims.rightTranslateX }] },
        ]}
      >
        <ChevronIcon direction="right" />
      </Animated.View>
      <Animated.View
        style={[
          styles.exitIcon,
          styles.exitIconLeft,
          { opacity: anims.leftOpacity, transform: [{ translateX: anims.leftTranslateX }] },
        ]}
      >
        <ChevronIcon direction="left" />
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  exitIcon: {
    position: 'absolute',
    top: '45%',
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.cellRecessed,
    alignItems: 'center',
    justifyContent: 'center',
  },
  exitIconLeft: { left: 8 },
  exitIconRight: { right: 8 },
  chevron: {
    width: 24,
    height: 24,
  },
  chevronStroke: {
    position: 'absolute',
    left: 4,
    width: 14,
    height: 3.5,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
  },
  chevronTop: {
    top: 5.25,
    transform: [{ rotate: '-45deg' }],
  },
  chevronBottom: {
    top: 15.25,
    transform: [{ rotate: '45deg' }],
  },
});
