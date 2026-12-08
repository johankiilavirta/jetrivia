import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type ComponentRef,
  type RefObject,
} from 'react';
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import type { ActiveClue } from '../../../engine/types';
import { sanitizeText } from '../../../engine/sanitizeText';
import type { CellRect } from '../BoardCell';
import { colors, shadow, type as typeTokens } from '../../theme/tokens';
import { clueLineHeight, REVEAL_ANSWER_GAP } from '../../screens/clueTextFit';
import { useClueTextFit } from '../../screens/useClueTextFit';
import { splitPresenterClueText } from '../../screens/cluePresenter';

/** Most of the card's bottom padding remains usable by the answer reveal.
 *  Keep a few pixels of safety inside the clipped card edge. */
const CARD_VERTICAL_PADDING = 28;
const REVEAL_BOTTOM_ALLOWANCE = CARD_VERTICAL_PADDING - 4;

export interface ClueCardBodyProps {
  clue: ActiveClue;
  isFinalRound: boolean;
  isFinalWagerPhase: boolean;
  contentVisible: boolean;
  reveal: { correctAnswer: string } | undefined;
  headerFade: Animated.AnimatedInterpolation<number>;
  clueRise: Animated.AnimatedInterpolation<number>;
  clueScale: Animated.AnimatedInterpolation<number>;
  clueTextOpacity: Animated.Value | undefined;
  onPress: (() => void) | undefined;
  rootRef: RefObject<ComponentRef<typeof View> | null>;
  onClueTextLayout: ((rect: CellRect) => void) | undefined;
}

/**
 * Renders the clue card interior: category/value header, hidden measurement
 * passes for auto-fitting clue text, presenter split banner, clue copy, and
 * animated gold answer reveal.
 */
