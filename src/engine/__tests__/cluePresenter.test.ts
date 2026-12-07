import { describe, expect, it } from 'vitest';
import { splitPresenterClueText } from '../../ui/screens/cluePresenter.js';

describe('presenter clue text', () => {
  it('separates a standard presenter direction from the clue', () => {
    expect(splitPresenterClueText(
      '(Bill Nye presents the clue.) This gas appears on the Keeling Curve',
    )).toEqual({
      presenter: 'Bill Nye',
      clueText: 'This gas appears on the Keeling Curve',
    });
  });

  it('supports multiple presenters', () => {
    expect(splitPresenterClueText(
      '(Carl Reiner & Mel Brooks present the clue.) You need this many points',
    )).toEqual({
      presenter: 'Carl Reiner & Mel Brooks',
      clueText: 'You need this many points',
    });
  });

  it('removes presentation locations and actions from the label', () => {
    expect(splitPresenterClueText(
      '(Sarah of the Clue Crew presents from the Smithsonian.) This object is on display',
    )).toEqual({
      presenter: 'Sarah of the Clue Crew',
      clueText: 'This object is on display',
    });
  });

  it('extracts a presenter from a station introduction', () => {
    expect(splitPresenterClueText(
      "(Hi, I'm Bill Ritter from New York's ABC7 [He presents from Queens, NY].) This borough is on Long Island",
    )).toEqual({
      presenter: 'Bill Ritter',
      clueText: 'This borough is on Long Island',
    });
  });

  it('does not span multiple parenthetical directions to find a presenter', () => {
    const text = '(Ken introduces the category.)(David Remnick presents the clue.) This magazine began in 1925';
    expect(splitPresenterClueText(text)).toEqual({ presenter: null, clueText: text });
  });

  it('leaves non-presenter parentheticals in the clue copy', () => {
    const text = '(Shown is a map of Europe.) This capital is on the Danube';
    expect(splitPresenterClueText(text)).toEqual({ presenter: null, clueText: text });
  });

  it('does not remove a direction when no clue follows it', () => {
    const text = '(Bill Nye presents the clue.)';
    expect(splitPresenterClueText(text)).toEqual({ presenter: null, clueText: text });
  });
});
