import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { AnswerKeyboard } from '../AnswerKeyboard';
import { NumberKeyboard } from '../NumberKeyboard';
import { colors, type as typeTokens } from '../../theme/tokens';

/** Distance from the answer sheet's top lip down to the activation-lights
 *  strip while the sheet is up — the strip lands right under the typed
 *  answer, underlining it as the time drains. */
export const LIGHTS_SHEET_OFFSET = 50;

/** Rounded top corners on the answer sheet — the same slid-up-from-below
 *  treatment as the judgement tray's tab. */
const SHEET_RADIUS = 18;

/** The sheet shares the clue card's and score bugs' 2% side insets, so
 *  every broad surface in the game sits on the same horizontal rails. */
export const SHEET_WIDTH_PCT = 0.96;

export interface ClueAnswerSheetProps {
  clueId: number;
  answer: string;
  onAnswerChange: (text: string) => void;
  keyboardType: 'text' | 'number';
  inputPrefix: string;
  placeholder: string;
  caretColor?: string | undefined;
  caretPosition: 'start' | 'end';
  maxInputValue?: number | undefined;
  onMaxWager?: (() => void) | undefined;
  isFinalRound: boolean;
  measuredPanelHeight: number | null;
  minSheetHeight: number;
  keyboardBottomInset: number;
  sheetOpacity: Animated.Value;
  panelRise: Animated.AnimatedInterpolation<number>;
  kbDrag: Animated.Value;
  answerOpacity: Animated.Value;
  dragFade: Animated.AnimatedInterpolation<number>;
  onSheetLayout: (event: LayoutChangeEvent) => void;
}

/**
 * Floating bottom answer/wager console for `ClueScreen`.
 *
 * Gesture ownership (swipe-down-to-lock, skip, summon) and all slide/drag
 * `Animated.Value`s stay in `ClueScreen`'s single screen-level `PanResponder`
 * so gestures never fight and the clue rise stays locked to the sheet slide.
 */