export function ClueCardBody({
  clue,
  isFinalRound,
  isFinalWagerPhase,
  contentVisible,
  reveal,
  headerFade,
  clueRise,
  clueScale,
  clueTextOpacity,
  onPress,
  rootRef,
  onClueTextLayout,
}: ClueCardBodyProps) {
  const clueTextRef = useRef<ComponentRef<typeof Text>>(null);

  const presentedClue = useMemo(
    () => splitPresenterClueText(sanitizeText(clue.text)),
    [clue.text],
  );
  const displayedClueText = presentedClue.clueText.toUpperCase();

  const {
    fitKey,
    clueFontSize,
    clueFitReady,
    handleBodyLayout,
    handleAnswerMeasureLayout,
    handleClueTextLines,
    recordClueWebLayout,
  } = useClueTextFit({
    clueId: clue.id,
    isFinalWagerPhase,
    revealBottomAllowance: REVEAL_BOTTOM_ALLOWANCE,
  });

  const handleClueTextLayout = useCallback((event: LayoutChangeEvent) => {
    recordClueWebLayout(event);
    if (!onClueTextLayout) return;
    requestAnimationFrame(() => {
      rootRef.current?.measureInWindow((rootX, rootY) => {
        clueTextRef.current?.measureInWindow((x, y, textWidth, textHeight) => {
          onClueTextLayout({
            x: x - rootX,
            y: y - rootY,
            width: textWidth,
            height: textHeight,
          });
        });
      });
    });
  }, [onClueTextLayout, recordClueWebLayout, rootRef]);

  const revealAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (reveal) {
      Animated.sequence([
        Animated.delay(220), // wait for keyboard to fully slide down
        Animated.timing(revealAnim, {
          toValue: 1,
          duration: 250,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]).start();
    } else {
      revealAnim.setValue(0);
    }
  }, [reveal, revealAnim]);

  const { revealOpacity, answerSlide } = useMemo(
    () => ({
      revealOpacity: revealAnim.interpolate({
        inputRange: [0, 1],
        outputRange: [0, 1],
      }),
      answerSlide: revealAnim.interpolate({
        inputRange: [0, 1],
        outputRange: [24, 0],
      }),
    }),
    [revealAnim],
  );

  return (
    <Pressable
      style={[
        styles.card,
        isFinalRound && { backgroundColor: 'transparent', paddingHorizontal: 0 },
      ]}
      onPress={onPress}
    >
      {/* The FJ card zeroes its horizontal padding, so its header carries
          its own during the wager phase. */}
      <Animated.View
        style={[
          styles.header,
          isFinalWagerPhase && styles.headerFinalWager,
          { opacity: contentVisible ? headerFade : 0 },
        ]}
      >
        <View style={styles.categoryWrap}>
          <Text
            style={styles.category}
            numberOfLines={2}
            adjustsFontSizeToFit
            minimumFontScale={0.55}
            allowFontScaling={false}
          >
            {sanitizeText(clue.category).toUpperCase()}
          </Text>
        </View>
        <Text style={styles.value} numberOfLines={1} allowFontScaling={false}>
          {clue.value ? `$${clue.value}` : ''}
        </Text>
      </Animated.View>

      <View style={styles.body} onLayout={handleBodyLayout}>
        {!isFinalWagerPhase && (
          <>
            <View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={styles.answerMeasure}
            >
              <Text
                style={styles.revealAnswer}
                allowFontScaling={false}
                onLayout={handleAnswerMeasureLayout}
              >
                {sanitizeText(clue.answer).toUpperCase()}
              </Text>
            </View>
            <View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={styles.clueMeasure}
            >
              <Text
                key={`measure:${fitKey}:${clueFontSize}`}
                style={[
                  styles.clueText,
                  { fontSize: clueFontSize, lineHeight: clueLineHeight(clueFontSize) },
                ]}
                allowFontScaling={false}
                onTextLayout={handleClueTextLines}
              >
                {displayedClueText}
              </Text>
            </View>
          </>
        )}
        <Animated.View
          style={{
            transform: [{ translateY: clueRise }, { scale: clueScale }],
            alignItems: 'center',
            position: 'relative',
            opacity: contentVisible && (Platform.OS === 'web' || clueFitReady)
              ? (clueTextOpacity ?? 1)
              : 0,
          }}
        >
          {presentedClue.presenter && (
            <View style={styles.presenterWrap}>
              <Text
                style={[
                  styles.presenterText,
                  {
                    fontSize: clueFontSize,
                    lineHeight: clueLineHeight(clueFontSize),
                  },
                ]}
                numberOfLines={2}
                adjustsFontSizeToFit
                minimumFontScale={0.7}
                allowFontScaling={false}
              >
                {presentedClue.presenter.toUpperCase()} PRESENTS CLUE
              </Text>
            </View>
          )}
          <Text
            key={`${fitKey}:${clueFontSize}`}
            ref={clueTextRef}
            style={[
              styles.clueText,
              isFinalWagerPhase
                ? styles.wagerCategoryText
                : { fontSize: clueFontSize, lineHeight: clueLineHeight(clueFontSize) },
            ]}
            allowFontScaling={false}
            onLayout={handleClueTextLayout}
          >
            {displayedClueText}
          </Text>

          {/* The reveal: correct answer in gold under the clue text. */}
          {reveal && (
            <Animated.View
              style={[
                styles.revealWrap,
                {
                  position: 'absolute',
                  top: '100%',
                  left: -400,
                  right: -400,
                  opacity: revealOpacity,
                  transform: [{ translateY: answerSlide }],
                },
              ]}
            >
              <Text style={styles.revealAnswer} allowFontScaling={false}>
                {sanitizeText(reveal.correctAnswer).toUpperCase()}
              </Text>
            </Animated.View>
          )}
        </Animated.View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flex: 1,
    backgroundColor: colors.cell,
    paddingHorizontal: 36,
    paddingVertical: CARD_VERTICAL_PADDING,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
  },
  headerFinalWager: {
    paddingHorizontal: 36,
  },
  categoryWrap: {
    flex: 1,
    justifyContent: 'center',
  },
  category: {
    fontFamily: typeTokens.board,
    fontSize: 20,
    color: colors.categoryText,
    transform: [{ scaleX: 0.85 }],
  },
  value: {
    fontFamily: typeTokens.board,
    fontSize: 20,
    color: colors.gold,
    transform: [{ scaleX: 0.85 }],
    textShadowColor: shadow.valueText.textShadowColor,
    textShadowOffset: shadow.valueText.textShadowOffset,
    textShadowRadius: shadow.valueText.textShadowRadius,
  },
  body: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  answerMeasure: {
    position: 'absolute',
    left: 12,
    right: 12,
    opacity: 0,
    alignItems: 'center',
  },
  clueMeasure: {
    position: 'absolute',
    left: 12,
    right: 12,
    opacity: 0,
    alignItems: 'center',
  },
  presenterWrap: {
    position: 'absolute',
    bottom: '100%',
    left: -400,
    right: -400,
    marginBottom: 2,
    alignItems: 'center',
  },
  presenterText: {
    maxWidth: '80%',
    fontFamily: typeTokens.ui500,
    letterSpacing: 0.5,
    color: colors.categoryText,
    opacity: 0.68,
    textAlign: 'center',
  },
  clueText: {
    fontFamily: typeTokens.ui500,
    fontSize: 26,
    lineHeight: 38,
    letterSpacing: 0.5,
    color: colors.categoryText,
    textAlign: 'center',
    // Cap the measure on wide screens — a wall-to-wall single line reads
    // worse than a centered two-liner.
    maxWidth: 880,
    textShadowColor: shadow.valueText.textShadowColor,
    textShadowOffset: shadow.valueText.textShadowOffset,
    textShadowRadius: shadow.valueText.textShadowRadius,
  },
  wagerCategoryText: {
    fontSize: 40,
    lineHeight: 50,
  },
  revealWrap: {
    marginTop: REVEAL_ANSWER_GAP,
    alignItems: 'center',
    gap: 10,
  },
  revealAnswer: {
    fontFamily: typeTokens.board,
    fontSize: 30,
    color: colors.gold,
    transform: [{ scaleX: 0.85 }],
    textAlign: 'center',
    textShadowColor: shadow.valueText.textShadowColor,
    textShadowOffset: shadow.valueText.textShadowOffset,
    textShadowRadius: shadow.valueText.textShadowRadius,
  },
});
