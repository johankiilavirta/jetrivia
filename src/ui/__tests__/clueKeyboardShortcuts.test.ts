import { describe, expect, it, vi } from 'vitest';
import {
  handleClueKeyDown,
  type ClueKeyboardState,
  type KeyEventLike,
} from '../components/clue/useClueKeyboardShortcuts';

function makeKey(key: string): KeyEventLike & { prevented: boolean } {
  const ev = {
    key,
    prevented: false,
    preventDefault() {
      ev.prevented = true;
    },
  };
  return ev;
}

function makeState(overrides: Partial<ClueKeyboardState> = {}): ClueKeyboardState {
  return {
    canBuzz: false,
    onBuzz: undefined,
    onLockAnswer: undefined,
    answer: '',
    showKeyboard: false,
    onAnswerChange: undefined,
    dismissed: false,
    onSkip: undefined,
    keyboardVisible: false,
    canPass: false,
    onPass: undefined,
    setDismissed: vi.fn(),
    ...overrides,
  };
}

describe('handleClueKeyDown', () => {
  it('routes P to skip, Space to buzz, and ArrowDown to pass when keyboard is closed', () => {
    const onSkip = vi.fn();
    const onBuzz = vi.fn();
    const onPass = vi.fn();
    const state = makeState({ canBuzz: true, onBuzz, onSkip, canPass: true, onPass });

    const pKey = makeKey('p');
    handleClueKeyDown(pKey, state);
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(pKey.prevented).toBe(true);

    const space = makeKey(' ');
    handleClueKeyDown(space, state);
    expect(onBuzz).toHaveBeenCalledTimes(1);
    expect(space.prevented).toBe(true);

    const down = makeKey('ArrowDown');
    handleClueKeyDown(down, state);
    expect(onPass).toHaveBeenCalledTimes(1);
    expect(down.prevented).toBe(true);
  });

  it('handles typing, backspace, Enter/ArrowDown lock, empty dismiss, and ArrowUp summon', () => {
    const onAnswerChange = vi.fn();
    const onLockAnswer = vi.fn();
    const setDismissed = vi.fn();

    // Typing uppercases allowed characters and ignores unsupported symbols.
    handleClueKeyDown(
      makeKey('a'),
      makeState({ showKeyboard: true, keyboardVisible: true, answer: 'H', onAnswerChange }),
    );
    expect(onAnswerChange).toHaveBeenCalledWith('HA');

    handleClueKeyDown(
      makeKey('Backspace'),
      makeState({ showKeyboard: true, keyboardVisible: true, answer: 'HA', onAnswerChange }),
    );
    expect(onAnswerChange).toHaveBeenCalledWith('H');

    // ArrowDown with text locks; ArrowDown while empty dismisses.
    handleClueKeyDown(
      makeKey('ArrowDown'),
      makeState({ showKeyboard: true, keyboardVisible: true, answer: 'PARIS', onAnswerChange, onLockAnswer, setDismissed }),
    );
    expect(onLockAnswer).toHaveBeenCalledWith('PARIS');
    expect(setDismissed).not.toHaveBeenCalled();

    handleClueKeyDown(
      makeKey('ArrowDown'),
      makeState({ showKeyboard: true, keyboardVisible: true, answer: '', onAnswerChange, onLockAnswer, setDismissed }),
    );
    expect(setDismissed).toHaveBeenCalledWith(true);

    // ArrowUp re-summons a dismissed keyboard.
    handleClueKeyDown(
      makeKey('ArrowUp'),
      makeState({ showKeyboard: true, dismissed: true, onAnswerChange, setDismissed }),
    );
    expect(setDismissed).toHaveBeenCalledWith(false);
  });
});
