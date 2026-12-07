import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createKeystrokeThrottle, type KeystrokeThrottle } from '../../engine/answerThrottle';
import { monotonicNowMs } from '../../engine/client';
import { getBuzz } from '../../engine/reducer';
import type { Action, Buzz, GameState, GameStatus } from '../../engine/types';

const BUZZ_OPEN_MS = 20000;
const FINAL_WINDOW_MS = 30000;
const EARLY_BUZZ_PENALTY_MS = 250;

export interface ActivationLightsWindow {
  deadline: number;
  durationMs: number;
  flash: boolean;
}

export interface UseBuzzAndAnswerOptions {
  gameState: GameState | null;
  playerId: string | null;
  clueReceivedAt: number | null | undefined;
  recoveringLocally: boolean;
  dispatch: (action: Action) => void;
}

export interface BuzzAndAnswerState {
  localBuzz: Buzz | undefined;
  typing: boolean;
  optimisticBuzzing: boolean;
  earlyBuzzLockActive: boolean;
  lights: ActivationLightsWindow | null;
  shownAnswer: string;
  handleBuzz: () => void;
  handleAnswerChange: (text: string) => void;
  cancelAnswerThrottle: () => void;
}

/**
 * Coordinates active-clue buzzing and answer entry:
 * - activation-lights window deadline
 * - local 250ms early-buzz penalty lockout + monotonic reaction-time capture
 * - optimistic keyboard raise on BUZZ_OPEN
 * - instant local answer echo + leading/trailing throttled SET_ANSWER sync
 */
