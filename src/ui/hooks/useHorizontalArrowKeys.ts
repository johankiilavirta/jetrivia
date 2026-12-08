import { useEffect } from 'react';
import { Platform } from 'react-native';

type ArrowAction = (() => void) | null;

export function useHorizontalArrowKeys(onLeft: ArrowAction, onRight: ArrowAction = onLeft) {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || (!onLeft && !onRight)) return;

    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if (event.defaultPrevented || event.repeat || event.isComposing ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target;
      if (target instanceof HTMLElement &&
          (target.isContentEditable || target.closest('input, textarea, select, [role="slider"]'))) return;

      const action = event.key === 'ArrowLeft' ? onLeft : onRight;
      if (action) {
        event.preventDefault();
        action();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onLeft, onRight]);
}
