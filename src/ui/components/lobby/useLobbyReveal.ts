import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Platform } from 'react-native';
import type { BoardDefinition } from '../../../data/boardTypes';
import type { SessionMode } from '../../../session/sessionProvider';
import { ROOM_NAMES } from '../../connectionModes';

const REVEAL_FALLBACK_MS = 800;
export const START_HINT_CYCLE_MS = 5000;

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

export function codeLabelFor(
  roomCode: number,
  canStart: boolean,
  sessionMode: SessionMode | undefined,
  showKeyStartHint = false,
): string {
  if (roomCode <= 0) return '';
  if (canStart) {
    return showKeyStartHint ? 'PRESS ↑ OR ENTER TO START' : 'SWIPE UP TO START GAME';
  }
  return `SHARE THIS ${ROOM_NAMES[sessionMode ?? 'online']} ROOM CODE`;
}

function fadeIn(value: Animated.Value): void {
  requestAnimationFrame(() => {
    Animated.timing(value, {
      toValue: 1, duration: 350, easing: Easing.out(Easing.ease), useNativeDriver: true,
    }).start();
  });
}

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

  const [revealed, setRevealed] = useState(false);
  const [fallbackElapsed, setFallbackElapsed] = useState(false);
  const hasRoom = roomCode > 0;

  useEffect(() => {
    if (!hasRoom || revealed) return;
    const timer = setTimeout(() => setFallbackElapsed(true), REVEAL_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [hasRoom, revealed]);

  useEffect(() => {
    if (revealed || !hasRoom || !(realBoard || fallbackElapsed)) return;
    setRevealed(true);
    fadeIn(codeVisible);
  }, [codeVisible, fallbackElapsed, hasRoom, realBoard, revealed]);

  useEffect(() => {
    if (!revealed) return;
    if (realBoard) fadeIn(categoriesVisible);
    else categoriesVisible.setValue(0);
  }, [categoriesVisible, realBoard, revealed]);

  const [showKeyStartHint, setShowKeyStartHint] = useState(false);

  useEffect(() => {
    if (Platform.OS !== 'web' || !canStart || !revealed) {
      setShowKeyStartHint(false);
      return;
    }
    const timer = setInterval(
      () => setShowKeyStartHint(current => !current),
      START_HINT_CYCLE_MS,
    );
    return () => clearInterval(timer);
  }, [canStart, revealed]);

  const label = codeLabelFor(roomCode, canStart, sessionMode, showKeyStartHint);
  const [codeLabelText, setCodeLabelText] = useState(label);

  useEffect(() => {
    if (label === codeLabelText) return;
    if (!revealed) {
      setCodeLabelText(label);
      return;
    }
    let cancelled = false;
    codeLabelOpacity.stopAnimation();
    Animated.timing(codeLabelOpacity, {
      toValue: 0, duration: 170, useNativeDriver: true,
    }).start(({ finished }) => {
      if (!finished || cancelled) return;
      setCodeLabelText(label);
      Animated.timing(codeLabelOpacity, {
        toValue: 1, duration: 170, useNativeDriver: true,
      }).start();
    });
    return () => {
      cancelled = true;
    };
  }, [codeLabelOpacity, codeLabelText, label, revealed]);

  const onFadeOutDoneRef = useRef(onFadeOutDone);
  onFadeOutDoneRef.current = onFadeOutDone;
  const fadeStartedRef = useRef(false);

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

  return {
    codeVisible,
    categoriesVisible,
    codeLabelText,
    codeLabelOpacity,
    contentOpacity,
  };
}
