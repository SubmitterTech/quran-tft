import { AUTO_HYPHEN_STORAGE_KEY, RETIRED_AUTO_HYPHEN_STORAGE_KEY, readAutoHyphenation } from '../utils/Hyphenation';

beforeEach(() => {
  localStorage.clear();
});

describe('whether hyphenation is on', () => {
  it('is on for a reader who has made no choice', () => {
    expect(readAutoHyphenation()).toBe(true);
  });

  it('is on for a reader whose app had stored "off" by itself under the old name', () => {
    expect([AUTO_HYPHEN_STORAGE_KEY, RETIRED_AUTO_HYPHEN_STORAGE_KEY]).toEqual(['qurantft-ah2', 'qurantft-ah']);
    localStorage.setItem(RETIRED_AUTO_HYPHEN_STORAGE_KEY, 'false');
    expect(readAutoHyphenation()).toBe(true);
  });

  it('follows the choice the reader makes from here on', () => {
    localStorage.setItem(AUTO_HYPHEN_STORAGE_KEY, 'false');
    expect(readAutoHyphenation()).toBe(false);
    localStorage.setItem(AUTO_HYPHEN_STORAGE_KEY, 'true');
    expect(readAutoHyphenation()).toBe(true);
    // The old name no longer has a say either way.
    localStorage.setItem(AUTO_HYPHEN_STORAGE_KEY, 'false');
    localStorage.setItem(RETIRED_AUTO_HYPHEN_STORAGE_KEY, 'true');
    expect(readAutoHyphenation()).toBe(false);
  });

  it('counts a value it cannot read as no choice', () => {
    localStorage.setItem(AUTO_HYPHEN_STORAGE_KEY, '{not json');
    expect(readAutoHyphenation()).toBe(true);
  });
});
