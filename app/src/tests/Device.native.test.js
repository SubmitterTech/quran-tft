const fs = require('fs');
const path = require('path');

const loadDeviceUtils = () => {
  jest.resetModules();

  jest.doMock('@capacitor/device', () => ({
    Device: { getInfo: jest.fn(), getLanguageCode: jest.fn() }
  }));
  jest.doMock('@capacitor/clipboard', () => ({
    Clipboard: { write: jest.fn().mockResolvedValue(undefined) }
  }));
  jest.doMock('@capacitor/core', () => ({
    SystemBars: { setStyle: jest.fn() },
    SystemBarsStyle: { Light: 'LIGHT', Dark: 'DARK' },
    SystemBarType: { StatusBar: 'StatusBar' }
  }));
  jest.doMock('@capacitor/screen-orientation', () => ({
    ScreenOrientation: { lock: jest.fn(), unlock: jest.fn() }
  }));
  jest.doMock('@capacitor/haptics', () => ({
    Haptics: { impact: jest.fn().mockResolvedValue(undefined) },
    ImpactStyle: { Light: 'LIGHT', Medium: 'MEDIUM', Heavy: 'HEAVY' }
  }));
  jest.doMock('../utils/Persist', () => ({ persistSet: jest.fn() }));

  const { Device } = require('@capacitor/device');
  return { Device, ...require('../utils/Device') };
};

const mark = () => document.documentElement.getAttribute('data-native');

afterEach(() => {
  document.documentElement.removeAttribute('data-native');
  jest.restoreAllMocks();
});

describe('the page is told which app it is in', () => {
  test.each(['ios', 'android'])('in the %s app, by the time the platform is known', async (name) => {
    const { Device, initPlatform, isNative } = loadDeviceUtils();
    Device.getInfo.mockResolvedValue({ platform: name });
    expect(mark()).toBeNull();
    await initPlatform();
    expect(isNative()).toBe(true);
    expect(mark()).toBe(name);
  });

  test('and is left unmarked on the web', async () => {
    const { Device, initPlatform, isNative } = loadDeviceUtils();
    Device.getInfo.mockResolvedValue({ platform: 'web' });
    await initPlatform();
    expect(isNative()).toBe(false);
    expect(mark()).toBeNull();
  });

  test('and when the platform cannot be read, where it is taken for the web', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const { Device, initPlatform, isNative } = loadDeviceUtils();
    Device.getInfo.mockRejectedValue(new Error('no bridge'));
    await initPlatform();
    expect(isNative()).toBe(false);
    expect(mark()).toBeNull();
  });

  test('a mark left by an earlier start is taken off on the web', async () => {
    document.documentElement.setAttribute('data-native', 'ios');
    const { Device, initPlatform } = loadDeviceUtils();
    Device.getInfo.mockResolvedValue({ platform: 'web' });
    await initPlatform();
    expect(mark()).toBeNull();
  });
});

describe('the stylesheet', () => {
  // jsdom applies no stylesheet, so what the rule does is seen in the apps themselves. This only
  // holds that it is there, for the apps alone, in both of the forms the web views need.
  const source = path.join(__dirname, '..');
  const sheets = (folder) => fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'translations' ? [] : sheets(full);
    }
    return entry.name.endsWith('.css') ? [full] : [];
  });
  // Every rule of a sheet: its selectors, what it sets, and how deep inside other blocks it stands.
  const rulesOf = (file) => {
    const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((found) => {
      const before = css.slice(0, found.index);
      return {
        selectors: found[1].split(',').map((one) => one.trim()),
        body: found[2].replace(/\s+/g, ' ').trim(),
        depth: (before.match(/\{/g) || []).length - (before.match(/\}/g) || []).length
      };
    });
  };
  const rules = rulesOf(path.join(source, 'index.css'));
  const naming = (word) => rules.filter((rule) => rule.body.includes(word) || rule.selectors.some((one) => one.includes(word)));

  test('takes the scroll bars away from every box of the apps, in the standard form', () => {
    const found = naming('scrollbar-width');
    expect(found).toHaveLength(1);
    expect(found[0].selectors.sort()).toEqual(['html[data-native]', 'html[data-native] *']);
    expect(found[0].body).toMatch(/(^|; )scrollbar-width: none;/);
    // Under no condition of its own: not inside a media query or any other block.
    expect(found[0].depth).toBe(0);
  });

  test('and in the form the web views of Android and of older iOS know', () => {
    const found = naming('::-webkit-scrollbar');
    expect(found).toHaveLength(1);
    expect(found[0].selectors.sort()).toEqual(['html[data-native] *::-webkit-scrollbar', 'html[data-native]::-webkit-scrollbar']);
    expect(found[0].body).toMatch(/(^|; )display: none;/);
    expect(found[0].depth).toBe(0);
  });

  test('and nowhere outside the apps, in any stylesheet of the app', () => {
    const files = sheets(source);
    expect(files.map((file) => path.relative(source, file))).toContain('index.css');
    expect(files.length).toBeGreaterThan(1);
    const bars = files.flatMap(rulesOf).filter((rule) => /scrollbar/.test(rule.body + rule.selectors.join(' ')));
    expect(bars).toHaveLength(2);
    expect(bars.every((rule) => rule.selectors.every((one) => one.startsWith('html[data-native]')))).toBe(true);
  });
});
