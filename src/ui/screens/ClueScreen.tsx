import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
} from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import type { ActiveClue } from '../../engine/types';
import type { CellRect } from '../components/BoardCell';
import { ActivationLights, LIGHTS_REST_BOTTOM, LIGHTS_WIDTH_PCT } from '../components/ActivationLights';
import { ClueAnswerSheet } from '../components/clue/ClueAnswerSheet';
import { ClueCardBody } from '../components/clue/ClueCardBody';
import { ClueJudgeBackdrop, useClueJudgeGesture } from '../components/clue/ClueJudgeBackdrop';
import { useClueKeyboardShortcuts } from '../components/clue/useClueKeyboardShortcuts';
import { CARD_SIDE_INSET, LIGHTS_SHEET_OFFSET, SHEET_WIDTH_PCT } from '../components/clue/layout';
import { PLAYER_BAR_HEIGHT } from '../components/PlayerHeader';
import { colors } from '../theme/tokens';
import {
  shouldCommitSkip,
  SKIP_COMMIT_DISTANCE,
  verticalClueGesture,
  type VerticalClueGesture,
} from './clueGestures';

const LOCK_THRESHOLD_PX = 80;
const LOCK_VELOCITY_PX_PER_MS = 0.5;
const FLICK_PROJECTION_MS = 120;

const SHEET_MIN_HEIGHT_PCT = 0.3;

export const CARD_BOTTOM_MARGIN = 44;

export const CARD_H_PAD: `${number}%` = `${CARD_SIDE_INSET * 100}%`;

interface RevealInfo {
  correctAnswer: string;
}

interface ClueScreenProps {
  clue: ActiveClue;
  isFinalWagerPhase?: boolean;
  canBuzz?: boolean | undefined;
  showKeyboard?: boolean | undefined;
  prepareKeyboard?: boolean | undefined;
  contentVisible?: boolean | undefined;
  canJudge?: boolean | undefined;
  onBuzz?: (() => void) | undefined;
  onJudge?: ((correct: boolean) => void) | undefined;
  answer?: string | undefined;
  onAnswerChange?: ((text: string) => void) | undefined;
  onLockAnswer?: ((answer: string) => void) | undefined;
  onUnlockAnswer?: (() => void) | undefined;
  reveal?: RevealInfo | undefined;
  onSkip?: (() => void) | undefined;
  canPass?: boolean | undefined;
  onPass?: (() => void) | undefined;
  onDismiss?: (() => void) | undefined;
  lights?: { deadline: number; durationMs: number; flash: boolean } | null | undefined;
  keyboardType?: 'text' | 'number';
  onMaxWager?: (() => void) | undefined;
  maxInputValue?: number | undefined;
  inputPrefix?: string;
  placeholder?: string;
  keyboardBottomInset?: number;
  onCardLayout?: (rect: CellRect) => void;
  onClueTextLayout?: (rect: CellRect) => void;
  caretPosition?: 'start' | 'end';
  clueTextOpacity?: Animated.Value;
  caretColor?: string | undefined;
}

