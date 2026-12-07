import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';
import { colors, radius, type as typeTokens } from '../theme/tokens';

interface PlayerScoreBlockProps {
  name: string;
  score: number;
  /** Whether it is this player's turn to pick (renders the blue outline). */
  activeTurn: boolean;
  /** Whether this player has disconnected. */
  disconnected?: boolean;
  /** Small recovery marker rendered in the lower-left corner. */
  promoting?: boolean;
  /** Preformatted current-clue reaction time. */
  reactionTimeLabel?: string | undefined;
  /** Fade the preloaded reaction time into view. */
  showReactionTime?: boolean;
  /** Whether to animate score changes. */
  animationsEnabled?: boolean;
  /** Whether to hide the score and display '?' instead. */
  hideScore?: boolean;
  /** Final Wager: swap the cell navy for the round's charcoal. */
  finalWager?: boolean;
}

function formatScore(score: number): string {
  const abs = Math.abs(score).toLocaleString('en-US');
  return score < 0 ? `-$${abs}` : `$${abs}`;
}

export function PlayerScoreBlock({ name, score, activeTurn, disconnected, promoting, reactionTimeLabel, showReactionTime = false, animationsEnabled = true, hideScore = false, finalWager = false }: PlayerScoreBlockProps) {
  const [displayedScore, setDisplayedScore] = useState(score);
  const [animDiff, setAnimDiff] = useState<number | null>(null);
  const [displayedReactionTime, setDisplayedReactionTime] = useState(reactionTimeLabel ?? '');
  
  // Animation drivers
  const animVal = useRef(new Animated.Value(0)).current;        // diff tag continuous timeline (0 -> 1)
  const scoreScaleVal = useRef(new Animated.Value(1)).current;  // main score text scale pulse
  const borderFlashVal = useRef(new Animated.Value(0)).current; // block border glow overlay
  const reactionOpacity = useRef(new Animated.Value(0)).current;
  const reactionVisibleRef = useRef(false);
  
  const prevScoreRef = useRef(score);

  useEffect(() => {
    if (showReactionTime && reactionTimeLabel) {
      setDisplayedReactionTime(reactionTimeLabel);
      if (reactionVisibleRef.current) return;
      reactionVisibleRef.current = true;
      reactionOpacity.stopAnimation();
      reactionOpacity.setValue(0);
      const frame = requestAnimationFrame(() => {
        Animated.timing(reactionOpacity, {
          // Soft tonal highlight inside the navy block so timing reads cleanly
          // without competing with the player name or score.
          toValue: 0.42,
          duration: 180,
          easing: Easing.out(Easing.ease),
          useNativeDriver: true,
        }).start();
      });
      return () => cancelAnimationFrame(frame);
    }

    reactionVisibleRef.current = false;
    reactionOpacity.stopAnimation();
    Animated.timing(reactionOpacity, {
      toValue: 0,
      duration: 140,
      easing: Easing.in(Easing.ease),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) setDisplayedReactionTime(reactionTimeLabel ?? '');
    });
  }, [reactionOpacity, reactionTimeLabel, showReactionTime]);

  useEffect(() => {
    const prevScore = prevScoreRef.current;
    if (score !== prevScore) {
      prevScoreRef.current = score;
      
      if (!animationsEnabled) {
        setDisplayedScore(score);
        return;
      }

      const diff = score - prevScore;
      setAnimDiff(diff);
      
      // Reset drivers
      animVal.setValue(0);
      scoreScaleVal.setValue(1);
      borderFlashVal.setValue(0);

      // 1. Tag continuous float-up and fade-out timeline
      Animated.timing(animVal, {
        toValue: 1,
        duration: 1000, // 1.0s continuous motion
        easing: Easing.linear,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) {
          setAnimDiff(null);
        }
      });

      // 2. Block colored flash overlay
      Animated.timing(borderFlashVal, {
        toValue: 1,
        duration: 600,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }).start();

      // 3. Delayed score value change + text scale pulse
      const timer = setTimeout(() => {
        setDisplayedScore(score);
        
        Animated.sequence([
          Animated.timing(scoreScaleVal, {
            toValue: 1.25,
            duration: 100,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.spring(scoreScaleVal, {
            toValue: 1,
            friction: 5,
            tension: 100,
            useNativeDriver: true,
          }),
        ]).start();
      }, 150);

      return () => clearTimeout(timer);
    }
  }, [score, animVal, scoreScaleVal, borderFlashVal, animationsEnabled]);

  const diffOpacity = animVal.interpolate({
    inputRange: [0, 0.1, 0.82, 1], // stays fully visible longer, then fades out faster (over 18% of timeline)
    outputRange: [0, 1, 1, 0],
    extrapolate: 'clamp',
  });

  const diffScale = animVal.interpolate({
    inputRange: [0, 0.12, 0.22, 0.82, 1],
    outputRange: [0.5, 1.15, 1, 1, 0.8],
    extrapolate: 'clamp',
  });

  const diffTranslateY = animVal.interpolate({
    inputRange: [0, 0.12, 0.82, 1],
    outputRange: [8, 0, -8, -18], // reduced final drift height (from -26 to -18)
  });

  const diffTranslateX = animVal.interpolate({
    inputRange: [0, 0.12, 0.82, 1],
    outputRange: [-4, 0, 2.2, 5], // reduced final horizontal offset (from 6 to 5)
  });

  const diffRotate = animVal.interpolate({
    inputRange: [0, 0.12, 1],
    outputRange: ['0deg', animDiff && animDiff > 0 ? '-4deg' : '4deg', animDiff && animDiff > 0 ? '-6deg' : '6deg'],
  });

  const flashOpacity = borderFlashVal.interpolate({
    inputRange: [0, 0.15, 1],
    outputRange: [0, 0.45, 0],
  });

  return (
    <View style={[styles.block, finalWager && styles.blockFinal, activeTurn && styles.blockActive, disconnected && styles.blockDisconnected]}>
      {/* Background colored flash overlay */}
      {animDiff !== null && (
        <Animated.View
          style={[
            styles.flashOverlay,
            {
              opacity: flashOpacity,
              backgroundColor: animDiff > 0 ? '#2EB865' : '#E25550',
            },
          ]}
          pointerEvents="none"
        />
      )}

      <Text style={styles.name} numberOfLines={1} allowFontScaling={false}>
        {name.toUpperCase()}
      </Text>
      {promoting && !showReactionTime && (
        <Text style={styles.roleMarker} allowFontScaling={false}>P</Text>
      )}
      <Animated.Text
        style={[styles.reactionMarker, { opacity: reactionOpacity }]}
        allowFontScaling={false}
      >
        {displayedReactionTime}
      </Animated.Text>
      
      <View style={styles.scoreContainer}>
        <Animated.Text
          style={[
            styles.score,
            displayedScore < 0 && styles.scoreNegative,
            { transform: [{ scale: scoreScaleVal }] },
          ]}
          numberOfLines={1}
          allowFontScaling={false}
        >
          {hideScore ? '?' : formatScore(displayedScore)}
        </Animated.Text>
        
        {animDiff !== null && (
          <Animated.Text
            style={[
              styles.floatingDiff,
              animDiff > 0 ? styles.floatingDiffPositive : styles.floatingDiffNegative,
              {
                opacity: diffOpacity,
                transform: [
                  { translateY: diffTranslateY },
                  { translateX: diffTranslateX },
                  { scale: diffScale },
                  { rotate: diffRotate },
                ],
              },
            ]}
            allowFontScaling={false}
          >
            {animDiff > 0 ? `+$${animDiff}` : `-$${Math.abs(animDiff)}`}
          </Animated.Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  block: {
    position: 'relative',
    flex: 1,
    flexDirection: 'row',
    backgroundColor: colors.cell,
    borderRadius: radius,
    borderBottomWidth: 3,
    borderBottomColor: 'transparent',
    paddingVertical: 8,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    overflow: 'visible', // allows the floating tag to pop out of bounds
  },
  flashOverlay: {
    ...StyleSheet.absoluteFill,
    borderRadius: radius - 1,
  },
  blockActive: {
    borderBottomColor: colors.activeOutline,
  },
  blockFinal: {
    backgroundColor: colors.cellFinal,
  },
  blockDisconnected: {
    opacity: 0.35,
  },
  name: {
    fontFamily: typeTokens.ui500,
    fontSize: 13,
    letterSpacing: 1.5,
    color: colors.categoryText,
    opacity: 0.85,
  },
  roleMarker: {
    position: 'absolute',
    left: 5,
    bottom: 2,
    fontFamily: typeTokens.ui700,
    fontSize: 10,
    color: colors.goldBright,
    opacity: 0.28,
  },
  reactionMarker: {
    position: 'absolute',
    left: 5,
    bottom: 2,
    fontFamily: typeTokens.ui500,
    fontSize: 10,
    color: '#9EB2FF',
  },
  scoreContainer: {
    position: 'relative',
    overflow: 'visible',
  },
  score: {
    fontFamily: typeTokens.ui700,
    fontSize: 17,
    color: colors.gold,
  },
  scoreNegative: {
    color: '#D9534F',
  },
  floatingDiff: {
    position: 'absolute',
    top: -6,
    left: '100%',
    marginLeft: 2,
    width: 80,
    fontSize: 12,
    fontFamily: typeTokens.ui700,
    textShadowColor: 'rgba(0, 0, 0, 0.4)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  floatingDiffPositive: {
    color: '#2EB865',
  },
  floatingDiffNegative: {
    color: '#E25550',
  },
});
