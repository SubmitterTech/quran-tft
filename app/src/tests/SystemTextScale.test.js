const READING_SIZE_KEY = 'qurantft-rs';
const SYSTEM_SCALE_KEY = 'qurantft-sts';

// Each load is a fresh copy of the module with its own platform and its own text-zoom plugin.
const loadTheme = ({ platform, preferred }) => {
  jest.resetModules();

  const getPreferred = typeof preferred === 'function'
    ? jest.fn(preferred)
    : jest.fn(() => Promise.resolve({ value: preferred }));
  const persistSet = jest.fn((key, value) => localStorage.setItem(key, String(value)));

  jest.doMock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => platform } }));
  jest.doMock('@capacitor/text-zoom', () => ({ TextZoom: { getPreferred } }), { virtual: true });
  jest.doMock('../utils/Persist', () => ({ persistSet }));

  const theme = require('../utils/Theme');
  return { ...theme, getPreferred, persistSet };
};

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  jest.dontMock('@capacitor/core');
  jest.dontMock('@capacitor/text-zoom');
  jest.dontMock('../utils/Persist');
});

describe('the system font size Android readers had', () => {
  it('is kept once on Android, under the names the app reads', async () => {
    const { primeSystemTextScale, getPreferred, persistSet, READING_SIZE_STORAGE_KEY, SYSTEM_TEXT_SCALE_STORAGE_KEY } = loadTheme({ platform: 'android', preferred: 1.3 });
    expect([READING_SIZE_STORAGE_KEY, SYSTEM_TEXT_SCALE_STORAGE_KEY]).toEqual([READING_SIZE_KEY, SYSTEM_SCALE_KEY]);

    await primeSystemTextScale();
    expect(getPreferred).toHaveBeenCalledTimes(1);
    expect(persistSet).toHaveBeenCalledWith(SYSTEM_SCALE_KEY, '1.3');
    expect(localStorage.getItem(SYSTEM_SCALE_KEY)).toBe('1.3');
    // The reader's own choice is not written for them.
    expect(localStorage.getItem(READING_SIZE_KEY)).toBeNull();

    await primeSystemTextScale();
    expect(getPreferred).toHaveBeenCalledTimes(1);
  });

  it('is not asked for once the reader has a size of their own', async () => {
    localStorage.setItem(READING_SIZE_KEY, '0');
    const { primeSystemTextScale, getPreferred, persistSet } = loadTheme({ platform: 'android', preferred: 2 });
    await primeSystemTextScale();
    expect(getPreferred).not.toHaveBeenCalled();
    expect(persistSet).not.toHaveBeenCalled();
  });

  it('is not asked for on iOS or on the web', async () => {
    for (const platform of ['ios', 'web']) {
      const { primeSystemTextScale, getPreferred, persistSet } = loadTheme({ platform, preferred: 1.5 });
      await primeSystemTextScale();
      expect(getPreferred).not.toHaveBeenCalled();
      expect(persistSet).not.toHaveBeenCalled();
    }
  });

  it('keeps nothing when the answer is not a size', async () => {
    for (const preferred of [undefined, 'large', 0, -1, NaN]) {
      const { primeSystemTextScale, persistSet } = loadTheme({ platform: 'android', preferred });
      await primeSystemTextScale();
      expect(persistSet).not.toHaveBeenCalled();
    }
  });

  it('lets the app start when the plugin fails', async () => {
    const { primeSystemTextScale, persistSet } = loadTheme({ platform: 'android', preferred: () => Promise.reject(new Error('no bridge')) });
    await expect(primeSystemTextScale()).resolves.toBeUndefined();
    expect(persistSet).not.toHaveBeenCalled();
  });
});
