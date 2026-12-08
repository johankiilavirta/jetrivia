import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import {
  handleWebNavigationKeyDown,
  type WebNavigationKeyActions,
} from './webNavigationKeys';

export type { KeyAction, WebKeyEventLike, WebNavigationKeyActions } from './webNavigationKeys';
export { handleWebNavigationKeyDown } from './webNavigationKeys';

/**
 * Binds directional arrow, Enter, and Escape shortcuts on web while keeping
 * the window listener stable across renders via a ref.
 */
export function useWebNavigationKeys(actions: WebNavigationKeyActions | null): void {
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  const active = Boolean(
    actions &&
    (actions.left || actions.right || actions.up || actions.down || actions.enter || actions.escape),
  );

  useEffect(() => {
    if (
      !active ||
      Platform.OS !== 'web' ||
      typeof window === 'undefined' ||
      typeof window.addEventListener !== 'function'
    ) {
      return;
    }

    const handleKey = (event: KeyboardEvent) => {
      handleWebNavigationKeyDown(event, actionsRef.current);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [active]);
}
