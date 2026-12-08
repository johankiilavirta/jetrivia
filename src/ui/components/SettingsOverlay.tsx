/**
 * Full-screen settings overlay shared by the main menu, lobby, and in-game
 * settings. A dark gradient grows from the bottom, then the content fades
 * in; closing reverses both. Swiping left, right, or down dismisses it, with
 * a chevron that follows the drag.
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  StyleSheet,
  useWindowDimensions,
  View,
  type PanResponderGestureState,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useWebNavigationKeys } from '../hooks/useWebNavigationKeys';
import { colors } from '../theme/tokens';

/** Drag distance (px) that commits a dismiss swipe. */
const DISMISS_DISTANCE = 60;
/** Release velocity (px/ms) that commits a dismiss swipe. */
const DISMISS_VELOCITY = 0.7;

export interface SettingsOverlayHandle {
  close: () => void;
}

interface SettingsOverlayProps {
  editing?: boolean;
  /** Runs once the close animation has finished. */
  onClosed: () => void;
  /** Runs as closing starts, e.g. to drop a keyboard sheet. */
  onCloseStart?: (() => void) | undefined;
  /** Return false while a downward swipe should not dismiss, such as when
   *  nested scroll content is not at its top edge. */
  canSwipeDown?: (() => boolean) | undefined;
  /** Claim dismiss swipes before child responders see them and keep them for
   *  the whole drag. For content with its own swipe controls, so a nested
   *  ScrollView cannot take the gesture back mid-drag. */
  claimSwipes?: boolean | undefined;
  /** The settings content; it fades in and can be swiped away. */
  children: ReactNode;
  /** Rendered after the swipeable layer and outside its gestures, e.g. a
   *  keyboard sheet whose own downward swipes must not dismiss settings. */
  outside?: ReactNode;
}

type Axis = 'horizontal' | 'vertical';

