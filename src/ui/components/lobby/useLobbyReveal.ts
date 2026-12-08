import { useEffect, useRef, useState } from 'react';
import { Animated, Easing } from 'react-native';
import type { BoardDefinition } from '../../../data/boardTypes';
import type { SessionMode } from '../../../session/sessionProvider';

export interface UseLobbyRevealOptions {
  roomCode: number;
  canStart: boolean;
  sessionMode?: SessionMode | undefined;
  realBoard: BoardDefinition | null;
  fadeOut?: boolean | undefined;
  onFadeOutDone?: (() => void) | undefined;
}

export interface LobbyRevealState {
  codeVisible: Animated.Value;
  categoriesVisible: Animated.Value;
  codeLabelText: string;
  codeLabelOpacity: Animated.Value;
  contentOpacity: Animated.Value;
}

/**
 * Coordinates the lobby's cohesive initial reveal (room code, label, and real
 * board categories fading in together), the `canStart` label fade-swap, and
 * the game-start handoff fade-out.
 */
export function useLobbyReveal({
  roomCode,
  canStart,
  sessionMode,
  realBoard,
  fadeOut,
  onFadeOutDone,
}: UseLobbyRevealOptions): LobbyRevealState {
  const contentOpacity = useRef(new Animated.Value(1)).current;
  const codeVisible = useRef(new Animated.Value(0)).current;
  const categoriesVisible = useRef(new Animated.Value(0)).current;
  const codeLabelOpacity = useRef(new Animated.Value(1)).current;
  const [codeLabelText, setCodeLabelText] = useState('');

  const fadeStartedRef = useRef(false);
  // True once the cohesive initial reveal has run; guards the canStart swap.
  const initialRevealDoneRef = useRef(false);
  const roomCodeArmedRef = useRef(false);
  const revealFiredRef = useRef(false);
  const revealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Stable refs so reveal / fade callbacks don't go stale.
  const canStartRef = useRef(canStart);
  canStartRef.current = canStart;
  const sessionModeRef = useRef(sessionMode);
  sessionModeRef.current = sessionMode;
  const onFadeOutDoneRef = useRef(onFadeOutDone);
  onFadeOutDoneRef.current = onFadeOutDone;

  // ── Code label fade-swap on canStart (only after initial reveal) ─────────
  useEffect(() => {
    if (!initialRevealDoneRef.current) return;
    const newText = canStart
      ? 'SWIPE UP TO START GAME'
      : 'SHARE THIS ' + (sessionModeRef.current ?? 'ONLINE').toUpperCase() + ' ROOM';
    Animated.timing(codeLabelOpacity, {
      toValue: 0,
      duration: 170,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (!finished) return;
      setCodeLabelText(newText);
      Animated.timing(codeLabelOpacity, {
        toValue: 1,
        duration: 170,
        useNativeDriver: true,
      }).start();
    });
  }, [canStart, codeLabelOpacity]);

  // ── Fade out when game starts ─────────────────────────────────────────────
  useEffect(() => {
    if (!fadeOut || fadeStartedRef.current) return;
    fadeStartedRef.current = true;
    // This fade is the game-loading handoff, not optional decoration: it
    // keeps board measurement and fitting concealed on every device even
    // when the user's decorative animations preference is disabled.
    Animated.timing(contentOpacity, {
      toValue: 0,
      duration: 250,
      useNativeDriver: true,
    }).start(() => onFadeOutDoneRef.current?.());
  }, [contentOpacity, fadeOut]);

  // ── Cohesive initial reveal ───────────────────────────────────────────────
  // Room code, label, and board categories all fade in as one unit.
  // Strategy: roomCode effect arms a ref + sets label text (still invisible).
  //           realBoard effect fires the parallel animation once both are ready.
  //           A fallback timer in the roomCode effect ensures the code block
  //           always appears even if categories never load.
  useEffect(() => {
    if (roomCode <= 0) return;
    // Arm: set label text while the block is still invisible.
    roomCodeArmedRef.current = true;
    setCodeLabelText(
      canStartRef.current
        ? 'SWIPE UP TO START GAME'
        : 'SHARE THIS ' + (sessionModeRef.current ?? 'ONLINE').toUpperCase() + ' ROOM',
    );
    // Fallback: if categories never arrive, reveal the code block alone after 800ms.
    revealTimerRef.current = setTimeout(() => {
      if (revealFiredRef.current) return;
      revealFiredRef.current = true;
      initialRevealDoneRef.current = true;
      requestAnimationFrame(() => {
        Animated.timing(codeVisible, {
          toValue: 1, duration: 350, easing: Easing.out(Easing.ease), useNativeDriver: true,
        }).start();
      });
    }, 800);
    return () => {
      if (revealTimerRef.current) {
        clearTimeout(revealTimerRef.current);
        revealTimerRef.current = null;
      }
    };
  }, [codeVisible, roomCode]);

  useEffect(() => {
    if (!realBoard) {
      if (revealFiredRef.current) {
        // Post-reveal category reload (host changed game # mid-lobby).
        categoriesVisible.setValue(0);
      }
      return;
    }
    if (roomCodeArmedRef.current && !revealFiredRef.current) {
      // Both are ready — fire cohesive reveal.
      revealFiredRef.current = true;
      initialRevealDoneRef.current = true;
      if (revealTimerRef.current) {
        clearTimeout(revealTimerRef.current);
        revealTimerRef.current = null;
      }
      requestAnimationFrame(() => {
        Animated.parallel([
          Animated.timing(codeVisible, {
            toValue: 1, duration: 350, easing: Easing.out(Easing.ease), useNativeDriver: true,
          }),
          Animated.timing(categoriesVisible, {
            toValue: 1, duration: 350, easing: Easing.out(Easing.ease), useNativeDriver: true,
          }),
        ]).start();
      });
    } else if (revealFiredRef.current) {
      // Post-reveal category reload.
      requestAnimationFrame(() => {
        Animated.timing(categoriesVisible, {
          toValue: 1, duration: 350, easing: Easing.out(Easing.ease), useNativeDriver: true,
        }).start();
      });
    }
  }, [realBoard, codeVisible, categoriesVisible]);

  return {
    codeVisible,
    categoriesVisible,
    codeLabelText,
    codeLabelOpacity,
    contentOpacity,
  };
}
