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

  return require('../utils/Device');
};

const originalScreen = Object.getOwnPropertyDescriptor(window, 'screen');
const originalWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
const originalHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');

const withDisplay = ({ screen, view }) => {
  Object.defineProperty(window, 'screen', { configurable: true, value: screen ? { width: screen[0], height: screen[1] } : undefined });
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: view[0] });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: view[1] });
};

afterEach(() => {
  Object.defineProperty(window, 'screen', originalScreen);
  Object.defineProperty(window, 'innerWidth', originalWidth);
  Object.defineProperty(window, 'innerHeight', originalHeight);
  jest.dontMock('../utils/Persist');
});

describe('which screens take the larger reading sizes', () => {
  it('leaves a phone out, upright or on its side', () => {
    const { isLargeScreen } = loadDeviceUtils();
    withDisplay({ screen: [412, 892], view: [411, 891] });
    expect(isLargeScreen()).toBe(false);
    // Android turns the screen's numbers with the device, iOS keeps them upright.
    withDisplay({ screen: [932, 430], view: [932, 430] });
    expect(isLargeScreen()).toBe(false);
    withDisplay({ screen: [430, 932], view: [932, 430] });
    expect(isLargeScreen()).toBe(false);
  });

  it('still leaves a phone out while its keyboard is open', () => {
    const { isLargeScreen } = loadDeviceUtils();
    withDisplay({ screen: [412, 892], view: [411, 300] });
    expect(isLargeScreen()).toBe(false);
  });

  it('draws the line at a shorter side of 600 px, where the orientation lock draws it', () => {
    const { isLargeScreen } = loadDeviceUtils();
    withDisplay({ screen: [599, 960], view: [599, 960] });
    expect(isLargeScreen()).toBe(false);
    withDisplay({ screen: [960, 599], view: [960, 599] });
    expect(isLargeScreen()).toBe(false);
    withDisplay({ screen: [600, 960], view: [600, 960] });
    expect(isLargeScreen()).toBe(true);
    withDisplay({ screen: [960, 600], view: [960, 600] });
    expect(isLargeScreen()).toBe(true);
  });

  it('takes a tablet, upright or on its side', () => {
    const { isLargeScreen } = loadDeviceUtils();
    withDisplay({ screen: [600, 960], view: [600, 960] });
    expect(isLargeScreen()).toBe(true);
    withDisplay({ screen: [1280, 800], view: [1280, 800] });
    expect(isLargeScreen()).toBe(true);
  });

  it('does not change its mind while a tablet is typing or sharing its screen', () => {
    const { isLargeScreen } = loadDeviceUtils();
    // Measured on the emulator: the keyboard leaves 272 px of a 600 px tall screen.
    withDisplay({ screen: [960, 600], view: [960, 272] });
    expect(isLargeScreen()).toBe(true);
    withDisplay({ screen: [1280, 800], view: [640, 380] });
    expect(isLargeScreen()).toBe(true);
  });

  it('takes a desktop however small its window', () => {
    const { isLargeScreen } = loadDeviceUtils();
    withDisplay({ screen: [1920, 1080], view: [900, 400] });
    expect(isLargeScreen()).toBe(true);
  });

  it('goes by the window when the screen answers for another display', () => {
    const { isLargeScreen } = loadDeviceUtils();
    // iPhone Duo: the outer display's numbers while the inner one is in use.
    withDisplay({ screen: [466, 678], view: [951, 669] });
    expect(isLargeScreen()).toBe(true);
    withDisplay({ screen: [466, 678], view: [466, 678] });
    expect(isLargeScreen()).toBe(false);
  });

  it('goes by the window when the screen says nothing', () => {
    const { isLargeScreen } = loadDeviceUtils();
    withDisplay({ screen: null, view: [375, 812] });
    expect(isLargeScreen()).toBe(false);
    withDisplay({ screen: null, view: [820, 1180] });
    expect(isLargeScreen()).toBe(true);
    withDisplay({ screen: [0, 0], view: [820, 1180] });
    expect(isLargeScreen()).toBe(true);
  });
});
