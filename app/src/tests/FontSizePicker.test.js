import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { FontSizePicker, colorThemes } from '../utils/Theme';

// jsdom has no canvas and no ResizeObserver. Each test says what the canvas measures: how far the
// large letter hangs below its baseline, or nothing at all. (Mocks are reset before every test,
// so this is set up inside the test, not once for the file.)
const observers = [];

const withCanvas = (descent) => {
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => (
    descent === null ? null : { measureText: () => ({ actualBoundingBoxDescent: descent }) }
  ));
};

beforeEach(() => {
  observers.length = 0;
  window.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback;
      this.disconnected = false;
      observers.push(this);
    }

    observe() {}

    disconnect() {
      this.disconnected = true;
    }
  };
  withCanvas(null);
});

afterEach(() => {
  delete window.ResizeObserver;
  jest.restoreAllMocks();
});

const renderPicker = async (props) => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const onChange = jest.fn();
  await act(async () => {
    root.render(<FontSizePicker theme="sky" colors={colorThemes} lang="tr" font="font-normal" offset={0} onChange={onChange} {...props} />);
  });
  const smaller = container.querySelector('[aria-label="Smaller text"]');
  const larger = container.querySelector('[aria-label="Larger text"]');
  const group = container.querySelector('[role="radiogroup"]');
  const steps = [...container.querySelectorAll('[role="radio"]')];
  const rerender = async (next) => {
    await act(async () => {
      root.render(<FontSizePicker theme="sky" colors={colorThemes} lang="tr" font="font-normal" offset={0} onChange={onChange} {...props} {...next} />);
    });
  };
  const close = () => {
    act(() => root.unmount());
    container.remove();
  };
  return { container, onChange, smaller, larger, group, steps, rerender, close };
};

const press = (element, key, modifiers = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
  act(() => {
    element.dispatchEvent(event);
  });
  return event;
};

