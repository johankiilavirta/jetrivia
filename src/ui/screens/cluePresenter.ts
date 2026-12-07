export interface PresentedClueText {
  presenter: string | null;
  clueText: string;
}

/**
 * Imported video clues commonly begin with production metadata such as
 * "(Bill Nye presents the clue.)". Keep that direction out of the clue copy
 * while retaining the speaker as a compact label. Other parentheticals are
 * part of the clue and must remain untouched.
 */
export function splitPresenterClueText(text: string): PresentedClueText {
  const prefix = text.match(/^\(\s*([^)]*?)\)\s*/);
  if (!prefix?.[1]) return { presenter: null, clueText: text };

  const direction = prefix[1];
  const introducedPresenter = direction.match(
    /^(?:Hi,\s*)?I'm\s+(.+?)\s+(?:from|with)\b.*\[(?:he|she|they)\s+present(?:s)?\b/i,
  );
  const directPresenter = direction.match(/^(.+?)\s+present(?:s)?\b/i);
  let presenter = (introducedPresenter?.[1] ?? directPresenter?.[1] ?? '').trim();
  if (!presenter) return { presenter: null, clueText: text };

  // One legacy direction describes an animation before naming its speaker.
  // Avoid turning that full stage direction into an enormous badge.
  if (presenter.length > 64) {
    presenter = presenter.match(/\bas\s+(.+)$/i)?.[1]?.trim() ?? '';
  }

  presenter = presenter.replace(/[\s,;:.]+$/, '');
  const clueText = text.slice(prefix[0].length).trim();
  if (!presenter || !clueText) return { presenter: null, clueText: text };

  return { presenter, clueText };
}
