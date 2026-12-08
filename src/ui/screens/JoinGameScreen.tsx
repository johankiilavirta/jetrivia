import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ActiveClue } from '../../engine/types';
import { connectionModeForRoomCode } from '../../session/roomCodes';
import { ROOM_NAMES } from '../connectionModes';
import type { CellRect } from '../components/BoardCell';
import { HorizontalExitChevrons } from '../components/SwipeExitChevrons';
import { useWebNavigationKeys } from '../hooks/useWebNavigationKeys';
import { ClueScreen } from './ClueScreen';
import { colors, shadow, type as typeTokens } from '../theme/tokens';

const CARD_EXPAND_MS = 340;
const CONTENT_FADE_MS = 180;
const KEYBOARD_PAUSE_MS = 650;
const INTRO_HOLD_MS = 5000;
const TEXT_FADE_MS = 170;
const ENTER_CODE_HOLD_MS = 10000;
const SWIPE_HINT_HOLD_MS = 5000;
const KEY_HINT_HOLD_MS = 5000;
const SWIPE_BACK_HINT = 'SWIPE LEFT TO RETURN TO MAIN MENU';
const KEY_BACK_HINT = 'PRESS ← OR → TO RETURN TO MAIN MENU';
const EXIT_COMMIT_DISTANCE = 100;
const EXIT_COMMIT_VELOCITY = 0.5;

interface JoinGameScreenProps {
  sourceRect: CellRect | null;
  onSubmit: (roomCode: number) => void;
  onCodeChange: () => void;
  onBack: () => void;
  error: string | null;
  searching: boolean;
}

