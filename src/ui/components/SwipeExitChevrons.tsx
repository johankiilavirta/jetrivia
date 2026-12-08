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
  pageX: Animated.Value;
  commitDistance: number;
  visible?: Animated.Value | undefined;
}

export function HorizontalExitChevrons({
  pageX,
  commitDistance,
  visible,
}: HorizontalExitChevronsProps) {
  const anims = useMemo(
    () => ({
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
