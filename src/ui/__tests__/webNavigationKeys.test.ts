import { describe, expect, it, vi } from 'vitest';
import {
  handleWebNavigationKeyDown,
  type WebKeyEventLike,
  type WebNavigationKeyActions,
} from '../hooks/webNavigationKeys';

function makeEvent(
  key: string,
  overrides: Partial<WebKeyEventLike> = {},
): WebKeyEventLike & { prevented: boolean } {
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

function fakeTarget(matches: string[], isContentEditable = false): EventTarget {
  return {
    isContentEditable,
    closest(selector: string) {
      return matches.some(token => selector.includes(token)) ? {} : null;
    },
  } as unknown as EventTarget;
}

describe('handleWebNavigationKeyDown', () => {
  it('routes arrows, Enter, and Escape and calls preventDefault', () => {
    const actions: WebNavigationKeyActions = {
      left: vi.fn(),
      right: vi.fn(),
      up: vi.fn(),
      down: vi.fn(),
      enter: vi.fn(),
      escape: vi.fn(),
    };

    const cases: Array<[string, keyof WebNavigationKeyActions]> = [
      ['ArrowLeft', 'left'],
      ['ArrowRight', 'right'],
      ['ArrowUp', 'up'],
      ['ArrowDown', 'down'],
      ['Enter', 'enter'],
      ['Escape', 'escape'],
    ];

    for (const [key, slot] of cases) {
      const ev = makeEvent(key);
      expect(handleWebNavigationKeyDown(ev, actions)).toBe(true);
      expect(ev.prevented).toBe(true);
      expect(actions[slot]).toHaveBeenCalledTimes(1);
    }
  });

  it('ignores repeats, modifiers, composing, and already-prevented events', () => {
    const left = vi.fn();
    const blocked: Array<Partial<WebKeyEventLike>> = [
      { repeat: true },
      { defaultPrevented: true },
      { isComposing: true },
      { altKey: true },
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
    ];

    for (const overrides of blocked) {
      const ev = makeEvent('ArrowLeft', overrides);
      expect(handleWebNavigationKeyDown(ev, { left })).toBe(false);
      expect(ev.prevented).toBe(false);
    }
    expect(left).not.toHaveBeenCalled();
  });

  it('ignores editable targets for all keys and interactive controls for Enter only', () => {
    const left = vi.fn();
    const enter = vi.fn();

    const inputEv = makeEvent('ArrowLeft', { target: fakeTarget(['input']) });
    expect(handleWebNavigationKeyDown(inputEv, { left })).toBe(false);
    expect(left).not.toHaveBeenCalled();

    const editableEv = makeEvent('Escape', { target: fakeTarget([], true) });
    expect(handleWebNavigationKeyDown(editableEv, { escape: left })).toBe(false);
    expect(left).not.toHaveBeenCalled();

    const buttonEnterEv = makeEvent('Enter', { target: fakeTarget(['[role="button"]']) });
    expect(handleWebNavigationKeyDown(buttonEnterEv, { enter })).toBe(false);
    expect(enter).not.toHaveBeenCalled();

    const buttonArrowEv = makeEvent('ArrowLeft', { target: fakeTarget(['[role="button"]']) });
    expect(handleWebNavigationKeyDown(buttonArrowEv, { left })).toBe(true);
    expect(left).toHaveBeenCalledTimes(1);
  });

  it('skips preventDefault when a guarded action returns false', () => {
    const down = vi.fn(() => false);
    const ev = makeEvent('ArrowDown');
    expect(handleWebNavigationKeyDown(ev, { down })).toBe(false);
    expect(down).toHaveBeenCalledTimes(1);
    expect(ev.prevented).toBe(false);
  });
});
