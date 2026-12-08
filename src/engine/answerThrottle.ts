/**
 * Leading+trailing throttle for answer keystrokes, so typing doesn't flood slow
 * transports. Each send carries the full text, so skipped updates lose nothing.
 * When the server's typing timer locks an answer, the last <intervalMs of
 * typing can be lost; a player's own LOCK_ANSWER carries the full text.
 */
export interface KeystrokeThrottle {
  update(text: string): void;
  flush(): void;
  cancel(): void;
}

export function createKeystrokeThrottle(
  send: (text: string) => void,
  intervalMs = 250,
): KeystrokeThrottle {
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let pending: string | null = null;

  function startInterval(): void {
    timerId = setTimeout(() => {
      timerId = null;
      if (pending != null) {
        const text = pending;
        pending = null;
        send(text);
        startInterval();
      }
    }, intervalMs);
  }

  return {
    update(text: string): void {
      if (timerId == null) {
        send(text);
        startInterval();
      } else {
        pending = text;
      }
    },
    flush(): void {
      if (timerId != null) {
        clearTimeout(timerId);
        timerId = null;
      }
      if (pending != null) {
        const text = pending;
        pending = null;
        send(text);
      }
    },
    cancel(): void {
      if (timerId != null) {
        clearTimeout(timerId);
        timerId = null;
      }
      pending = null;
    },
  };
}
