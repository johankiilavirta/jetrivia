import { useEffect, type RefObject } from 'react';

export interface ClueKeyboardState {
  canBuzz: boolean | undefined;
  onBuzz: (() => void) | undefined;
  onLockAnswer: ((answer: string) => void) | undefined;
  onUnlockAnswer?: (() => void) | undefined;
  onDismiss?: (() => void) | undefined;
  answer: string | undefined;
  showKeyboard: boolean | undefined;
  keyboardType?: 'text' | 'number' | undefined;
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
  defaultPrevented?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  target?: EventTarget | null;
  preventDefault: () => void;
}

const EDITABLE_SELECTOR = 'input, textarea, select, [role="slider"]';

function isEditableTarget(target: EventTarget | null | undefined): boolean {
  return (
    typeof HTMLElement !== 'undefined' &&
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest(EDITABLE_SELECTOR) !== null)
  );
}

/** Pure key dispatcher for desktop/web clue shortcuts. */
export function handleClueKeyDown(e: KeyEventLike, s: ClueKeyboardState): void {
  if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
  if (isEditableTarget(e.target)) return;

  if ((e.key === 'p' || e.key === 'P') && !s.keyboardVisible && s.onSkip) {
    if (!e.repeat) {
      e.preventDefault();
      s.onSkip();
    }
    return;
  }

  // ArrowUp mirrors swipe-up: buzz, re-summon a dismissed keyboard, or unlock a locked answer.
  if (e.key === 'ArrowUp') {
    if (e.repeat) return;
    if (s.canBuzz && s.onBuzz) {
      e.preventDefault();
      s.onBuzz();
    } else if (s.showKeyboard && s.onAnswerChange && s.dismissed) {
      e.preventDefault();
      s.setDismissed(false);
    } else if (s.onUnlockAnswer) {
      e.preventDefault();
      s.onUnlockAnswer();
    }
    return;
  }

  // Space mirrors tap when not actively typing (buzz, dismiss expired clue, summon, or unlock).
  if (e.key === ' ') {
    if (s.canBuzz && s.onBuzz) {
      if (!e.repeat) {
        e.preventDefault();
        s.onBuzz();
      }
      return;
    }
    if (s.onDismiss) {
      if (!e.repeat) {
        e.preventDefault();
        s.onDismiss();
      }
      return;
    }
    if (s.showKeyboard && s.onAnswerChange && s.dismissed) {
      if (!e.repeat) {
        e.preventDefault();
        s.setDismissed(false);
      }
      return;
    }
    if (s.onUnlockAnswer) {
      if (!e.repeat) {
        e.preventDefault();
        s.onUnlockAnswer();
      }
      return;
    }
  }

  if (e.key === 'Enter') {
    if (e.repeat) return;
    if (s.onLockAnswer && s.answer) {
      e.preventDefault();
      s.onLockAnswer(s.answer);
    } else if (s.onDismiss) {
      e.preventDefault();
      s.onDismiss();
    }
    return;
  }

  if (e.key === 'ArrowDown') {
    if (e.repeat) return;
    if (s.showKeyboard && s.onAnswerChange && s.keyboardVisible) {
      e.preventDefault();
      if (s.onLockAnswer && s.answer) {
        s.onLockAnswer(s.answer);
      } else {
        s.setDismissed(true);
      }
      return;
    }
    if (!s.keyboardVisible && s.canPass) {
      e.preventDefault();
      s.onPass?.();
      return;
    }
    if (!s.keyboardVisible && s.onDismiss) {
      e.preventDefault();
      s.onDismiss();
      return;
    }
    return;
  }

  if (e.key === 'Escape') {
    if (!e.repeat && s.showKeyboard && s.onAnswerChange && s.keyboardVisible && !s.answer) {
      e.preventDefault();
      s.setDismissed(true);
    }
    return;
  }

  if (s.showKeyboard && s.onAnswerChange) {
    if (e.key === 'Backspace') {
      e.preventDefault();
      s.onAnswerChange((s.answer ?? '').slice(0, -1));
      return;
    }
    const allowedChar = s.keyboardType === 'number'
      ? /^[0-9]$/
      : /^[a-zA-Z0-9 ',.!?-]$/;
    if (e.key.length === 1 && allowedChar.test(e.key)) {
      if (e.key === ' ') e.preventDefault();
      if (s.dismissed) s.setDismissed(false);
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