export function ClueScreen({
  clue,
  isFinalWagerPhase = false,
  canBuzz,
  showKeyboard,
  prepareKeyboard,
  contentVisible = true,
  canJudge,
  onBuzz,
  onJudge,
  answer,
  onAnswerChange,
  onLockAnswer,
  onUnlockAnswer,
  reveal,
  onSkip,
  canPass = false,
  onPass,
  onDismiss,
  lights,
  keyboardType = 'text',
  onMaxWager,
  maxInputValue,
  inputPrefix = '',
  placeholder = 'TYPE YOUR ANSWER',
  keyboardBottomInset = 0,
  onCardLayout,
  onClueTextLayout,
  caretPosition = 'end',
  clueTextOpacity,
  caretColor,
}: ClueScreenProps) {
  const isFinalRound = clue.id === -1;
  const [activeKeyboardType, setActiveKeyboardType] = useState<'text' | 'number'>(keyboardType);
  const { width, height } = useWindowDimensions();
  const rootRef = useRef<ComponentRef<typeof View>>(null);
  const skipDrag = useRef(new Animated.Value(0)).current;
  const skipDistanceRef = useRef(0);
  const verticalGestureRef = useRef<VerticalClueGesture>(null);

  useEffect(() => {
    setActiveKeyboardType(keyboardType);
  }, [clue.id, keyboardType]);

  // An empty keyboard can be dismissed temporarily and summoned again while
  // time remains. Only a swipe-down with typed text locks an answer.
  // `dismissed` resets whenever `showKeyboard` drops (lock, phase change,
  // timer expiry).
  const [dismissed, setDismissed] = useState(() => isFinalRound);
  useEffect(() => {
    if (!showKeyboard) setDismissed(isFinalRound);
  }, [showKeyboard, isFinalRound]);
  // The wager and answer phases share one mounted card (same sentinel clue
  // id), and for the last player to lock a wager `showKeyboard` never
  // drops across the transition — the wager keyboard would ride straight
  // into the answer screen, holding the category header at opacity 0.
  // Every final-wager phase starts with the keyboard put away instead.
  useEffect(() => {
    if (isFinalRound) setDismissed(true);
  }, [isFinalRound, isFinalWagerPhase]);

  const keyboardVisible = !!showKeyboard && !dismissed && !!onAnswerChange;
  useEffect(() => {
    if (!keyboardVisible) return;
    // Answering wins over skipping. If the keyboard appears while a skip is
    // being pulled (including through a hardware shortcut), invalidate the
    // gesture immediately so releasing cannot send a stale pass.
    verticalGestureRef.current = null;
    skipDistanceRef.current = 0;
    skipDrag.stopAnimation();
    skipDrag.setValue(0);
  }, [keyboardVisible, skipDrag]);
  const [kbMounted, setKbMounted] = useState(false);
  const minSheetHeight = Math.round(height * SHEET_MIN_HEIGHT_PCT) + keyboardBottomInset;
  const [measuredPanelHeight, setMeasuredPanelHeight] = useState<number | null>(null);
  const measuredPanelHeightRef = useRef<number | null>(null);
  const panelHeightFrozenRef = useRef(false);
  const measurementTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const panelHeight = Math.max(
    0,
    (measuredPanelHeight ?? minSheetHeight) - keyboardBottomInset,
  );
  const kb = useRef(new Animated.Value(0)).current;
  // Separate visual presentation from mounting. The keyboard is pre-mounted
  // offscreen during clue reading so it can measure early, but must remain
  // explicitly transparent until this player actually buzzes.
  const sheetOpacity = useRef(new Animated.Value(0)).current;
  const kbDrag = useRef(new Animated.Value(0)).current;
  const answerOpacity = useRef(new Animated.Value(0)).current;
  const dragFade = useMemo(() => kbDrag.interpolate({
    inputRange: [0, 50],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  }), [kbDrag]);

  const handleSheetLayout = useCallback((event: LayoutChangeEvent) => {
    if (panelHeightFrozenRef.current) return;
    measuredPanelHeightRef.current = event.nativeEvent.layout.height;
    if (measurementTimerRef.current) clearTimeout(measurementTimerRef.current);
    // Key rows can resolve over multiple layout passes in landscape. Wait
    // until the height has been quiet for two frames, then freeze that
    // value for the entire spring so its interpolation cannot rubberband.
    measurementTimerRef.current = setTimeout(() => {
      measurementTimerRef.current = null;
      panelHeightFrozenRef.current = true;
      setMeasuredPanelHeight(measuredPanelHeightRef.current);
    }, 34);
  }, []);

  useEffect(() => () => {
    if (measurementTimerRef.current) clearTimeout(measurementTimerRef.current);
  }, []);

  useEffect(() => {
    panelHeightFrozenRef.current = false;
    measuredPanelHeightRef.current = null;
    setMeasuredPanelHeight(null);
  }, [height, keyboardBottomInset]);

  useEffect(() => {
    if (keyboardVisible) {
      kbDrag.setValue(0);
      setKbMounted(true);
      // Mount once to learn the tray's real height before starting the
      // spring. Replacing the estimated interpolation mid-flight causes a
      // visible hitch, especially on wide landscape number keyboards.
      if (measuredPanelHeight == null) return;
      sheetOpacity.setValue(1);
      Animated.timing(answerOpacity, {
        toValue: 1,
        duration: 120,
        useNativeDriver: true,
      }).start();
      Animated.timing(kb, {
        toValue: 1,
        duration: 180,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    } else {
      if (prepareKeyboard && onAnswerChange) setKbMounted(true);
      Animated.timing(answerOpacity, {
        toValue: 0,
        duration: 150,
        useNativeDriver: true,
      }).start();

      // Interrupting this with a reopen calls back with finished: false,
      // so we never unmount mid-slide.
      Animated.timing(kb, {
        toValue: 0,
        duration: 180,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (!finished) return;
        sheetOpacity.setValue(0);
        if (!prepareKeyboard) setKbMounted(false);
      });
    }
  }, [
    answerOpacity,
    kb,
    kbDrag,
    keyboardVisible,
    measuredPanelHeight,
    onAnswerChange,
    prepareKeyboard,
    sheetOpacity,
  ]);

  // Memoize the derived animated graph so typing into the answer sheet never
  // rebuilds the interpolated nodes on every keystroke.
  const {
    panelRise,
    clueRise,
    clueScale,
    headerFade,
    lightsRise,
    lightsSqueeze,
  } = useMemo(() => {
    const rise = kb.interpolate({
      inputRange: [0, 1],
      outputRange: [panelHeight, 0],
    });
    // The sheet's offset from fully raised: its phase-driven slide plus any live
    // drag. Everything keyboard-driven keys off this rather than `kb`, so it also
    // follows a swipe-down, which matters on the Final Wager card, where
    // dismissing the keyboard keeps you on the same screen.
    const offset = Animated.add(rise, kbDrag);
    const stripWidth = Math.min(width * LIGHTS_WIDTH_PCT, 1460);
    const sheetWidth = width * SHEET_WIDTH_PCT;
    return {
      panelRise: rise,
      clueRise: offset.interpolate({
        inputRange: [0, panelHeight],
        outputRange: [-(panelHeight - CARD_BOTTOM_MARGIN - PLAYER_BAR_HEIGHT) / 2 - 14, 0],
        extrapolate: 'clamp',
      }),
      clueScale: offset.interpolate({
        inputRange: [0, panelHeight],
        outputRange: [0.9, 1],
        extrapolate: 'clamp',
      }),
      headerFade: offset.interpolate({
        inputRange: [0, panelHeight],
        outputRange: [0, 1],
        extrapolate: 'clamp',
      }),
      lightsRise: offset.interpolate({
        inputRange: [0, panelHeight],
        outputRange: [
          -(panelHeight - PLAYER_BAR_HEIGHT - LIGHTS_REST_BOTTOM - LIGHTS_SHEET_OFFSET),
          0,
        ],
        extrapolate: 'clamp',
      }),
      lightsSqueeze: offset.interpolate({
        inputRange: [0, panelHeight],
        outputRange: [(sheetWidth - 44) / stripWidth, 1],
        extrapolate: 'clamp',
      }),
    };
  }, [kb, kbDrag, panelHeight, width]);

  const judge = useClueJudgeGesture({
    enabled: !!canJudge,
    onJudge,
    screenWidth: width,
  });

  // One screen-level responder owns every vertical gesture. This ordering is
  // the important invariant: a visible keyboard always owns a downward drag;
  // with no keyboard, down pulls SKIP and up is the only swipe that can
  // summon/buzz/unlock. The outer UndoRedoSwipe remains horizontal-only.
  const screenPanResponder = useMemo(() => {
    const snapKeyboardBack = () =>
      Animated.spring(kbDrag, {
        toValue: 0,
        speed: 22,
        bounciness: 0,
        useNativeDriver: true,
      }).start();

    const snapSkipBack = () => {
      skipDistanceRef.current = 0;
      Animated.spring(skipDrag, {
        toValue: 0,
        speed: 14,
        bounciness: 4,
        useNativeDriver: true,
      }).start();
    };

    const finishDismiss = () => {
      Animated.timing(kbDrag, {
        toValue: panelHeight,
        duration: 160,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (!finished) return;
        // The finger-driven value has already carried the sheet entirely
        // offscreen. Unmount it there, then update game state; do not also
        // run the ordinary slide-out animation or spring the drag to zero.
        kb.setValue(0);
        kbDrag.setValue(0);
        answerOpacity.setValue(0);
        setKbMounted(false);
        const s = stateRef.current;
        if (s.onLockAnswer && s.answer) {
          s.onLockAnswer(s.answer);
        } else {
          s.setDismissed(true);
        }
      });
    };

    return PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => {
        const s = stateRef.current;
        return verticalClueGesture(g.dx, g.dy, {
          keyboardVisible: s.keyboardVisible,
          canSkip: s.canPass,
          canSummon: s.canBuzz || s.dismissed || !!s.onUnlockAnswer,
        }) != null;
      },
      onMoveShouldSetPanResponderCapture: (_e, g) => {
        const s = stateRef.current;
        return verticalClueGesture(g.dx, g.dy, {
          keyboardVisible: s.keyboardVisible,
          canSkip: s.canPass,
          canSummon: s.canBuzz || s.dismissed || !!s.onUnlockAnswer,
        }) != null;
      },
      onPanResponderGrant: () => {
        verticalGestureRef.current = null;
        skipDistanceRef.current = 0;
      },
      onPanResponderMove: (_e, g) => {
        const s = stateRef.current;
        if (verticalGestureRef.current == null) {
          verticalGestureRef.current = verticalClueGesture(g.dx, g.dy, {
            keyboardVisible: s.keyboardVisible,
            canSkip: s.canPass,
            canSummon: s.canBuzz || s.dismissed || !!s.onUnlockAnswer,
          });
        }

        if (verticalGestureRef.current === 'keyboard-dismiss') {
          kbDrag.setValue(Math.min(g.dy, panelHeight));
        } else if (verticalGestureRef.current === 'skip') {
          const distance = Math.max(0, g.dy);
          const resisted = distance <= SKIP_COMMIT_DISTANCE
            ? distance
            : SKIP_COMMIT_DISTANCE + (distance - SKIP_COMMIT_DISTANCE) * 0.12;
          skipDistanceRef.current = resisted;
          skipDrag.setValue(resisted);
        }
      },
      onPanResponderRelease: (_e, g) => {
        const gesture = verticalGestureRef.current;
        verticalGestureRef.current = null;
        if (gesture === 'keyboard-dismiss') {
          const projectedDistance = g.dy + Math.max(0, g.vy) * FLICK_PROJECTION_MS;
          if (g.dy > LOCK_THRESHOLD_PX || (g.dy > 24 && projectedDistance > LOCK_THRESHOLD_PX && g.vy > LOCK_VELOCITY_PX_PER_MS)) {
            finishDismiss();
          } else {
            snapKeyboardBack();
          }
        } else if (gesture === 'skip') {
          const s = stateRef.current;
          const committed =
            s.canPass && shouldCommitSkip(skipDistanceRef.current, s.keyboardVisible);
          snapSkipBack();
          if (committed) s.onPass?.();
        } else if (gesture === 'summon') {
          const isSwipeUp = g.dy < -30 || (g.dy < -10 && g.vy < -0.1);
          if (isSwipeUp) {
            const s = stateRef.current;
            if (s.canBuzz && s.onBuzz) {
              s.onBuzz();
            } else if (s.dismissed) {
              s.setDismissed(false);
            } else if (s.onUnlockAnswer) {
              s.onUnlockAnswer();
            }
          }
        }
      },
      onPanResponderTerminate: () => {
        const gesture = verticalGestureRef.current;
        verticalGestureRef.current = null;
        if (gesture === 'keyboard-dismiss') snapKeyboardBack();
        if (gesture === 'skip') snapSkipBack();
      },
    });
  }, [answerOpacity, kb, kbDrag, panelHeight, skipDrag]);

  const stateRef = useRef({
    canBuzz,
    onBuzz,
    onLockAnswer,
    onUnlockAnswer,
    onDismiss,
    answer,
    showKeyboard,
    keyboardType,
    onAnswerChange,
    dismissed,
    onSkip,
    keyboardVisible,
    canPass,
    onPass,
    setDismissed,
  });
  stateRef.current = {
    canBuzz,
    onBuzz,
    onLockAnswer,
    onUnlockAnswer,
    onDismiss,
    answer,
    showKeyboard,
    keyboardType,
    onAnswerChange,
    dismissed,
    onSkip,
    keyboardVisible,
    canPass,
    onPass,
    setDismissed,
  };

  useClueKeyboardShortcuts(stateRef);

  const handleTap = canBuzz
    ? onBuzz
    : onDismiss
      ? onDismiss
      : dismissed
        ? () => setDismissed(false)
        : onUnlockAnswer;

  const { skipTranslateY, skipOpacity } = useMemo(
    () => ({
      skipTranslateY: skipDrag.interpolate({
        inputRange: [0, SKIP_COMMIT_DISTANCE],
        outputRange: [-68, 0],
        extrapolate: 'clamp',
      }),
      skipOpacity: skipDrag.interpolate({
        inputRange: [0, 20, SKIP_COMMIT_DISTANCE],
        outputRange: [0, 0.4, 1],
        extrapolate: 'clamp',
      }),
    }),
    [skipDrag],
  );

  return (
    <View ref={rootRef} collapsable={false} style={styles.root} {...screenPanResponder.panHandlers}>
      <ClueJudgeBackdrop
        correctOpacity={judge.correctOpacity}
        incorrectOpacity={judge.incorrectOpacity}
      />

      {handleTap && <Pressable style={StyleSheet.absoluteFill} onPress={handleTap} />}

      <Animated.View
        style={[
          styles.cardWrap,
          { transform: [{ translateX: judge.pan }] },
        ]}
        onLayout={event => {
          const { x, y, width: cardWidth, height: cardHeight } = event.nativeEvent.layout;
          onCardLayout?.({
            x,
            y,
            width: cardWidth,
            height: cardHeight,
          });
        }}
        {...(judge.panHandlers ?? {})}
      >
        <ClueCardBody
          clue={clue}
          isFinalRound={isFinalRound}
          isFinalWagerPhase={isFinalWagerPhase}
          contentVisible={contentVisible}
          reveal={reveal}
          headerFade={headerFade}
          clueRise={clueRise}
          clueScale={clueScale}
          clueTextOpacity={clueTextOpacity}
          onPress={handleTap}
          rootRef={rootRef}
          onClueTextLayout={onClueTextLayout}
        />

      </Animated.View>

      {canPass && !keyboardVisible && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.skipIconWrap,
            { opacity: skipOpacity, transform: [{ translateY: skipTranslateY }] },
          ]}
        >
          <View style={styles.skipGlyph}>
            <View style={[styles.skipStroke, styles.skipStrokeTop]} />
            <View style={[styles.skipStroke, styles.skipStrokeBottom]} />
          </View>
        </Animated.View>
      )}

      {/* The no-op Pressable keeps taps between keys from reaching the card. */}
      {onAnswerChange && kbMounted && (
        <ClueAnswerSheet
          answer={answer ?? ''}
          onAnswerChange={onAnswerChange}
          keyboardType={keyboardType}
          activeKeyboardType={activeKeyboardType}
          onKeyboardTypeChange={setActiveKeyboardType}
          inputPrefix={inputPrefix}
          placeholder={placeholder}
          caretColor={caretColor}
          caretPosition={caretPosition}
          maxInputValue={maxInputValue}
          onMaxWager={onMaxWager}
          isFinalRound={isFinalRound}
          measuredPanelHeight={measuredPanelHeight}
          minSheetHeight={minSheetHeight}
          keyboardBottomInset={keyboardBottomInset}
          sheetOpacity={sheetOpacity}
          panelRise={panelRise}
          kbDrag={kbDrag}
          answerOpacity={answerOpacity}
          dragFade={dragFade}
          onSheetLayout={handleSheetLayout}
        />
      )}

      <Animated.View
        pointerEvents="none"
        style={[
          styles.lightsLayer,
          {
            transform: [
              { translateY: lightsRise },
              { scaleX: lightsSqueeze },
            ],
          },
        ]}
      >
        <ActivationLights lights={lights} />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  cardWrap: {
    flex: 1,
    overflow: 'hidden',
    marginHorizontal: CARD_H_PAD,
    marginTop: '2%',
    marginBottom: CARD_BOTTOM_MARGIN + PLAYER_BAR_HEIGHT,
  },
  skipIconWrap: {
    position: 'absolute',
    top: 8,
    left: '50%',
    marginLeft: -24,
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.cellRecessed,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 100,
  },
  skipGlyph: {
    width: 24,
    height: 24,
    overflow: 'visible',
    transform: [{ rotate: '-90deg' }],
  },
  skipStroke: {
    position: 'absolute',
    width: 14,
    height: 3.5,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
  },
  skipStrokeTop: {
    left: 4,
    top: 5.25,
    transform: [{ rotate: '-45deg' }],
  },
  skipStrokeBottom: {
    left: 4,
    top: 15.25,
    transform: [{ rotate: '45deg' }],
  },
  lightsLayer: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: PLAYER_BAR_HEIGHT,
  },
});
