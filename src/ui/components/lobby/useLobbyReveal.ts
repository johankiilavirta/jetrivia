import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Platform } from 'react-native';
import type { BoardDefinition } from '../../../data/boardTypes';
import type { SessionMode } from '../../../session/sessionProvider';
import { ROOM_NAMES } from '../../connectionModes';

/** How long to wait for categories before revealing the room code alone. */
const REVEAL_FALLBACK_MS = 800;
/** How long each start hint stays visible on web before fading to the alternate hint. */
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

/**
 * Coordinates the lobby's initial reveal, the code label swap, and the
 * game-start fade-out.
 *
 * The room code block appears once there is a room code and either the
 * board's categories have loaded or REVEAL_FALLBACK_MS has passed. Categories
 * fade in whenever a board is present after that, so they reveal together
 * with the code when both are ready, and on their own when they arrive late
 * or reload after the host changes the game number.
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

  const [revealed, setRevealed] = useState(false);
  const [fallbackElapsed, setFallbackElapsed] = useState(false);
  const hasRoom = roomCode > 0;

  // ── Initial reveal ────────────────────────────────────────────────────────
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

  // ── Alternate between swipe and keyboard start hints on web ──────────────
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

  // ── Code label: set directly while hidden, fade-swap once visible ────────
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

  // ── Fade out when the game starts ─────────────────────────────────────────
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
