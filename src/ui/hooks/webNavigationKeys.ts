export type KeyAction = (() => boolean | void) | null | undefined;

export interface WebNavigationKeyActions {
  left?: KeyAction;
  right?: KeyAction;
  up?: KeyAction;
  down?: KeyAction;
  enter?: KeyAction;
  escape?: KeyAction;
}

export interface WebKeyEventLike {
  key: string;
  defaultPrevented?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  target?: EventTarget | null;
  preventDefault: () => void;
}

const EDITABLE_SELECTOR = 'input, textarea, select, [role="slider"]';
const INTERACTIVE_SELECTOR = 'button, a, [role="button"], [role="switch"]';

interface ElementLike {
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
}

function asElement(target: EventTarget | null | undefined): ElementLike | null {
  if (!target || typeof target !== 'object') return null;
  if (typeof HTMLElement !== 'undefined') {
    return target instanceof HTMLElement ? target : null;
  }
  return 'closest' in target ? (target as ElementLike) : null;
}

function isEditableTarget(target: EventTarget | null | undefined): boolean {
  const el = asElement(target);
  return Boolean(
    el && (el.isContentEditable || el.closest?.(EDITABLE_SELECTOR) != null),
  );
}

function isInteractiveTarget(target: EventTarget | null | undefined): boolean {
  const el = asElement(target);
  return Boolean(el && el.closest?.(INTERACTIVE_SELECTOR) != null);
}

function actionForKey(key: string, actions: WebNavigationKeyActions): KeyAction {
  switch (key) {
    case 'ArrowLeft':
      return actions.left;
    case 'ArrowRight':
      return actions.right;
    case 'ArrowUp':
      return actions.up;
    case 'ArrowDown':
      return actions.down;
    case 'Enter':
      return actions.enter;
    case 'Escape':
      return actions.escape;
    default:
      return null;
  }
}

/** Pure key dispatcher for web navigation shortcuts. Returns true if handled. */
export function handleWebNavigationKeyDown(
  event: WebKeyEventLike,
  actions: WebNavigationKeyActions | null,
): boolean {
  if (!actions) return false;
  if (
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return false;
  }
  if (isEditableTarget(event.target)) return false;
  if (event.key === 'Enter' && isInteractiveTarget(event.target)) return false;

  const action = actionForKey(event.key, actions);
  if (!action) return false;

  if (action() === false) return false;
  event.preventDefault();
  return true;
}
