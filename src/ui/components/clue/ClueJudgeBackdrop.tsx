import { useCallback, useMemo, useRef } from 'react';
import { Animated, PanResponder, StyleSheet, Text } from 'react-native';
import { colors, shadow, type as typeTokens } from '../../theme/tokens';

/** Horizontal drag (px) past which a release commits the judgement. */
const SWIPE_THRESHOLD = 110;
/** Horizontal velocity (px/ms) that commits even below SWIPE_THRESHOLD. */
const SWIPE_VELOCITY = 0.5;
/** How long the CORRECT/WRONG verdict color holds before committing. */
const VERDICT_HOLD_MS = 500;

export interface ClueJudgeGestureOptions {
  enabled: boolean;
  onJudge: ((correct: boolean) => void) | undefined;
  screenWidth: number;
}

export interface ClueJudgeGesture {
  pan: Animated.Value;
  panHandlers: ReturnType<typeof PanResponder.create>['panHandlers'] | null;
  correctOpacity: Animated.AnimatedInterpolation<number>;
  incorrectOpacity: Animated.AnimatedInterpolation<number>;
}

/**
 * Owns horizontal swipe-to-judge on the clue card: dragging right reveals
 * CORRECT (green), dragging left reveals WRONG (red), and committing holds
 * the verdict color for `VERDICT_HOLD_MS` before invoking `onJudge`.
 */
export function useClueJudgeGesture({
  enabled,
  onJudge,
  screenWidth,
}: ClueJudgeGestureOptions): ClueJudgeGesture {
  const pan = useRef(new Animated.Value(0)).current;
  const judgeActive = enabled && !!onJudge;

  const commitJudge = useCallback((correct: boolean) => {
    if (!onJudge) return;
    const snapBack = () =>
      Animated.spring(pan, { toValue: 0, useNativeDriver: false }).start();
    Animated.sequence([
      Animated.timing(pan, {
        toValue: correct ? screenWidth : -screenWidth,
        duration: 160,
        useNativeDriver: false,
      }),
      Animated.delay(VERDICT_HOLD_MS),
    ]).start(() => {
      onJudge(correct);
      if (!correct) snapBack();
    });
  }, [onJudge, pan, screenWidth]);

  const panResponder = useMemo(() => {
    if (!judgeActive || !onJudge) return null;
    const snapBack = () =>
      Animated.spring(pan, { toValue: 0, useNativeDriver: false }).start();

    return PanResponder.create({
      // Claim the gesture only for clearly horizontal drags, so plain taps
      // still reach the Pressable underneath.
      onMoveShouldSetPanResponder: (_e, g) =>
        Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
      onPanResponderMove: Animated.event([null, { dx: pan }], {
        useNativeDriver: false,
      }),
      onPanResponderRelease: (_e, g) => {
        if (
          Math.abs(g.dx) > SWIPE_THRESHOLD ||
          (Math.abs(g.dx) > 50 && Math.abs(g.vx) > SWIPE_VELOCITY)
        ) {
          commitJudge(g.dx > 0);
        } else {
          snapBack();
        }
      },
      onPanResponderTerminate: snapBack,
    });
  }, [commitJudge, judgeActive, onJudge, pan]);

  const { correctOpacity, incorrectOpacity } = useMemo(
    () => ({
      correctOpacity: pan.interpolate({
        inputRange: [0, SWIPE_THRESHOLD],
        outputRange: [0, 1],
        extrapolate: 'clamp',
      }),
      incorrectOpacity: pan.interpolate({
        inputRange: [-SWIPE_THRESHOLD, 0],
        outputRange: [1, 0],
        extrapolate: 'clamp',
      }),
    }),
    [pan],
  );

  return {
    pan,
    panHandlers: panResponder ? panResponder.panHandlers : null,
    correctOpacity,
    incorrectOpacity,
  };
}

/** Verdict background layers revealed behind the clue card during a judge swipe. */
export function ClueJudgeBackdrop({
  correctOpacity,
  incorrectOpacity,
}: {
  correctOpacity: Animated.AnimatedInterpolation<number>;
  incorrectOpacity: Animated.AnimatedInterpolation<number>;
}) {
  return (
    <>
      <Animated.View
        style={[StyleSheet.absoluteFill, styles.bgCorrect, { opacity: correctOpacity }]}
      >
        <Text style={styles.verdictText} allowFontScaling={false}>
          CORRECT
        </Text>
      </Animated.View>
      <Animated.View
        style={[StyleSheet.absoluteFill, styles.bgIncorrect, { opacity: incorrectOpacity }]}
      >
        <Text style={styles.verdictText} allowFontScaling={false}>
          WRONG
        </Text>
      </Animated.View>
    </>
  );
}

const styles = StyleSheet.create({
  bgCorrect: {
    backgroundColor: colors.judgeCorrect,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bgIncorrect: {
    backgroundColor: colors.judgeIncorrect,
    alignItems: 'center',
    justifyContent: 'center',
  },
  verdictText: {
    fontFamily: typeTokens.board,
    fontSize: 54,
    color: '#FFFFFF',
    transform: [{ scaleX: 0.85 }],
    textShadowColor: shadow.valueText.textShadowColor,
    textShadowOffset: shadow.valueText.textShadowOffset,
    textShadowRadius: shadow.valueText.textShadowRadius,
  },
});
