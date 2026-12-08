import { describe, expect, it, vi } from 'vitest';
import {
  handleClueKeyDown,
  type ClueKeyboardState,
  type KeyEventLike,
} from '../components/clue/useClueKeyboardShortcuts';

function makeKey(
  key: string,
  overrides: Partial<KeyEventLike> = {},
): KeyEventLike & { prevented: boolean } {
  const ev = {
    key,
    prevented: false,
    preventDefault() {
      ev.prevented = true;
    },
    ...overrides,
  };
  return ev;
}

function makeState(overrides: Partial<ClueKeyboardState> = {}): ClueKeyboardState {
  return {
    canBuzz: false,
    onBuzz: undefined,
    onLockAnswer: undefined,
    onUnlockAnswer: undefined,
    onDismiss: undefined,
    answer: '',
    showKeyboard: false,
    keyboardType: 'text',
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
  it('routes P to skip, Space/ArrowUp to buzz, and ArrowDown to pass when keyboard is closed', () => {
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

    const up = makeKey('ArrowUp');
    handleClueKeyDown(up, state);
    expect(onBuzz).toHaveBeenCalledTimes(2);
    expect(up.prevented).toBe(true);

    const down = makeKey('ArrowDown');
    handleClueKeyDown(down, state);
    expect(onPass).toHaveBeenCalledTimes(1);
    expect(down.prevented).toBe(true);
  });

  it('handles typing (including P), backspace, Enter/ArrowDown lock, empty dismiss, and ArrowUp summon', () => {
    const onAnswerChange = vi.fn();
    const onLockAnswer = vi.fn();
    const onSkip = vi.fn();
    const setDismissed = vi.fn();

    // Typing uppercases allowed characters, including P while keyboard is open.
    handleClueKeyDown(
      makeKey('p'),
      makeState({ showKeyboard: true, keyboardVisible: true, answer: '', onAnswerChange, onSkip }),
    );
    expect(onAnswerChange).toHaveBeenCalledWith('P');
    expect(onSkip).not.toHaveBeenCalled();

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

    // ArrowDown and Enter with text lock; ArrowDown or Escape while empty dismisses.
    handleClueKeyDown(
      makeKey('ArrowDown'),
      makeState({ showKeyboard: true, keyboardVisible: true, answer: 'PARIS', onAnswerChange, onLockAnswer, setDismissed }),
    );
    expect(onLockAnswer).toHaveBeenCalledWith('PARIS');
    expect(setDismissed).not.toHaveBeenCalled();

    const enterLock = makeKey('Enter');
    handleClueKeyDown(
      enterLock,
      makeState({ showKeyboard: true, keyboardVisible: true, answer: 'PARIS', onAnswerChange, onLockAnswer }),
    );
    expect(onLockAnswer).toHaveBeenCalledTimes(2);
    expect(enterLock.prevented).toBe(true);

    handleClueKeyDown(
      makeKey('ArrowDown'),
      makeState({ showKeyboard: true, keyboardVisible: true, answer: '', onAnswerChange, onLockAnswer, setDismissed }),
    );
    expect(setDismissed).toHaveBeenCalledWith(true);

    handleClueKeyDown(
      makeKey('Escape'),
      makeState({ showKeyboard: true, keyboardVisible: true, answer: '', onAnswerChange, setDismissed }),
    );
    expect(setDismissed).toHaveBeenCalledTimes(2);

    // ArrowUp and Space re-summon a dismissed keyboard.
    handleClueKeyDown(
      makeKey('ArrowUp'),
      makeState({ showKeyboard: true, dismissed: true, onAnswerChange, setDismissed }),
    );
    expect(setDismissed).toHaveBeenCalledWith(false);

    handleClueKeyDown(
      makeKey(' '),
      makeState({ showKeyboard: true, dismissed: true, onAnswerChange, setDismissed }),
    );
    expect(setDismissed).toHaveBeenLastCalledWith(false);
  });

  it('unlocks locked answers with ArrowUp/Space and dismisses expired clues with Space/Enter/ArrowDown', () => {
    const onUnlockAnswer = vi.fn();
    const onDismiss = vi.fn();

    const up = makeKey('ArrowUp');
    handleClueKeyDown(up, makeState({ onUnlockAnswer }));
    expect(onUnlockAnswer).toHaveBeenCalledTimes(1);
    expect(up.prevented).toBe(true);

    const spaceUnlock = makeKey(' ');
    handleClueKeyDown(spaceUnlock, makeState({ onUnlockAnswer }));
    expect(onUnlockAnswer).toHaveBeenCalledTimes(2);
    expect(spaceUnlock.prevented).toBe(true);

    for (const key of [' ', 'Enter', 'ArrowDown']) {
      const ev = makeKey(key);
      handleClueKeyDown(ev, makeState({ onDismiss }));
      expect(ev.prevented).toBe(true);
    }
    expect(onDismiss).toHaveBeenCalledTimes(3);
  });

  it('re-summons a dismissed keyboard when typing valid input and filters non-digits in number mode', () => {
    const onAnswerChange = vi.fn();
    const setDismissed = vi.fn();

    // Non-digit on a dismissed number keyboard (e.g. Final Wager / Join Game) is ignored.
    handleClueKeyDown(
      makeKey('a'),
      makeState({ showKeyboard: true, dismissed: true, keyboardType: 'number', onAnswerChange, setDismissed }),
    );
    expect(onAnswerChange).not.toHaveBeenCalled();
    expect(setDismissed).not.toHaveBeenCalled();

    // Digit pops up the keyboard and inserts the digit.
    handleClueKeyDown(
      makeKey('5'),
      makeState({ showKeyboard: true, dismissed: true, keyboardType: 'number', onAnswerChange, setDismissed }),
    );
    expect(setDismissed).toHaveBeenCalledWith(false);
    expect(onAnswerChange).toHaveBeenCalledWith('5');
  });

  it('ignores modified keys and action repeats while allowing Backspace repeats', () => {
    const onBuzz = vi.fn();
    const onAnswerChange = vi.fn();

    handleClueKeyDown(makeKey('ArrowUp', { repeat: true }), makeState({ canBuzz: true, onBuzz }));
    handleClueKeyDown(makeKey('ArrowUp', { metaKey: true }), makeState({ canBuzz: true, onBuzz }));
    expect(onBuzz).not.toHaveBeenCalled();

    handleClueKeyDown(
      makeKey('Backspace', { repeat: true }),
      makeState({ showKeyboard: true, keyboardVisible: true, answer: 'AB', onAnswerChange }),
    );
    expect(onAnswerChange).toHaveBeenCalledWith('A');
  });
});
