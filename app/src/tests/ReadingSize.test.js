import { getReadingScale, readingOffsetAtLeast, readingScript, readingStepIndex, startingReadingOffset } from '../utils/Theme';

describe('reading size steps', () => {
  it('starts every script on the size the app always had', () => {
    ['en', 'tr', 'ru', 'ta', 'fa', undefined].forEach((lang) => {
      expect(getReadingScale(lang, 0)).toBe(1);
    });
  });

  it('keeps a choice within the steps of the script being read', () => {
    expect(getReadingScale('en', 3)).toBe(1.5);
    expect(getReadingScale('en', 9)).toBe(1.5);
    expect(getReadingScale('en', -5)).toBe(0.9);
    expect(getReadingScale('ta', 3)).toBe(1.3);
    // The same choice, read in a script with fewer steps above the normal one.
    expect(getReadingScale('fa', 3)).toBe(1.2);
    expect(getReadingScale('fa', -2)).toBe(0.65);
  });

  it('falls back to the normal step when the stored value is not a number', () => {
    expect(readingStepIndex('en', 'abc')).toBe(1);
    expect(readingStepIndex('en', undefined)).toBe(1);
    expect(readingStepIndex('fa', null)).toBe(2);
    expect(readingStepIndex('en', '2')).toBe(3);
  });

  it('starts a reader at the step of the system font size they had', () => {
    expect(readingOffsetAtLeast('de', 0.85)).toBe(-1);
    expect(readingOffsetAtLeast('de', 1)).toBe(0);
    expect(readingOffsetAtLeast('de', 1.15)).toBe(1);
    expect(readingOffsetAtLeast('de', 1.3)).toBe(2);
    expect(readingOffsetAtLeast('de', 1.5)).toBe(3);
    expect(readingOffsetAtLeast('fa', 1)).toBe(0);
    expect(readingOffsetAtLeast('ta', 1.3)).toBe(3);
  });

  it('never starts a reader at smaller text than they had, as far as the steps go', () => {
    // Between two steps the larger one is taken, however close the smaller is.
    expect(readingOffsetAtLeast('de', 1.1)).toBe(1);
    expect(readingOffsetAtLeast('de', 1.2)).toBe(2);
    expect(readingOffsetAtLeast('de', 1.4)).toBe(3);
    expect(readingOffsetAtLeast('ta', 1.15)).toBe(2);
    expect(readingOffsetAtLeast('fa', 1.05)).toBe(1);
    // A size that is a step in all but name stays on it.
    expect(readingOffsetAtLeast('de', 1.0000001)).toBe(0);
    expect(readingOffsetAtLeast('de', 1.02)).toBe(0);
    // Past the last step there is nothing larger to give.
    expect(readingOffsetAtLeast('de', 1.8)).toBe(3);
    expect(readingOffsetAtLeast('de', 2)).toBe(3);
    expect(readingOffsetAtLeast('ta', 2)).toBe(3);
    expect(readingOffsetAtLeast('fa', 1.3)).toBe(2);
    // Below the first step the first step is the nearest that is not smaller.
    expect(readingOffsetAtLeast('de', 0.8)).toBe(-1);
  });

  it('takes a system size it cannot read as the normal step', () => {
    ['en', 'ta', 'fa'].forEach((lang) => {
      expect(readingOffsetAtLeast(lang, NaN)).toBe(0);
      expect(readingOffsetAtLeast(lang, undefined)).toBe(0);
    });
  });

  it('starts a reader who has made no choice at the normal step, unless Android kept a system size', () => {
    ['en', 'ta', 'fa'].forEach((lang) => {
      expect(startingReadingOffset(lang, NaN)).toBe(0);
      expect(startingReadingOffset(lang, 0)).toBe(0);
      expect(startingReadingOffset(lang, -1)).toBe(0);
      expect(startingReadingOffset(lang, 1)).toBe(0);
    });
    expect(startingReadingOffset('de', 1.3)).toBe(2);
    expect(startingReadingOffset('de', 2)).toBe(3);
  });

  it('reads one kept system size in the steps of whichever language is on screen', () => {
    // 1.15: one step up in Latin, the 1.2 step in Tamil and in Persian.
    expect(getReadingScale('en', startingReadingOffset('en', 1.15))).toBe(1.15);
    expect(getReadingScale('ta', startingReadingOffset('ta', 1.15))).toBe(1.2);
    expect(getReadingScale('fa', startingReadingOffset('fa', 1.15))).toBe(1.2);
    // 1.3: the steps that hold it, and Persian's last.
    expect(getReadingScale('en', startingReadingOffset('en', 1.3))).toBe(1.3);
    expect(getReadingScale('ta', startingReadingOffset('ta', 1.3))).toBe(1.3);
    expect(getReadingScale('fa', startingReadingOffset('fa', 1.3))).toBe(1.2);
  });

  it('knows which steps a language reads in', () => {
    expect(['en', 'tr', 'ru', 'de', undefined].map(readingScript)).toEqual(['latin', 'latin', 'latin', 'latin', 'latin']);
    expect(['fa', 'FA', 'fa-IR'].map(readingScript)).toEqual(['fa', 'fa', 'fa']);
    expect(readingScript('ta')).toBe('ta');
    ['en', 'fa', 'fa-IR', 'ta'].forEach((lang) => {
      expect(getReadingScale(lang, 9)).toBe(getReadingScale(readingScript(lang) === 'latin' ? 'en' : readingScript(lang), 9));
    });
  });
});