export function ClueAnswerSheet({
  clueId,
  answer,
  onAnswerChange,
  keyboardType,
  inputPrefix,
  placeholder,
  caretColor,
  caretPosition,
  maxInputValue,
  onMaxWager,
  isFinalRound,
  measuredPanelHeight,
  minSheetHeight,
  keyboardBottomInset,
  sheetOpacity,
  panelRise,
  kbDrag,
  answerOpacity,
  dragFade,
  onSheetLayout,
}: ClueAnswerSheetProps) {
  // Players typing a regular clue can flip between letters and the number
  // pad via the 123 / ABC key; keep that choice local so toggling swaps
  // decks without closing the sheet or disturbing the typed answer.
  const [activeKeyboardType, setActiveKeyboardType] = useState<'text' | 'number'>(keyboardType);

  useEffect(() => {
    setActiveKeyboardType(keyboardType);
  }, [clueId, keyboardType]);

  // Hard on/off caret blink next to the typed answer, broadcast style.
  const caretBlink = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    caretBlink.setValue(1);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(caretBlink, { toValue: 0, duration: 40, delay: 520, useNativeDriver: true }),
        Animated.timing(caretBlink, { toValue: 1, duration: 40, delay: 520, useNativeDriver: true }),
      ]),
    );
    requestAnimationFrame(() => loop.start());
    return () => loop.stop();
  }, [caretBlink]);

  const inputRef = useRef({ answer, onAnswerChange, keyboardType, maxInputValue });
  inputRef.current = { answer, onAnswerChange, keyboardType, maxInputValue };

  // Stable key callbacks (latest-ref pattern), so the memoized AnswerKeyboard's
  // 30 keys never re-render while typing.
  const insertChar = useCallback((ch: string) => {
    const s = inputRef.current;
    let next = (s.answer ?? '') + ch;
    // For number fields: strip leading zeros and clamp to max value.
    if (s.keyboardType === 'number') {
      next = next.replace(/^0+/, '');
      if (s.maxInputValue != null && next.length > 0) {
        const n = parseInt(next, 10);
        if (Number.isFinite(n) && n > s.maxInputValue) {
          next = String(Math.max(0, s.maxInputValue));
        }
      }
    }
    s.onAnswerChange(next);
  }, []);

  const backspaceChar = useCallback(() => {
    const s = inputRef.current;
    s.onAnswerChange((s.answer ?? '').slice(0, -1));
  }, []);

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[
        styles.sheetWrap,
        { bottom: -keyboardBottomInset },
        {
          opacity:
            measuredPanelHeight == null
              ? 0
              : sheetOpacity,
        },
        { transform: [{ translateY: Animated.add(panelRise, kbDrag) }] },
      ]}
    >
      <View
        style={[
          styles.sheet,
          isFinalRound && styles.sheetFinal,
          { minHeight: minSheetHeight },
        ]}
        onLayout={onSheetLayout}
      >
        <Pressable onPress={() => {}} style={styles.sheetInner}>
          <Animated.View style={[styles.answerZone, { opacity: Animated.multiply(answerOpacity, dragFade) }]}>
            {caretPosition === 'start' && (
              <Animated.View
                style={[
                  styles.caret,
                  caretColor ? { backgroundColor: caretColor } : undefined,
                  { opacity: caretBlink },
                ]}
              />
            )}
            <Text
              style={[
                styles.answerLine,
                !answer && styles.answerPlaceholder,
              ]}
              numberOfLines={1}
              allowFontScaling={false}
            >
              {answer ? `${inputPrefix}${answer}` : placeholder}
            </Text>
            {caretPosition === 'end' && (
              <Animated.View
                style={[
                  styles.caret,
                  caretColor ? { backgroundColor: caretColor } : undefined,
                  { opacity: caretBlink },
                ]}
              />
            )}
          </Animated.View>
          <View style={styles.keyDeck}>
            <View style={styles.keyDeckInner}>
              {activeKeyboardType === 'number' ? (
                <NumberKeyboard
                  onInsert={insertChar}
                  onBackspace={backspaceChar}
                  final={isFinalRound}
                  {...(keyboardType === 'text' ? { onLetters: () => setActiveKeyboardType('text') } : {})}
                  {...(onMaxWager ? { onMaxWager } : {})}
                />
              ) : (
                <AnswerKeyboard
                  onInsert={insertChar}
                  onBackspace={backspaceChar}
                  onNumbers={() => setActiveKeyboardType('number')}
                  final={isFinalRound}
                />
              )}
            </View>
          </View>
        </Pressable>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  answerPlaceholder: {
    color: 'rgba(255,255,255,0.35)',
  },
  // Full-width carrier for the slide animation; the sheet centers inside
  // it and touches beside the sheet fall through.
  sheetWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
  },
  // One surface in the judgement tray's recessed blue — the slid-up-from-
  // below layer of the design language. Sits on the card's horizontal
  // rails, at least SHEET_MIN_HEIGHT_PCT of the screen tall (set inline),
  // growing if the keys need more room.
  sheet: {
    width: `${SHEET_WIDTH_PCT * 100}%`,
    backgroundColor: colors.cellRecessed,
    borderTopLeftRadius: SHEET_RADIUS,
    borderTopRightRadius: SHEET_RADIUS,
    overflow: 'hidden',
  },
  // Final Wager: the sheet trades its recessed navy for the round's
  // recessed charcoal, matching the score bugs and judging tabs.
  sheetFinal: {
    backgroundColor: colors.cellFinalRecessed,
  },
  sheetInner: {
    flex: 1,
  },
  // The typed answer sits at the top of the sheet; the lights strip rides
  // up to underline it (the bottom padding is that strip's landing band).
  answerZone: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingTop: 8,
    paddingBottom: LIGHTS_SHEET_OFFSET - 30,
    paddingHorizontal: 24,
  },
  answerLine: {
    flexShrink: 1,
    fontFamily: typeTokens.ui500,
    fontSize: 24,
    letterSpacing: 1.5,
    color: colors.categoryText,
  },
  // Gold caret — the score widget's value color, blinking where the next
  // character lands.
  caret: {
    width: 3,
    height: 26,
    borderRadius: 1.5,
    backgroundColor: colors.gold,
  },
  // The deck takes all the height left under the answer; the keyboard's
  // rows stretch to share it, so a taller sheet means bigger keys.
  keyDeck: {
    flex: 1,
    alignItems: 'center',
    paddingBottom: 12,
    paddingHorizontal: 12,
  },
  keyDeckInner: {
    flex: 1,
    width: '100%',
    maxWidth: 880,
  },
});