export function useBuzzAndAnswer({
  gameState,
  playerId,
  clueReceivedAt,
  recoveringLocally,
  dispatch,
}: UseBuzzAndAnswerOptions): BuzzAndAnswerState {
  // Deadlines (epoch ms) for the current phase and shared answer window —
  // they drive the activation lights' drain.
  const previousStatusRef = useRef<GameStatus | null>(null);
  const buzzWindowDeadlineRef = useRef<number | null>(null);

  // Update deadlines synchronously when the phase changes so we never render with a stale clock.
  if (gameState && gameState.status !== previousStatusRef.current) {
    if (gameState.status === 'BUZZ_OPEN') {
      buzzWindowDeadlineRef.current = Date.now() + BUZZ_OPEN_MS;
    } else if (gameState.status === 'FINAL_WAGER' || gameState.status === 'FINAL_ANSWER') {
      buzzWindowDeadlineRef.current = Date.now() + FINAL_WINDOW_MS;
    }
    previousStatusRef.current = gameState.status;
  }

  const localBuzz = gameState && playerId ? getBuzz(gameState, playerId) : undefined;
  const activeClueId = gameState?.activeClue?.id ?? null;

  const [localEarlyBuzz, setLocalEarlyBuzz] = useState<{
    clueId: number;
    lockedUntil: number;
  } | null>(null);
  const earlyBuzzUnlockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [optimisticBuzzClueId, setOptimisticBuzzClueId] = useState<number | null>(null);

  const optimisticBuzzing =
    gameState?.status === 'BUZZ_OPEN' &&
    activeClueId != null &&
    optimisticBuzzClueId === activeClueId &&
    !localBuzz;

  useEffect(() => {
    if (localEarlyBuzz?.clueId === activeClueId) return;
    if (earlyBuzzUnlockTimerRef.current) clearTimeout(earlyBuzzUnlockTimerRef.current);
    earlyBuzzUnlockTimerRef.current = null;
    setLocalEarlyBuzz(null);
  }, [activeClueId, localEarlyBuzz?.clueId]);

  useEffect(() => () => {
    if (earlyBuzzUnlockTimerRef.current) clearTimeout(earlyBuzzUnlockTimerRef.current);
  }, []);

  const earlyBuzzLockActive =
    localEarlyBuzz?.clueId === activeClueId &&
    localEarlyBuzz.lockedUntil > monotonicNowMs();

  // A local tap raises the keyboard immediately instead of waiting for a
  // host round trip. The next authoritative state either confirms the buzz
  // (localBuzz appears) or leaves BUZZ_OPEN/the clue, which rolls it back.
  useEffect(() => {
    if (optimisticBuzzClueId == null) return;
    if (
      localBuzz ||
      gameState?.status !== 'BUZZ_OPEN' ||
      activeClueId !== optimisticBuzzClueId
    ) {
      setOptimisticBuzzClueId(null);
    }
  }, [activeClueId, gameState?.status, localBuzz, optimisticBuzzClueId]);

  const handleBuzz = useCallback(() => {
    if (
      playerId == null ||
      activeClueId == null ||
      localBuzz ||
      optimisticBuzzing ||
      recoveringLocally
    ) return;
    if (earlyBuzzLockActive) return;

    const buzzElapsedMs = clueReceivedAt != null
      ? Math.max(0, monotonicNowMs() - clueReceivedAt)
      : undefined;

    if (gameState?.status === 'CLUE_READING' && gameState.buzzPenaltyEnabled) {
      const lockedUntil = monotonicNowMs() + EARLY_BUZZ_PENALTY_MS;
      setLocalEarlyBuzz({ clueId: activeClueId, lockedUntil });
      if (earlyBuzzUnlockTimerRef.current) clearTimeout(earlyBuzzUnlockTimerRef.current);
      earlyBuzzUnlockTimerRef.current = setTimeout(() => {
        earlyBuzzUnlockTimerRef.current = null;
        setLocalEarlyBuzz(current =>
          current?.clueId === activeClueId && current.lockedUntil === lockedUntil
            ? { ...current, lockedUntil: 0 }
            : current,
        );
      }, EARLY_BUZZ_PENALTY_MS);
      dispatch({
        type: 'BUZZ',
        playerId,
        earlyAttempt: true,
        ...(buzzElapsedMs != null ? { buzzElapsedMs } : {}),
      });
      return;
    }

    if (gameState?.status !== 'BUZZ_OPEN') return;
    // A penalized player waits for server confirmation instead of raising
    // an optimistic keyboard that the authoritative lock might reject.
    if (localEarlyBuzz?.clueId !== activeClueId) {
      setOptimisticBuzzClueId(activeClueId);
    }
    dispatch({
      type: 'BUZZ',
      playerId,
      ...(buzzElapsedMs != null ? { buzzElapsedMs } : {}),
    });
  }, [
    activeClueId,
    clueReceivedAt,
    dispatch,
    earlyBuzzLockActive,
    gameState?.buzzPenaltyEnabled,
    gameState?.status,
    localEarlyBuzz?.clueId,
    localBuzz,
    optimisticBuzzing,
    playerId,
    recoveringLocally,
  ]);

  const typing =
    optimisticBuzzing ||
    Boolean(
      localBuzz &&
      !localBuzz.locked &&
      (
        gameState?.status === 'BUZZ_OPEN' ||
        gameState?.status === 'ANSWERING' ||
        gameState?.status === 'FINAL_WAGER' ||
        gameState?.status === 'FINAL_ANSWER'
      ),
    );

  // Stable identity so the memoized ActivationLights can skip re-rendering
  // its 171 lamps on renders that don't change the timer window.
  const lights = useMemo<ActivationLightsWindow | null>(() => {
    const show =
      gameState?.status === 'BUZZ_OPEN' ||
      gameState?.status === 'ANSWERING' ||
      gameState?.status === 'FINAL_WAGER' ||
      gameState?.status === 'FINAL_ANSWER';
    if (!show || buzzWindowDeadlineRef.current == null) return null;
    const isFinal = gameState?.status === 'FINAL_WAGER' || gameState?.status === 'FINAL_ANSWER';
    return {
      deadline: buzzWindowDeadlineRef.current,
      durationMs: isFinal ? FINAL_WINDOW_MS : BUZZ_OPEN_MS,
      flash: true,
    };
  }, [gameState?.status]);

  // Answers echo locally the instant a key lands; SET_ANSWER still syncs
  // through the relay, but the round-trip no longer gates what the typer
  // sees. Server state stays authoritative: once the buzz locks (or the
  // clue changes) the echo is ignored and the synced answer shows.
  const [localEcho, setLocalEcho] = useState<{ clueId: number; text: string } | null>(null);
  // Keystrokes go out through a throttle (leading + trailing, full text
  // each time) so slow transports aren't flooded with per-key SET_ANSWERs.
  // The refs keep the throttle's send closure current without recreating
  // it (which would drop pending trailing text).
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;
  const playerIdRef = useRef(playerId);
  playerIdRef.current = playerId;
  const answerThrottleRef = useRef<KeystrokeThrottle | null>(null);
  if (answerThrottleRef.current == null) {
    answerThrottleRef.current = createKeystrokeThrottle(text => {
      const pid = playerIdRef.current;
      if (pid != null) dispatchRef.current({ type: 'SET_ANSWER', playerId: pid, text });
    });
  }

  // A pending trailing send must not leak across a clue or phase boundary
  // (e.g. Final Wager wager digits landing in the answer phase, which
  // shares the sentinel clue id). Locks are safe without a flush: a
  // user-initiated LOCK_ANSWER carries the full text; only the server-side
  // typing timer can drop the final <250ms of typing (see answerThrottle).
  useEffect(() => {
    answerThrottleRef.current?.cancel();
  }, [activeClueId, gameState?.status]);
  useEffect(() => () => answerThrottleRef.current?.cancel(), []);

  const handleAnswerChange = useCallback((text: string) => {
    if (playerId == null) return;
    if (activeClueId != null) setLocalEcho({ clueId: activeClueId, text });
    answerThrottleRef.current?.update(text);
  }, [playerId, activeClueId]);

  const cancelAnswerThrottle = useCallback(() => {
    answerThrottleRef.current?.cancel();
  }, []);

  const shownAnswer =
    typing && localEcho?.clueId === activeClueId ? localEcho.text : localBuzz?.answer ?? '';

  // The wager and answer phases share the final clue's sentinel id (-1), so
  // a clue-id-keyed echo would carry the typed wager digits straight into
  // the answer keyboard. Drop the echo at the phase boundary — the server's
  // fresh (empty) answer takes over.
  useEffect(() => {
    if (gameState?.status === 'FINAL_ANSWER') setLocalEcho(null);
  }, [gameState?.status]);

  return {
    localBuzz,
    typing,
    optimisticBuzzing,
    earlyBuzzLockActive,
    lights,
    shownAnswer,
    handleBuzz,
    handleAnswerChange,
    cancelAnswerThrottle,
  };
}