export const SettingsOverlay = forwardRef<SettingsOverlayHandle, SettingsOverlayProps>(
  function SettingsOverlay({ onClosed, onCloseStart, canSwipeDown, claimSwipes, editing, children, outside }, ref) {
    const { height } = useWindowDimensions();
    // Captured at mount so a later height change does not replay the open animation.
    const mountHeight = useRef(height).current;
    const gradientH = useRef(new Animated.Value(0)).current;
    const contentOpacity = useRef(new Animated.Value(0)).current;
    const dragX = useRef(new Animated.Value(0)).current;
    const dragY = useRef(new Animated.Value(0)).current;
    const axisRef = useRef<Axis | null>(null);
    const closingRef = useRef(false);

    // Callers pass fresh callbacks each render; read the latest through refs
    // so the gesture handler and close() stay stable.
    const onClosedRef = useRef(onClosed);
    onClosedRef.current = onClosed;
    const onCloseStartRef = useRef(onCloseStart);
    onCloseStartRef.current = onCloseStart;
    const canSwipeDownRef = useRef(canSwipeDown);
    canSwipeDownRef.current = canSwipeDown;

    // ── Open on mount: gradient grows, then content fades in ───────────────
    useEffect(() => {
      const frame = requestAnimationFrame(() => {
        Animated.timing(gradientH, {
          toValue: mountHeight,
          duration: 380,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: false,
        }).start(({ finished }) => {
          if (!finished) return;
          Animated.timing(contentOpacity, {
            toValue: 1,
            duration: 220,
            easing: Easing.out(Easing.ease),
            useNativeDriver: true,
          }).start();
        });
      });
      return () => cancelAnimationFrame(frame);
    }, [contentOpacity, gradientH, mountHeight]);

    // ── Close: content fades out, then the gradient shrinks ────────────────
    const close = useCallback(() => {
      if (closingRef.current) return;
      closingRef.current = true;
      onCloseStartRef.current?.();
      Animated.timing(contentOpacity, {
        toValue: 0,
        duration: 140,
        easing: Easing.in(Easing.ease),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (!finished) return;
        Animated.timing(gradientH, {
          toValue: 0,
          duration: 300,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: false,
        }).start(({ finished: done }) => {
          if (done) onClosedRef.current();
          else closingRef.current = false;
        });
      });
    }, [contentOpacity, gradientH]);

    useWebNavigationKeys(editing ? null : {
      left: close,
      right: close,
      down: () => {
        if (!(canSwipeDownRef.current?.() ?? true)) return false;
        close();
      },
      escape: close,
    });
    useImperativeHandle(ref, () => ({ close }), [close]);

    // ── Swipe to dismiss ────────────────────────────────────────────────────
    const panResponder = useMemo(() => {
      const wantsGesture = (_e: unknown, g: PanResponderGestureState) => {
        const isDown =
          g.dy > 10 &&
          Math.abs(g.dy) > Math.abs(g.dx) * 1.5 &&
          (canSwipeDownRef.current?.() ?? true);
        const isHorizontal =
          Math.abs(g.dx) > 10 &&
          Math.abs(g.dx) > Math.abs(g.dy) * 1.5;
        return isDown || isHorizontal;
      };
      const reset = () => {
        axisRef.current = null;
        dragX.setValue(0);
        dragY.setValue(0);
      };
      return PanResponder.create({
        onMoveShouldSetPanResponder: wantsGesture,
        ...(claimSwipes
          ? {
              onMoveShouldSetPanResponderCapture: wantsGesture,
              onPanResponderTerminationRequest: () => false,
            }
          : {}),
        onPanResponderGrant: reset,
        onPanResponderMove: (_e, g) => {
          if (!axisRef.current) {
            if (Math.abs(g.dx) > Math.abs(g.dy) * 1.5) axisRef.current = 'horizontal';
            else if (g.dy > 0) axisRef.current = 'vertical';
          }
          if (axisRef.current === 'horizontal') dragX.setValue(g.dx);
          else if (axisRef.current === 'vertical') dragY.setValue(Math.max(0, g.dy));
        },
        onPanResponderRelease: (_e, g) => {
          const committed =
            (axisRef.current === 'horizontal' &&
              (Math.abs(g.dx) > DISMISS_DISTANCE || Math.abs(g.vx) > DISMISS_VELOCITY)) ||
            (axisRef.current === 'vertical' &&
              (g.dy > DISMISS_DISTANCE || g.vy > DISMISS_VELOCITY));
          reset();
          if (committed) close();
        },
        onPanResponderTerminate: reset,
      });
    }, [claimSwipes, close, dragX, dragY]);

    const chevrons = useMemo(() => ({
      leftOpacity: dragX.interpolate({ inputRange: [-DISMISS_DISTANCE, -20, 0], outputRange: [1, 0.4, 0], extrapolate: 'clamp' }),
      leftTransX: dragX.interpolate({ inputRange: [-DISMISS_DISTANCE, 0], outputRange: [0, 68], extrapolate: 'clamp' }),
      rightOpacity: dragX.interpolate({ inputRange: [0, 20, DISMISS_DISTANCE], outputRange: [0, 0.4, 1], extrapolate: 'clamp' }),
      rightTransX: dragX.interpolate({ inputRange: [0, DISMISS_DISTANCE], outputRange: [-68, 0], extrapolate: 'clamp' }),
      downOpacity: dragY.interpolate({ inputRange: [0, 20, DISMISS_DISTANCE], outputRange: [0, 0.4, 1], extrapolate: 'clamp' }),
      downTransY: dragY.interpolate({ inputRange: [0, DISMISS_DISTANCE], outputRange: [-68, 0], extrapolate: 'clamp' }),
    }), [dragX, dragY]);

    return (
      <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
        {/* Phase 1: dark gradient grows upward from the very bottom */}
        <Animated.View pointerEvents="none" style={[styles.gradientWrap, { height: gradientH }]}>
          {/* Soft fade at the leading (top) edge */}
          <LinearGradient
            colors={[colors.backgroundTransparent, colors.background]}
            style={styles.gradientEdge}
            pointerEvents="none"
          />
          {/* Solid fill behind the fade so the screen is fully covered */}
          <View style={styles.gradientSolid} />
        </Animated.View>

        {/* Phase 2: content fades in once the gradient covers the screen */}
        <Animated.View
          style={[StyleSheet.absoluteFill, { opacity: contentOpacity }]}
          {...panResponder.panHandlers}
        >
          {/* Drag left → ">" on the right */}
          <Animated.View pointerEvents="none" style={[styles.chevIcon, styles.chevIconRight, { opacity: chevrons.leftOpacity, transform: [{ translateX: chevrons.leftTransX }] }]}>
            <Chevron />
          </Animated.View>
          {/* Drag right → "<" on the left */}
          <Animated.View pointerEvents="none" style={[styles.chevIcon, styles.chevIconLeft, { opacity: chevrons.rightOpacity, transform: [{ translateX: chevrons.rightTransX }] }]}>
            <Chevron style={styles.chevFlipped} />
          </Animated.View>
          {/* Drag down → "v" at the top */}
          <Animated.View pointerEvents="none" style={[styles.chevIconTop, { opacity: chevrons.downOpacity, transform: [{ translateY: chevrons.downTransY }] }]}>
            <Chevron style={styles.chevDown} />
          </Animated.View>

          {children}
        </Animated.View>

        {outside}
      </View>
    );
  },
);

function Chevron({ style }: { style?: object }) {
  return (
    <View style={[styles.chev, style]}>
      <View style={[styles.chevStroke, styles.chevTop]} />
      <View style={[styles.chevStroke, styles.chevBot]} />
    </View>
  );
}

const styles = StyleSheet.create({
  gradientWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
  },
  gradientEdge: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 72,
  },
  gradientSolid: {
    position: 'absolute',
    top: 72,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.background,
  },
  chevIcon: {
    position: 'absolute',
    top: '45%',
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.cellRecessed,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chevIconLeft: { left: 8 },
  chevIconRight: { right: 8 },
  chevIconTop: {
    position: 'absolute',
    top: 24,
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.cellRecessed,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
  },
  chev: { width: 24, height: 24 },
  chevFlipped: { transform: [{ scaleX: -1 }] },
  chevDown: { transform: [{ rotate: '90deg' }] },
  chevStroke: {
    position: 'absolute',
    left: 4,
    width: 14,
    height: 3.5,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
  },
  chevTop: { top: 5.25, transform: [{ rotate: '-45deg' }] },
  chevBot: { top: 15.25, transform: [{ rotate: '45deg' }] },
});
