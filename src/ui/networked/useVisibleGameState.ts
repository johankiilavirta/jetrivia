import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { Animated } from 'react-native';
import type { GameState } from '../../engine/types';
import type { CellRect } from '../components/BoardCell';
import { classifyFinalTransition } from './finalTransition';

export interface UseVisibleGameStateOptions {
  incomingState: GameState | undefined;
  selectedCellRef: MutableRefObject<{ clueId: number; rect: CellRect } | null>;
}

export interface VisibleGameState {
  gameState: GameState | null;
  fadeToBlackAnim: Animated.Value;
  remoteAnimationClueId: number | null;
}

/**
 * Reconciles incoming authoritative `GameState` snapshots into the visible
 * game state, driving cinematic fade-to-black transitions into Final Wager
 * and Final Answer plus the brief grace window for measuring a remote
 * player's selected cell rect.
 */
export function useVisibleGameState({
  incomingState,
  selectedCellRef,
}: UseVisibleGameStateOptions): VisibleGameState {
  const [gameState, setGameState] = useState<GameState | null>(incomingState ?? null);
  const [remoteAnimationClueId, setRemoteAnimationClueId] = useState<number | null>(null);
  const fadeToBlackAnim = useRef(new Animated.Value(0)).current;
  const currentVisibleStateRef = useRef<GameState | null>(incomingState ?? null);
  // The newest server state, always — the fade below holds the *visible*
  // state back for a second, and its completion must swap to whatever is
  // latest by then (an undo may have superseded the faded-to state).
  const latestStateRef = useRef<GameState | null>(incomingState ?? null);
  const fjFadeActiveRef = useRef(false);

  useEffect(() => {
    if (!incomingState) return;
    const incoming = incomingState;
    latestStateRef.current = incoming;
    const current = currentVisibleStateRef.current;
    const incomingClueId = incoming.activeClue?.id ?? null;
    const currentClueId = current?.activeClue?.id ?? null;
    if (
      incomingClueId != null &&
      incomingClueId !== -1 &&
      currentClueId == null &&
      selectedCellRef.current?.clueId !== incomingClueId
    ) {
      setRemoteAnimationClueId(incomingClueId);
    } else if (incomingClueId == null) {
      setRemoteAnimationClueId(null);
    }

    const transition = classifyFinalTransition(current, incoming, fjFadeActiveRef.current);

    if (transition === 'hold' && current) {
      // While a fade is already running, don't restart it — just keep the
      // frozen screen's scores current; the running fade swaps to
      // latestStateRef when it lands.
      const tempState = { ...current, players: incoming.players };
      currentVisibleStateRef.current = tempState;
      setGameState(tempState);
      return;
    }

    if (transition === 'enter' || transition === 'wagerToAnswer') {
      const [toBlackMs, fromBlackMs] = transition === 'enter' ? [1000, 1500] : [450, 900];
      fjFadeActiveRef.current = true;
      Animated.timing(fadeToBlackAnim, {
        toValue: 1,
        duration: toBlackMs,
        useNativeDriver: true,
      }).start(({ finished }) => {
        fjFadeActiveRef.current = false;
        if (!finished) return;
        const latest = latestStateRef.current ?? incoming;
        currentVisibleStateRef.current = latest;
        setGameState(latest);

        Animated.timing(fadeToBlackAnim, {
          toValue: 0,
          duration: fromBlackMs,
          useNativeDriver: true,
        }).start();
      });

      // Keep the old screen visible during the fade, but with the new
      // scores so the +/- animation plays over it.
      const tempState = { ...current!, players: incoming.players };
      currentVisibleStateRef.current = tempState;
      setGameState(tempState);
      return;
    }

    // Direct swap. A mid-flight fade toward Final Wager is superseded by
    // this newer state (e.g. the user undid the verdict that started it) —
    // kill it so its completion can't overwrite the screen with stale state.
    if (fjFadeActiveRef.current) {
      fjFadeActiveRef.current = false;
      fadeToBlackAnim.stopAnimation();
    }
    fadeToBlackAnim.setValue(0);
    currentVisibleStateRef.current = incoming;
    setGameState(incoming);
  }, [incomingState, fadeToBlackAnim, selectedCellRef]);

  // A normally mounted board has already measured every cell before anyone
  // can pick. If a very fast remote selection wins that race, briefly keep
  // showing the board so its local cell can report a source rect. Never let
  // a failed measurement hide the clue indefinitely.
  useEffect(() => {
    if (remoteAnimationClueId == null) return;
    const timeout = setTimeout(() => setRemoteAnimationClueId(null), 250);
    return () => clearTimeout(timeout);
  }, [remoteAnimationClueId]);

  return { gameState, fadeToBlackAnim, remoteAnimationClueId };
}