export function JoinGameScreen(props: JoinGameScreenProps) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [code, setCode] = useState('');
  const [displayedClueText, setDisplayedClueText] = useState('JOIN GAME');
  const [introElapsed, setIntroElapsed] = useState(false);
  const [idlePrompt, setIdlePrompt] = useState<'enter-code' | 'swipe-hint' | 'key-hint'>('enter-code');
  const [targetRect, setTargetRect] = useState<CellRect | null>(null);
  const [targetTextRect, setTargetTextRect] = useState<CellRect | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [handoffComplete, setHandoffComplete] = useState(false);
  const [keyboardReady, setKeyboardReady] = useState(false);
  const cardProgress = useRef(new Animated.Value(0)).current;
  const contentOpacity = useRef(new Animated.Value(0)).current;
  const clueTextOpacity = useRef(new Animated.Value(1)).current;
  const pageX = useRef(new Animated.Value(0)).current;
  const chevronVisible = useRef(new Animated.Value(1)).current;
  const exitDragRef = useRef(0);
  const exitDirectionRef = useRef<-1 | 1 | null>(null);
  const leavingRef = useRef(false);
  const lastSubmittedCode = useRef<string | null>(null);
  const codeRef = useRef('');
  const displayedClueTextRef = useRef('JOIN GAME');
  const clueTransitionRef = useRef(0);

  const clue = useMemo<ActiveClue>(() => ({
    id: -2,
    category: '',
    value: 0,
    text: displayedClueText,
    answer: '',
    failedPlayerIds: [],
  }), [displayedClueText]);

  const transitionClueText = useCallback((
    nextText: string,
    onHidden?: () => void,
  ) => {
    if (displayedClueTextRef.current === nextText && !onHidden) return;
    const transition = clueTransitionRef.current + 1;
    clueTransitionRef.current = transition;
    clueTextOpacity.stopAnimation();
    Animated.timing(clueTextOpacity, {
      toValue: 0,
      duration: TEXT_FADE_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (!finished || clueTransitionRef.current !== transition) return;
      onHidden?.();
      displayedClueTextRef.current = nextText;
      setDisplayedClueText(nextText);
      requestAnimationFrame(() => {
        if (clueTransitionRef.current !== transition) return;
        Animated.timing(clueTextOpacity, {
          toValue: 1,
          duration: TEXT_FADE_MS,
          easing: Easing.in(Easing.cubic),
          useNativeDriver: true,
        }).start();
      });
    });
  }, [clueTextOpacity]);

  useEffect(() => {
    const timer = setTimeout(() => setIntroElapsed(true), INTRO_HOLD_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (props.searching || props.error) {
      setIdlePrompt('enter-code');
      return;
    }
    if (!introElapsed) return;
    const delay =
      idlePrompt === 'enter-code'
        ? ENTER_CODE_HOLD_MS
        : idlePrompt === 'swipe-hint'
          ? SWIPE_HINT_HOLD_MS
          : KEY_HINT_HOLD_MS;
    const timer = setTimeout(
      () => setIdlePrompt(current => {
        if (current === 'enter-code') return 'swipe-hint';
        if (current === 'swipe-hint' && Platform.OS === 'web') return 'key-hint';
        return 'enter-code';
      }),
      delay,
    );
    return () => clearTimeout(timer);
  }, [idlePrompt, introElapsed, props.error, props.searching]);

  useEffect(() => {
    if (props.error) {
      const failedCode = codeRef.current;
      transitionClueText(`FAILED TO JOIN ROOM\n\n${props.error.toUpperCase()}`, () => {
        if (codeRef.current !== failedCode) return;
        codeRef.current = '';
        lastSubmittedCode.current = null;
        setCode('');
      });
      return;
    }
    if (props.searching) {
      const mode = connectionModeForRoomCode(Number(codeRef.current));
      transitionClueText(mode ? `SEARCHING FOR ${ROOM_NAMES[mode]} ROOM` : 'SEARCHING FOR ROOM');
      return;
    }
    if (introElapsed) {
      transitionClueText(
        idlePrompt === 'enter-code'
          ? 'ENTER GAME CODE'
          : idlePrompt === 'key-hint'
            ? KEY_BACK_HINT
            : SWIPE_BACK_HINT,
      );
    }
  }, [
    idlePrompt,
    introElapsed,
    props.error,
    props.searching,
    transitionClueText,
  ]);

  useEffect(() => {
    if (!targetRect || !targetTextRect) return;
    let keyboardTimer: ReturnType<typeof setTimeout> | null = null;
    const expansion = Animated.timing(cardProgress, {
      toValue: 1,
      duration: CARD_EXPAND_MS,
      easing: Easing.inOut(Easing.cubic),
      useNativeDriver: true,
    });
    expansion.start(({ finished }) => {
      if (!finished) return;
      setExpanded(true);
      Animated.timing(contentOpacity, {
        toValue: 1,
        duration: CONTENT_FADE_MS,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished: fadeFinished }) => {
        if (fadeFinished) setHandoffComplete(true);
      });
      keyboardTimer = setTimeout(() => setKeyboardReady(true), KEYBOARD_PAUSE_MS);
    });
    return () => {
      expansion.stop();
      if (keyboardTimer) clearTimeout(keyboardTimer);
    };
  }, [cardProgress, contentOpacity, targetRect, targetTextRect]);

  const handleCodeChange = useCallback((next: string) => {
    const digits = next.replace(/\D/g, '').replace(/^0+/, '').slice(0, 3);
    if (digits === codeRef.current) return;
    codeRef.current = digits;
    props.onCodeChange();
    setCode(digits);
  }, [props]);

  useEffect(() => {
    if (code.length !== 3) {
      lastSubmittedCode.current = null;
      return;
    }
    if (lastSubmittedCode.current === code) return;
    lastSubmittedCode.current = code;
    props.onSubmit(Number(code));
  }, [code, props]);

  const handleCardLayout = useCallback((rect: CellRect) => {
    setTargetRect(current => {
      if (
        current &&
        current.x === rect.x &&
        current.y === rect.y &&
        current.width === rect.width &&
        current.height === rect.height
      ) {
        return current;
      }
      return rect;
    });
  }, []);

  const handleClueTextLayout = useCallback((rect: CellRect) => {
    // Only the pre-keyboard JOIN GAME position is the transition target.
    // Later text/status changes and the keyboard's clue lift must not
    // retarget an animation that has already completed.
    setTargetTextRect(current => current ?? rect);
  }, []);

  const source = props.sourceRect ?? {
    x: width / 2 - 140,
    y: height / 2 - 28,
    width: 280,
    height: 56,
  };
  const target = targetRect ?? source;
  const textTarget = targetTextRect ?? source;
  const sourceCx = source.x + source.width / 2;
  const sourceCy = source.y + source.height / 2;
  const targetW = Math.max(1, target.width);
  const targetH = Math.max(1, target.height);
  const cardDx = sourceCx - (target.x + targetW / 2);
  const cardDy = sourceCy - (target.y + targetH / 2);
  const cardScaleX = source.width / targetW;
  const cardScaleY = source.height / targetH;
  const labelDx = sourceCx - (textTarget.x + textTarget.width / 2);
  const labelDy = sourceCy - (textTarget.y + textTarget.height / 2);

  const {
    frame,
    backdropOpacity,
    goldLabelOpacity,
    whiteLabelOpacity,
    sharedLabelFrame,
  } = useMemo(() => ({
    frame: {
      left: target.x,
      top: target.y,
      width: targetW,
      height: targetH,
      transform: [
        {
          translateX: cardProgress.interpolate({
            inputRange: [0, 1],
            outputRange: [cardDx, 0],
          }),
        },
        {
          translateY: cardProgress.interpolate({
            inputRange: [0, 1],
            outputRange: [cardDy, 0],
          }),
        },
        {
          scaleX: cardProgress.interpolate({
            inputRange: [0, 1],
            outputRange: [cardScaleX, 1],
          }),
        },
        {
          scaleY: cardProgress.interpolate({
            inputRange: [0, 1],
            outputRange: [cardScaleY, 1],
          }),
        },
      ],
    },
    backdropOpacity: cardProgress.interpolate({
      inputRange: [0, 0.55, 1],
      outputRange: [0, 0, 1],
    }),
    goldLabelOpacity: cardProgress.interpolate({
      inputRange: [0, 0.55, 1],
      outputRange: [1, 1, 0],
    }),
    whiteLabelOpacity: cardProgress.interpolate({
      inputRange: [0, 0.55, 1],
      outputRange: [0, 0, 1],
    }),
    sharedLabelFrame: {
      left: textTarget.x,
      top: textTarget.y,
      width: textTarget.width,
      height: textTarget.height,
      transform: [
        {
          translateX: cardProgress.interpolate({
            inputRange: [0, 1],
            outputRange: [labelDx, 0],
          }),
        },
        {
          translateY: cardProgress.interpolate({
            inputRange: [0, 1],
            outputRange: [labelDy, 0],
          }),
        },
        {
          scale: cardProgress.interpolate({
            inputRange: [0, 1],
            outputRange: [18 / 26, 1],
          }),
        },
      ],
    },
  }), [cardDx, cardDy, cardProgress, cardScaleX, cardScaleY, labelDx, labelDy, target.x, target.y, targetH, targetW, textTarget.height, textTarget.width, textTarget.x, textTarget.y]);
  const onBackRef = useRef(props.onBack);
  onBackRef.current = props.onBack;

  const returnToMenu = useCallback((direction: -1 | 1) => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    chevronVisible.setValue(0);
    Animated.timing(pageX, {
      toValue: direction * width,
      duration: 220,
      easing: Easing.inOut(Easing.cubic),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) {
        chevronVisible.setValue(1);
        onBackRef.current();
      } else {
        leavingRef.current = false;
      }
    });
  }, [chevronVisible, pageX, width]);

  useWebNavigationKeys(expanded ? {
    left: () => returnToMenu(-1),
    right: () => returnToMenu(1),
  } : null);

  const exitResponder = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_event, gesture) =>
      expanded &&
      Math.abs(gesture.dx) > 15 &&
      Math.abs(gesture.dx) > Math.abs(gesture.dy) * 2,
    onPanResponderGrant: () => {
      exitDragRef.current = 0;
      exitDirectionRef.current = null;
    },
    onPanResponderMove: (_event, gesture) => {
      if (exitDirectionRef.current == null && gesture.dx !== 0) {
        exitDirectionRef.current = gesture.dx < 0 ? -1 : 1;
      }
      const direction = exitDirectionRef.current ?? 1;
      const directedDx = direction < 0
        ? Math.min(0, gesture.dx)
        : Math.max(0, gesture.dx);
      const distance = Math.abs(directedDx);
      const resisted = distance <= EXIT_COMMIT_DISTANCE
        ? distance
        : EXIT_COMMIT_DISTANCE + (distance - EXIT_COMMIT_DISTANCE) * 0.15;
      exitDragRef.current = resisted;
      pageX.setValue(direction * resisted);
    },
    onPanResponderRelease: (_event, gesture) => {
      const direction = exitDirectionRef.current;
      const velocityCommitted =
        direction === -1
          ? gesture.vx <= -EXIT_COMMIT_VELOCITY
          : direction === 1
            ? gesture.vx >= EXIT_COMMIT_VELOCITY
            : false;
      if (
        direction &&
        (
          exitDragRef.current >= EXIT_COMMIT_DISTANCE ||
          (exitDragRef.current >= 40 && velocityCommitted)
        )
      ) {
        returnToMenu(direction);
        return;
      }
      exitDragRef.current = 0;
      exitDirectionRef.current = null;
      Animated.spring(pageX, {
        toValue: 0,
        speed: 14,
        bounciness: 4,
        useNativeDriver: true,
      }).start();
    },
    onPanResponderTerminate: () => {
      exitDragRef.current = 0;
      exitDirectionRef.current = null;
      Animated.spring(pageX, {
        toValue: 0,
        speed: 14,
        bounciness: 4,
        useNativeDriver: true,
      }).start();
    },
  }), [expanded, pageX, returnToMenu]);

  return (
    <View style={styles.root} {...exitResponder.panHandlers}>
      <Animated.View
        style={[styles.page, { transform: [{ translateX: pageX }] }]}
      >
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, styles.backdrop, { opacity: backdropOpacity }]}
        />
        {!handoffComplete && (
          <>
            <Animated.View pointerEvents="none" style={[styles.sharedCard, frame]} />
            <Animated.View
              pointerEvents="none"
              style={[styles.sharedLabelFrame, sharedLabelFrame]}
            >
              <Animated.Text
                style={[styles.sharedLabel, styles.sharedLabelGold, { opacity: goldLabelOpacity }]}
              >
                JOIN GAME
              </Animated.Text>
              <Animated.Text
                style={[styles.sharedLabel, styles.sharedLabelWhite, { opacity: whiteLabelOpacity }]}
              >
                JOIN GAME
              </Animated.Text>
            </Animated.View>
          </>
        )}

        <Animated.View
          pointerEvents={expanded ? 'auto' : 'none'}
          style={[StyleSheet.absoluteFill, { opacity: contentOpacity }]}
        >
          <ClueScreen
            clue={clue}
            showKeyboard={keyboardReady}
            answer={code}
            onAnswerChange={handleCodeChange}
            keyboardType="number"
            placeholder=""
            keyboardBottomInset={insets.bottom}
            onCardLayout={handleCardLayout}
            onClueTextLayout={handleClueTextLayout}
            caretPosition="end"
            clueTextOpacity={clueTextOpacity}
            caretColor={colors.categoryText}
          />
        </Animated.View>
      </Animated.View>

      {expanded && (
        <>
          <HorizontalExitChevrons
            pageX={pageX}
            commitDistance={EXIT_COMMIT_DISTANCE}
            visible={chevronVisible}
          />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  page: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  backdrop: {
    backgroundColor: colors.bg,
  },
  sharedCard: {
    position: 'absolute',
    backgroundColor: colors.cell,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  sharedLabel: {
    fontFamily: typeTokens.ui500,
    fontSize: 26,
    lineHeight: 38,
    letterSpacing: 0.5,
    textShadowColor: shadow.valueText.textShadowColor,
    textShadowOffset: shadow.valueText.textShadowOffset,
    textShadowRadius: shadow.valueText.textShadowRadius,
  },
  sharedLabelGold: {
    color: colors.gold,
  },
  sharedLabelWhite: {
    position: 'absolute',
    color: colors.categoryText,
  },
  sharedLabelFrame: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'visible',
  },
});
