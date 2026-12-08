import { useEffect, type RefObject } from 'react';

export interface ClueKeyboardState {
  canBuzz: boolean | undefined;
  onBuzz: (() => void) | undefined;
  onLockAnswer: ((answer: string) => void) | undefined;
  answer: string | undefined;
  showKeyboard: boolean | undefined;
  onAnswerChange: ((text: string) => void) | undefined;
  dismissed: boolean;
  onSkip: (() => void) | undefined;
  keyboardVisible: boolean;
  canPass: boolean;
  onPass: (() => void) | undefined;
  setDismissed: (dismissed: boolean) => void;
}

export interface KeyEventLike {
  key: string;
  preventDefault: () => void;
}

/** Pure key dispatcher for desktop/web clue shortcuts. */
export function handleClueKeyDown(e: KeyEventLike, s: ClueKeyboardState): void {
  if ((e.key === 'p' || e.key === 'P') && s.onSkip) {
    e.preventDefault();
    s.onSkip();
    return;
  }
  if (s.canBuzz && s.onBuzz && e.key === ' ') {
    e.preventDefault();
    s.onBuzz();
    return;
  }
  if (s.onLockAnswer && s.answer && e.key === 'Enter') {
    s.onLockAnswer(s.answer);
    return;
  }
  if (e.key === 'ArrowDown' && !s.keyboardVisible && s.canPass) {
    e.preventDefault();
    s.onPass?.();
    return;
  }
  if (s.showKeyboard && s.onAnswerChange) {
    if (e.key === 'ArrowDown' && s.keyboardVisible) {
      e.preventDefault();
      if (s.onLockAnswer && s.answer) {
        s.onLockAnswer(s.answer);
      } else {
        s.setDismissed(true);
      }
      return;
    }
    if (e.key === 'ArrowUp' && s.dismissed) {
      e.preventDefault();
      s.setDismissed(false);
      return;
    }
    if (e.key === 'Backspace') {
      e.preventDefault();
      s.onAnswerChange((s.answer ?? '').slice(0, -1));
      return;
    }
    if (e.key.length === 1 && /[a-zA-Z0-9 ',.!?-]/.test(e.key)) {
      s.onAnswerChange((s.answer ?? '') + e.key.toUpperCase());
    }
  }
}

/** Binds desktop/web keyboard shortcuts to the live clue-screen state ref. */
export function useClueKeyboardShortcuts(stateRef: RefObject<ClueKeyboardState>): void {
  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) return;
    const handler = (e: KeyboardEvent) => handleClueKeyDown(e, stateRef.current);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [stateRef]);
}