describe('reading size control', () => {
  it('shows the step in use and lets the keys and the steps change it', async () => {
    const { onChange, smaller, larger, steps, close } = await renderPicker();
    expect(steps.map((step) => step.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false', 'false', 'false']);

    act(() => larger.click());
    expect(onChange).toHaveBeenLastCalledWith(1);
    act(() => smaller.click());
    expect(onChange).toHaveBeenLastCalledWith(-1);
    act(() => steps[4].click());
    expect(onChange).toHaveBeenLastCalledWith(3);

    onChange.mockClear();
    act(() => steps[1].click());
    expect(onChange).not.toHaveBeenCalled();
    close();
  });

  it('counts the choice from the normal step of the script being read', async () => {
    const { onChange, larger, steps, close } = await renderPicker({ lang: 'fa' });
    expect(steps.map((step) => step.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true', 'false', 'false']);
    act(() => larger.click());
    expect(onChange).toHaveBeenLastCalledWith(1);
    close();
  });

  it('stops at both ends and says so', async () => {
    const atSmallest = async () => {
      const { onChange, smaller, larger, close } = await renderPicker({ offset: -1 });
      expect(smaller.getAttribute('aria-disabled')).toBe('true');
      expect(larger.getAttribute('aria-disabled')).toBe('false');
      act(() => smaller.click());
      expect(onChange).not.toHaveBeenCalled();
      close();
    };
    const atLargest = async () => {
      const { onChange, smaller, larger, close } = await renderPicker({ offset: 3 });
      expect(smaller.getAttribute('aria-disabled')).toBe('false');
      expect(larger.getAttribute('aria-disabled')).toBe('true');
      act(() => larger.click());
      expect(onChange).not.toHaveBeenCalled();
      close();
    };
    await atSmallest();
    await atLargest();
  });

  it('moves the focus with the choice when the arrow keys change it', async () => {
    const { onChange, group, steps, close } = await renderPicker();
    expect(steps.map((step) => step.tabIndex)).toEqual([-1, 0, -1, -1, -1]);
    act(() => steps[1].focus());

    // The key goes to the step that has the focus and reaches the group from there.
    expect(press(document.activeElement, 'ArrowRight').defaultPrevented).toBe(true);
    expect(onChange).toHaveBeenLastCalledWith(1);
    expect(document.activeElement).toBe(steps[2]);

    press(document.activeElement, 'Home');
    expect(onChange).toHaveBeenLastCalledWith(-1);
    expect(document.activeElement).toBe(steps[0]);

    press(document.activeElement, 'End');
    expect(onChange).toHaveBeenLastCalledWith(3);
    expect(document.activeElement).toBe(steps[4]);

    onChange.mockClear();
    press(document.activeElement, 'Enter');
    expect(onChange).not.toHaveBeenCalled();
    expect(group.contains(document.activeElement)).toBe(true);
    close();
  });

  it('leaves the arrow keys to the browser when a modifier is held', async () => {
    const { onChange, steps, close } = await renderPicker();
    act(() => steps[1].focus());
    [{ altKey: true }, { ctrlKey: true }, { metaKey: true }].forEach((modifiers) => {
      expect(press(document.activeElement, 'ArrowLeft', modifiers).defaultPrevented).toBe(false);
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(steps[1]);
    close();
  });

  it('shows a letter of the script being read', async () => {
    const letters = {};
    for (const lang of ['tr', 'de', 'ru', 'uk', 'fa', 'ta', 'hi', 'ja', 'zh']) {
      const { smaller, larger, close } = await renderPicker({ lang });
      expect(smaller.textContent).toBe(larger.textContent);
      letters[lang] = smaller.textContent;
      close();
    }
    expect(letters).toEqual({ tr: 'Q', de: 'Q', ru: 'Ж', uk: 'Ж', fa: 'ق', ta: 'கு', hi: 'क', ja: 'あ', zh: '字' });
  });

  it('keeps both keys looking the same at every step, the ends included', async () => {
    for (const offset of [-1, 0, 1, 2, 3]) {
      const { smaller, larger, close } = await renderPicker({ offset });
      expect([offset, smaller.className]).toEqual([offset, larger.className]);
      expect([offset, smaller.style.cssText]).toEqual([offset, larger.style.cssText]);
      expect(smaller.className).not.toMatch(/brightness|opacity/);
      close();
    }
  });

  it('stands both letters on the foot of the steps when nothing can be measured', async () => {
    withCanvas(null);
    const { smaller, larger, steps, close } = await renderPicker();
    expect(smaller.style.paddingBottom).toBe('12px');
    expect(larger.style.paddingBottom).toBe('12px');
    expect(steps[0].style.paddingBottom).toBe('12px');
    close();
  });

  it('lifts both letters together when the large one hangs below its line', async () => {
    withCanvas(15.4);
    const { smaller, larger, steps, close } = await renderPicker({ lang: 'ta' });
    // Sixteen px of hanging letter and eight px of room under it.
    expect(smaller.style.paddingBottom).toBe('24px');
    expect(larger.style.paddingBottom).toBe('24px');
    expect(steps[0].style.paddingBottom).toBe('12px');
    close();
  });

  it('keeps a letter that hangs only a little on the foot of the steps', async () => {
    withCanvas(3.8);
    const { smaller, larger, close } = await renderPicker();
    expect(smaller.style.paddingBottom).toBe('12px');
    expect(larger.style.paddingBottom).toBe('12px');
    close();
  });

  it('measures again when the letter\'s line changes width, and stops when it is gone', async () => {
    withCanvas(4);
    const { larger, close } = await renderPicker();
    expect(larger.style.paddingBottom).toBe('12px');
    expect(observers).toHaveLength(1);

    // Another font arrives: the same letter now hangs lower.
    withCanvas(10);
    act(() => observers[0].callback());
    expect(larger.style.paddingBottom).toBe('18px');

    close();
    expect(observers[0].disconnected).toBe(true);
  });

  it('measures again when the font or the language changes', async () => {
    withCanvas(4);
    const { larger, rerender, close } = await renderPicker();
    expect(larger.style.paddingBottom).toBe('12px');

    withCanvas(9.2);
    await rerender({ font: 'font-serif' });
    expect(larger.style.paddingBottom).toBe('18px');

    withCanvas(10.6);
    await rerender({ font: 'font-serif', lang: 'fa' });
    expect(larger.textContent).toBe('ق');
    expect(larger.style.paddingBottom).toBe('19px');
    close();
  });
});
