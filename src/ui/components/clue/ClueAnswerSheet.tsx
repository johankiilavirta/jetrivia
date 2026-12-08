import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Animated, Platform, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { AnswerKeyboard } from '../AnswerKeyboard';
import { NumberKeyboard } from '../NumberKeyboard';
import { colors, type as typeTokens } from '../../theme/tokens';
import { LIGHTS_SHEET_OFFSET, SHEET_WIDTH_PCT } from './layout';

const SHEET_RADIUS = 18;
const WEB_CARET_STYLE_ID = 'je-caret-blink-keyframes';

let webCaretStyleInjected = false;
function ensureWebCaretKeyframes(): void {
  if (webCaretStyleInjected || Platform.OS !== 'web' || typeof document === 'undefined') return;
  webCaretStyleInjected = true;
  if (document.getElementById(WEB_CARET_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = WEB_CARET_STYLE_ID;
  style.textContent =
    '@keyframes jeCaretBlink { 0%, 46% { opacity: 1; } 50%, 96% { opacity: 0; } 100% { opacity: 1; } }';
  document.head.appendChild(style);
}

const WEB_CARET_ANIMATION_STYLE = Platform.OS === 'web'
  ? ({ animation: 'jeCaretBlink 1120ms linear infinite' } as unknown as object)
  : undefined;

export interface ClueAnswerSheetProps {
  answer: string;
  onAnswerChange: (text: string) => void;
  keyboardType: 'text' | 'number';
  activeKeyboardType: 'text' | 'number';
  onKeyboardTypeChange: (type: 'text' | 'number') => void;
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
 * The answer/wager sheet. Its gestures and animated values live in ClueScreen's
 * single screen-level PanResponder, so gestures never fight and the clue's rise
 * stays locked to the sheet's slide.
 */
export function ClueAnswerSheet({
  answer,
  onAnswerChange,
  keyboardType,
  activeKeyboardType,
  onKeyboardTypeChange,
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
  const isWeb = Platform.OS === 'web';
  const caretBlink = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (isWeb) {
      ensureWebCaretKeyframes();
      return;
    }
    caretBlink.setValue(1);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(caretBlink, { toValue: 0, duration: 40, delay: 520, useNativeDriver: true }),
        Animated.timing(caretBlink, { toValue: 1, duration: 40, delay: 520, useNativeDriver: true }),
      ]),
    );
    const frame = requestAnimationFrame(() => loop.start());
    return () => {
      cancelAnimationFrame(frame);
      loop.stop();
    };
  }, [caretBlink, isWeb]);

  const inputRef = useRef({ answer, onAnswerChange, keyboardType, maxInputValue });
  inputRef.current = { answer, onAnswerChange, keyboardType, maxInputValue };

  const sheetTranslateY = useMemo(() => Animated.add(panelRise, kbDrag), [kbDrag, panelRise]);
  const answerZoneOpacity = useMemo(
    () => Animated.multiply(answerOpacity, dragFade),
    [answerOpacity, dragFade],
  );

  const showLetters = useCallback(() => onKeyboardTypeChange('text'), [onKeyboardTypeChange]);
  const showNumbers = useCallback(() => onKeyboardTypeChange('number'), [onKeyboardTypeChange]);

  const insertChar = useCallback((ch: string) => {
    const s = inputRef.current;
    let next = (s.answer ?? '') + ch;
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
        { transform: [{ translateY: sheetTranslateY }] },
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
          <Animated.View style={[styles.answerZone, { opacity: answerZoneOpacity }]}>
            {caretPosition === 'start' && (
              <Animated.View
                style={[
                  styles.caret,
                  caretColor ? { backgroundColor: caretColor } : undefined,
                  isWeb ? WEB_CARET_ANIMATION_STYLE : { opacity: caretBlink },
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
                  isWeb ? WEB_CARET_ANIMATION_STYLE : { opacity: caretBlink },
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
                  {...(keyboardType === 'text' ? { onLetters: showLetters } : {})}
                  {...(onMaxWager ? { onMaxWager } : {})}
                />
              ) : (
                <AnswerKeyboard
                  onInsert={insertChar}
                  onBackspace={backspaceChar}
                  onNumbers={showNumbers}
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
  sheetWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
  },
  sheet: {
    width: `${SHEET_WIDTH_PCT * 100}%`,
    backgroundColor: colors.cellRecessed,
    borderTopLeftRadius: SHEET_RADIUS,
    borderTopRightRadius: SHEET_RADIUS,
    overflow: 'hidden',
  },
  sheetFinal: {
    backgroundColor: colors.cellFinalRecessed,
  },
  sheetInner: {
    flex: 1,
  },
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
  caret: {
    width: 3,
    height: 26,
    borderRadius: 1.5,
    backgroundColor: colors.gold,
  },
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
