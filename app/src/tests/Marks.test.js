import fs from 'fs';
import path from 'path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { colorThemes } from '../utils/Theme';
import * as Device from '../utils/Device';
import Marks from '../components/Marks';
import Bookmarks from '../utils/Bookmarks';
import ScreenMotion from '../utils/ScreenMotion';

// The bookmarks screen: one line for each bookmark, a note that opens in its row, the key that
// leads to the editor, and the order and search of the list. jsdom has no editing commands, so
// the editor here is the plain field the screen falls back to where they are missing.

const stamp = (day, hour = 21, minute = 14) => `${String(day).padStart(2, '0')}/11/2026 ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:05`;
const SEED = {
  '2:255': { value: 'Kürsi ayeti. Ezberlenecek.\nBkz. 59:22-24', timestamp: stamp(29), rich: '<p><b>Kürsi ayeti.</b> Ezberlenecek.</p><p>Bkz. 59:22-24</p>', updated: stamp(29, 23, 5) },
  '3:18': { value: 'Tanrı, melekler ve bilgi sahipleri', timestamp: stamp(6) },
  '17:36': { value: null, timestamp: stamp(14) },
  '12:2': { value: 'Arapça bir Kuran', timestamp: stamp(1) },
};
const QURAN = {
  '48': { sura: { '2': { verses: { '255': 'x' } } } },
  '53': { sura: { '3': { verses: { '18': 'x' } } } },
};
const TEXTS = { search: 'Ara', bookmark_write: 'Not yaz...', bookmark_sortNewest: 'Yeniden eskiye', bookmark_sortOldest: 'Eskiden yeniye', bookmark_sortVerse: 'Ayet sırası' };

let host;
let root;
let onClose;
let onBack;
let onConfirm;

const mount = async ({ stored = SEED, wide = false, order = null, editKey = null, showKey = null, direction = 'ltr' } = {}) => {
  localStorage.clear();
  sessionStorage.clear();
  // The store reads what another window wrote; that is also how a test hands it its bookmarks.
  localStorage.setItem('bookmarks', JSON.stringify(stored));
  window.dispatchEvent(new StorageEvent('storage', { key: 'bookmarks', newValue: JSON.stringify(stored) }));
  if (order) {
    localStorage.setItem('qurantft-bmo', order);
  }
  jest.spyOn(Device, 'isLargeScreen').mockReturnValue(wide);
  window.innerWidth = wide ? 1032 : 375;
  onClose = jest.fn();
  onBack = jest.fn();
  onConfirm = jest.fn();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  // This is React's own render, not Testing Library's, and it needs act.
  // eslint-disable-next-line testing-library/no-unnecessary-act
  await act(async () => {
    root.render(<Marks colors={colorThemes} theme="sky" translationApplication={TEXTS} direction={direction} lang="tr" quran={QURAN} onClose={onClose} onBack={onBack} onConfirm={onConfirm} editKey={editKey} showKey={showKey} />);
  });
};

const click = async (element) => {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};
const type = async (element, value) => {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set;
    setter.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const keys = () => [...host.querySelectorAll('#marks-screen .mk-line')].map((line) => line.previousSibling.querySelector('.mk-key').textContent);
const rowOf = (key) => [...host.querySelectorAll('#marks-screen .mk-line')].map((line) => line.parentElement).find((row) => row.querySelector('.mk-key').textContent === key);
const noteOf = (key) => rowOf(key).querySelector('.mk-note');
const labelled = (label) => host.querySelector(`[aria-label="${label}"]`);
const stored = () => JSON.parse(localStorage.getItem('bookmarks'));
// The instant the tests run at, as a written note records it.
const NOW = new Date(2026, 10, 30, 10, 0, 0).toISOString();
// The back key beside the search box, and the one of the editor that has a screen of its own.
const screenBack = () => host.querySelector('#marks-screen [aria-label="Back"]');
const editorBack = () => host.querySelector('#marks-editor [aria-label="Back"]');
// The two panels that open under the search box: the choice of order and the options.
const orderPanel = () => host.querySelector('#marks-screen [role="radiogroup"]');
const optionsPanel = () => host.querySelector('#marks-screen [role="group"]');
const orderChoices = () => [...host.querySelectorAll('#marks-screen [role="radio"]')];
const optionKeys = () => [...host.querySelectorAll('#marks-screen [role="group"] button')];
const resize = async (wide) => {
  Device.isLargeScreen.mockReturnValue(wide);
  window.innerWidth = wide ? 1032 : 375;
  await act(async () => {
    window.dispatchEvent(new Event('resize'));
  });
};
const fromElsewhere = async (bookmarks) => {
  await act(async () => {
    localStorage.setItem('bookmarks', JSON.stringify(bookmarks));
    window.dispatchEvent(new StorageEvent('storage', { key: 'bookmarks', newValue: JSON.stringify(bookmarks) }));
  });
};

beforeEach(() => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(new Date(2026, 10, 30, 10, 0, 0));
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('the list', () => {
  it('shows every bookmark on one line, newest first, with a hint where there is no note', async () => {
    await mount();
    expect(keys()).toEqual(['2:255', '17:36', '3:18', '12:2']);
    host.querySelectorAll('#marks-screen .mk-line').forEach((line) => {
      expect(line.previousSibling.querySelector('.mk-note').className).toContain('truncate');
    });
    // A formatted note keeps its formatting on its line; its lines follow one another.
    expect(noteOf('2:255').innerHTML).toBe('<b>Kürsi ayeti.</b> Ezberlenecek. Bkz. 59:22-24');
    expect(noteOf('3:18').textContent).toBe('Tanrı, melekler ve bilgi sahipleri');
    expect(noteOf('17:36').textContent).toBe('Not yaz...');
  });

  it('writes when a verse was marked into the line under it, and when its note changed later', async () => {
    await mount();
    const lines = Object.fromEntries([...host.querySelectorAll('#marks-screen .mk-line')].map((line) => [line.previousSibling.querySelector('.mk-key').textContent, line]));
    expect(lines['3:18'].textContent).toBe('6 Kas 2026 · 21:14');
    expect(lines['3:18'].querySelector('svg')).toBeNull();
    expect(lines['2:255'].textContent).toBe('29 Kas 2026 · 21:14 ·  dün');
  });

  it('marks the day a note changed with the pencil and no word, so that no language has to turn a phrase around', async () => {
    await mount();
    const pencil = rowOf('2:255').querySelector('.mk-line svg.mk-changed');
    expect(pencil.getAttribute('aria-hidden')).toBe('true');
    // The pencil stands between the two dates, straight before the second.
    expect(pencil.previousSibling.textContent).toBe(' · ');
    expect(pencil.nextSibling.textContent).toBe(' dün');
    // It is the pencil of the key that edits the note.
    await click(noteOf('2:255'));
    expect(pencil.querySelector('path').getAttribute('d')).toBe(labelled('Edit the note').querySelector('path').getAttribute('d'));
    // Nothing on the line comes from the app's own strings.
    expect(Object.keys(require('../assets/application.json')).filter((key) => /edited/i.test(key))).toEqual([]);
  });

  it('comes in the order that was chosen, and remembers the choice', async () => {
    await mount({ order: 'oldest' });
    expect(keys()).toEqual(['12:2', '3:18', '17:36', '2:255']);
    await click(labelled('Order'));
    const options = orderChoices();
    expect(options.map((option) => `${option.textContent}${option.getAttribute('aria-checked') === 'true' ? '*' : ''}`)).toEqual(['Yeniden eskiye', 'Eskiden yeniye*', 'Ayet sırası']);
    await click(options[2]);
    expect(keys()).toEqual(['2:255', '3:18', '12:2', '17:36']);
    expect(localStorage.getItem('qurantft-bmo')).toBe('verse');
    // The menu stays, as the options of the search screen do, and shows the new choice.
    expect(orderChoices().map((option) => option.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true']);
    await click(labelled('Order'));
    expect(orderPanel()).toBeNull();
  });

  it('keeps export and import under the gear, as the two large keys they have always been', async () => {
    await mount();
    expect(optionsPanel()).toBeNull();
    await click(labelled('Options'));
    expect(optionKeys().map((item) => item.textContent)).toEqual(['Export', 'Import']);
    // A title, the two keys side by side with the picture over the word, and a line of help:
    // rows with a switch are for choices, and these are things to do.
    const panel = optionsPanel();
    expect(panel.querySelector('.mk-head').textContent).toBe('Options');
    const [exportKey, importKey] = optionKeys();
    expect(exportKey.parentElement).toBe(importKey.parentElement);
    // Side by side in one row, which keeps them equally wide.
    expect(exportKey.parentElement.className).toContain('mk-pair');
    expect(exportKey.parentElement.style.getPropertyValue('--mk-keys')).toBe('2');
    [exportKey, importKey].forEach((key) => {
      expect(key.className).toContain('flex-col');
      expect(key.firstElementChild.tagName.toLowerCase()).toBe('svg');
      expect(key.lastElementChild.className).toContain('mk-label');
    });
    expect(panel.querySelector('.mk-hint').textContent).toBe('Export your notes on one platform and import on another.');
    expect(panel.querySelector('[role="radio"]')).toBeNull();
    // Everything in it can be read: the word on a key is a shade softer than its picture and
    // no fainter, and the help is the text colour itself, a little withdrawn, set in the middle
    // under the keys and not stretched from edge to edge.
    const ink = colorThemes.sky.text;
    [exportKey, importKey].forEach((key) => {
      expect(key.className).toContain(ink.top);
      expect(key.lastElementChild.className).toContain(ink.middle);
      expect(key.lastElementChild.className).not.toContain(ink.bottom);
    });
    const help = panel.querySelector('.mk-help');
    expect(help.className).toContain(ink['on-deep']);
    expect(help.className).toContain('opacity-80');
    expect(help.className).toContain('text-center');
    expect(help.className).not.toContain('text-justify');
    // The box is as tall as what it holds, with one step of room between its parts.
    expect(panel.querySelector('.mk-options')).toBeNull();
    expect(panel.firstElementChild.className).toContain('p-4');
    expect(exportKey.parentElement.className).toContain('mt-4');
    expect(help.className).toContain('mt-4');
    // The list stays where it is under the menu.
    expect(keys()).toHaveLength(4);
    // One menu at a time.
    await click(labelled('Order'));
    expect(optionsPanel()).toBeNull();
    expect(orderChoices()).toHaveLength(3);
  });

  it('offers only import while there is nothing to export', async () => {
    await mount({ stored: {} });
    await click(labelled('Options'));
    expect(optionKeys().map((item) => item.textContent)).toEqual(['Import']);
    expect(optionKeys()[0].parentElement.style.getPropertyValue('--mk-keys')).toBe('1');
    expect(optionsPanel().querySelector('.mk-hint').textContent).toBe('Import your notes from another platform.');
  });

  it('draws the keys beside the search box as the search screen draws its own', async () => {
    await mount();
    const magnify = fs.readFileSync(path.join(__dirname, '..', 'components', 'Magnify.js'), 'utf8');
    // The gear of the search screen: its size, its turn and its two colours.
    expect(magnify).toMatch(/flex items-center justify-center transition-all duration-300 ease-linear \$\{optionsVisible \? " -rotate-180 " : " rotate-0"\} \$\{optionsVisible \? colors\[theme\]\["accent"\]\["on-deep"\] : colors\[theme\]\["text"\]\["on-deep-soft"\]\}/);
    expect(magnify).toMatch(/stroke="currentColor" className=\{`w-8 h-8 `\}/);
    const gear = labelled('Options');
    const sort = labelled('Order');
    // And its drawing: the very paths the search screen has in its own gear key, in their order.
    const theirs = magnify.slice(magnify.indexOf('optionsVisible ? " -rotate-180 "'));
    const theirGear = [...theirs.slice(0, theirs.indexOf('</svg>')).matchAll(/ d="([^"]+)"/g)].map((found) => found[1]);
    expect(theirGear).toHaveLength(2);
    expect([...gear.querySelectorAll('path')].map((drawn) => drawn.getAttribute('d'))).toEqual(theirGear);
    const soft = colorThemes.sky.text['on-deep-soft'];
    const accent = colorThemes.sky.accent['on-deep'];
    [gear, sort].forEach((key) => {
      expect(key.className).toContain('flex items-center justify-center transition-all duration-300 ease-linear');
      expect(key.className).toContain(soft);
      expect(key.querySelector('svg').getAttribute('class')).toBe('w-8 h-8');
    });
    expect(gear.className).toContain('rotate-0');
    await click(gear);
    expect(gear.className).toContain('-rotate-180');
    expect(gear.className).toContain(accent);
    expect(gear.className).not.toContain(soft);
    await click(sort);
    expect(sort.className).toContain(accent);
    expect(gear.className).toContain(soft);
    // The search box itself is the search screen's.
    expect(host.querySelector('#marks-screen input[type="text"]').className).toContain('fd fd-input w-full px-2 rounded');
  });

  it('falls back to the newest first for a choice it does not know', async () => {
    await mount({ order: 'sideways' });
    expect(keys()).toEqual(['2:255', '17:36', '3:18', '12:2']);
  });

  it('is searched by verse number and by the words of a note', async () => {
    await mount();
    const input = host.querySelector('#marks-screen input[type="text"]');
    await type(input, '2:');
    expect(keys()).toEqual(['2:255']);
    await type(input, '12:2');
    expect(keys()).toEqual(['12:2']);
    await type(input, 'melek');
    expect(keys()).toEqual(['3:18']);
    await type(input, 'bulunmaz');
    expect(keys()).toEqual([]);
    await type(input, '');
    expect(keys()).toHaveLength(4);
  });

  it('goes to the verse of a bookmark and remembers which one it was', async () => {
    await mount();
    await click(rowOf('3:18').querySelector('.mk-key'));
    expect(onConfirm).toHaveBeenCalledWith('53', '3', '18');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('qurantft-lcb')).toBe('3:18');
  });
});

describe('a note', () => {
  it('opens in its row when it is tapped, with the key that edits it, and closes when tapped again', async () => {
    await mount();
    expect(labelled('Edit the note')).toBeNull();
    await click(noteOf('2:255'));
    const opened = noteOf('2:255');
    expect(opened.className).toContain('mk-open');
    expect(opened.className).not.toContain('truncate');
    expect(opened.innerHTML).toBe('<p><b>Kürsi ayeti.</b> Ezberlenecek.</p><p>Bkz. 59:22-24</p>');
    expect(rowOf('2:255').contains(labelled('Edit the note'))).toBe(true);
    // The row is as tall as the verse number and the key under it, and the note takes that
    // whole height: a note of one line is not left with an empty strip below it.
    expect(rowOf('2:255').firstElementChild.className).toContain('items-stretch');
    expect(rowOf('3:18').firstElementChild.className).toContain('items-start');
    // Only one is open at a time.
    await click(noteOf('3:18'));
    expect(noteOf('2:255').className).toContain('truncate');
    expect(rowOf('2:255').firstElementChild.className).toContain('items-start');
    expect(rowOf('3:18').firstElementChild.className).toContain('items-stretch');
    expect(noteOf('3:18').innerHTML).toBe('<p>Tanrı, melekler ve bilgi sahipleri</p>');
    await click(noteOf('3:18'));
    expect(noteOf('3:18').className).toContain('truncate');
    expect(labelled('Edit the note')).toBeNull();
    expect(host.querySelector('#marks-editor')).toBeNull();
  });

  it('is edited on a screen of its own, reached with that key', async () => {
    await mount();
    await click(noteOf('3:18'));
    await click(labelled('Edit the note'));
    const editor = host.querySelector('#marks-editor');
    expect(editor).not.toBeNull();
    // The verse stands over the note as a title in the middle, not as a key.
    const title = editor.querySelector('.mk-key');
    expect(title.textContent).toBe('3:18');
    expect(title.tagName).toBe('DIV');
    expect(title.className).toContain('text-center');
    const field = editor.querySelector('textarea');
    expect(field.value).toBe('Tanrı, melekler ve bilgi sahipleri');
    await type(field, 'Tanrı, melekler ve bilgi sahipleri\nyeni satır');
    expect(labelled('Done')).toBeNull();
    await click(editorBack());
    expect(host.querySelector('#marks-editor')).toBeNull();
    expect(stored()['3:18']).toEqual({ value: 'Tanrı, melekler ve bilgi sahipleri\nyeni satır', timestamp: stamp(6), updated: '30/11/2026 10:00:00', noted: NOW });
    // Back in the list the note is still open, with what was written.
    expect(noteOf('3:18').innerHTML).toBe('<p>Tanrı, melekler ve bilgi sahipleri</p><p>yeni satır</p>');
  });

  it('is not stamped as changed when the editor is left as it was opened', async () => {
    await mount();
    await click(noteOf('3:18'));
    await click(labelled('Edit the note'));
    await click(editorBack());
    expect(host.querySelector('#marks-editor')).toBeNull();
    expect(stored()['3:18']).toEqual(SEED['3:18']);
  });

  it('that does not exist yet is written straight away, and is not counted as a change', async () => {
    await mount();
    await click(noteOf('17:36'));
    const editor = host.querySelector('#marks-editor');
    expect(editor).not.toBeNull();
    expect(editor.querySelector('textarea').value).toBe('');
    await type(editor.querySelector('textarea'), 'ilk not');
    await click(editorBack());
    expect(stored()['17:36']).toEqual({ value: 'ilk not', timestamp: stamp(14), noted: NOW });
    expect(noteOf('17:36').innerHTML).toBe('<p>ilk not</p>');
  });

  it('is kept when the screen is left in the middle of writing it', async () => {
    await mount();
    await click(noteOf('3:18'));
    await click(labelled('Edit the note'));
    await type(host.querySelector('#marks-editor textarea'), 'yarım kalan');
    await act(async () => {
      root.unmount();
    });
    expect(stored()['3:18'].value).toBe('yarım kalan');
    root = createRoot(host);
  });
});

describe('the back key of the system', () => {
  const back = async () => {
    await act(async () => {
      window.dispatchEvent(new CustomEvent('marks:back'));
    });
  };

  it('leaves the editor first, keeping what was written, and the screen after that', async () => {
    await mount();
    await click(noteOf('3:18'));
    await click(labelled('Edit the note'));
    await type(host.querySelector('#marks-editor textarea'), 'geri tuşuyla');
    await back();
    expect(host.querySelector('#marks-editor')).toBeNull();
    expect(stored()['3:18'].value).toBe('geri tuşuyla');
    expect(onBack).not.toHaveBeenCalled();
    await back();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes the choice of order and the options before it leaves the screen', async () => {
    await mount();
    await click(labelled('Order'));
    expect(orderPanel()).not.toBeNull();
    await back();
    expect(orderPanel()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await click(labelled('Options'));
    expect(optionsPanel()).not.toBeNull();
    await back();
    expect(optionsPanel()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('answers the question of an import with a no, and stays in the screen', async () => {
    await mount();
    await click(labelled('Options'));
    await click(optionKeys().find((key) => key.textContent === 'Import'));
    const input = host.querySelector('input[type="file"]');
    const backup = { schema: 2, updatedAt: '2026-11-20T10:00:00.000Z', bookmarks: { '5:1': { value: 'gelen', timestamp: stamp(3) } } };
    Object.defineProperty(input, 'files', { configurable: true, value: [{ text: async () => JSON.stringify(backup) }] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.textContent).toContain('Summary');
    await back();
    expect(host.textContent).not.toContain('Summary');
    expect(onClose).not.toHaveBeenCalled();
    expect(stored()['5:1']).toBeUndefined();
    // With the question gone the key leaves the options, and then the screen, as before.
    await back();
    expect(optionsPanel()).toBeNull();
    await back();
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

describe('opened from a verse', () => {
  it('goes straight to the editor of that verse, and the way back leads to the verse again', async () => {
    await mount({ editKey: '3:18' });
    const editor = host.querySelector('#marks-editor');
    expect(editor).not.toBeNull();
    expect(editor.querySelector('.mk-key').textContent).toBe('3:18');
    await type(editor.querySelector('textarea'), 'ayetten yazıldı');
    await click(editorBack());
    expect(stored()['3:18'].value).toBe('ayetten yazıldı');
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('keeps the editor up on the way back, so that it leaves with the screen and not before it', async () => {
    await mount({ editKey: '3:18' });
    await type(host.querySelector('#marks-editor textarea'), 'giderken de görünür');
    await click(editorBack());
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(stored()['3:18'].value).toBe('giderken de görünür');
    // The book takes the screen down when it has gone; until then the list is not uncovered.
    expect(host.querySelector('#marks-editor')).not.toBeNull();
    expect(host.querySelector('#marks-screen').getAttribute('aria-hidden')).toBe('true');
  });

  it('says which of its parts move when it comes and goes', async () => {
    await mount({ editKey: '3:18' });
    expect(host.querySelector('#marks-screen').hasAttribute('data-screen-veil')).toBe(true);
    expect(host.querySelector('#marks-screen > [data-screen-body]')).not.toBeNull();
    // The editor covers the list, so it is the one that is seen to move.
    expect(host.querySelector('#marks-editor').getAttribute('data-screen-body')).toBe('cover');
  });

  it('gives the note the cursor back when the screen is opened again while it was still leaving', async () => {
    Element.prototype.animate = function animate() {
      return { playState: 'running', currentTime: 120, playbackRate: 1, effect: { target: this }, reverse() {}, cancel() { this.playState = 'idle'; } };
    };
    try {
      localStorage.clear();
      sessionStorage.clear();
      localStorage.setItem('bookmarks', JSON.stringify(SEED));
      window.dispatchEvent(new StorageEvent('storage', { key: 'bookmarks', newValue: JSON.stringify(SEED) }));
      jest.spyOn(Device, 'isLargeScreen').mockReturnValue(false);
      window.innerWidth = 375;
      host = document.createElement('div');
      document.body.appendChild(host);
      root = createRoot(host);
      const screen = (open) => (
        <ScreenMotion open={open}>
          <Marks colors={colorThemes} theme="sky" translationApplication={TEXTS} direction="ltr" lang="tr" quran={QURAN} onClose={() => {}} onBack={() => {}} onConfirm={() => {}} editKey="3:18" />
        </ScreenMotion>
      );
      // eslint-disable-next-line testing-library/no-unnecessary-act
      await act(async () => { root.render(screen(true)); });
      const field = () => host.querySelector('#marks-editor textarea');
      expect(document.activeElement).toBe(field());
      // Left: the screen lets go of the cursor, and stays up for the moment it takes to go.
      // eslint-disable-next-line testing-library/no-unnecessary-act
      await act(async () => { root.render(screen(false)); });
      expect(field()).not.toBeNull();
      expect(document.activeElement).not.toBe(field());
      // A note is changed from the book meanwhile, which this screen is not told of, and the same
      // pencil is tapped again.
      await act(async () => { Bookmarks.write('12:2', { text: 'bu arada değişti' }); });
      // eslint-disable-next-line testing-library/no-unnecessary-act
      await act(async () => { root.render(screen(true)); });
      expect(document.activeElement).toBe(field());
      // And it has read the bookmarks again, as a screen put up anew would have.
      expect(rowOf('12:2').textContent).toContain('bu arada değişti');
      await act(async () => { jest.advanceTimersByTime(600); });
      expect(document.activeElement).toBe(field());
    } finally {
      delete Element.prototype.animate;
    }
  });

  it('leads back to the verse with the system\'s back key too', async () => {
    await mount({ editKey: '17:36' });
    await type(host.querySelector('#marks-editor textarea'), 'ilk not');
    await act(async () => {
      window.dispatchEvent(new CustomEvent('marks:back'));
    });
    expect(stored()['17:36'].value).toBe('ilk not');
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('is the list as usual when that verse has no bookmark', async () => {
    await mount({ editKey: '9:99' });
    expect(host.querySelector('#marks-editor')).toBeNull();
    expect(keys()).toHaveLength(4);
  });

  it('stays in the screen once the reader goes on to another note there', async () => {
    await mount({ editKey: '3:18', wide: true });
    expect(host.querySelector('#marks-screen textarea').value).toBe('Tanrı, melekler ve bilgi sahipleri');
    await click(noteOf('12:2'));
    expect(onBack).not.toHaveBeenCalled();
    await click(labelled('Edit the note'));
    await click(screenBack());
    expect(host.querySelector('#marks-screen textarea')).toBeNull();
    expect(onBack).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('on a wide screen', () => {
  const choose = async (payload) => {
    const input = host.querySelector('input[type="file"]');
    Object.defineProperty(input, 'files', { configurable: true, value: [{ text: async () => JSON.stringify(payload) }] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  };

  const confirm = async () => {
    const dialog = [...host.querySelectorAll('.fixed.inset-0')].find((one) => one.className.includes('z-[240]'));
    await click(dialog.querySelector('button'));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  };
  const fromFile = { schema: 2, updatedAt: '2026-11-29T10:00:00.000Z', bookmarks: { '3:18': { value: 'dosyadan gelen', timestamp: stamp(20) } } };

  it('closes an open editor before a file is brought in, so that it cannot write its old note over what came in', async () => {
    await mount({ wide: true });
    await click(noteOf('3:18'));
    await click(labelled('Edit the note'));
    expect(host.querySelector('#marks-screen textarea')).not.toBeNull();
    await click(labelled('Options'));
    await click(optionKeys().find((key) => key.textContent === 'Import'));
    expect(host.querySelector('#marks-screen textarea')).toBeNull();
    // The file holds the same verse, marked later: its note comes in.
    await choose(fromFile);
    expect(host.textContent).toContain('Will update : 1');
    await confirm();
    expect(stored()['3:18']).toEqual({ value: 'dosyadan gelen', timestamp: stamp(20) });
    // Nothing writes the old note back afterwards: not leaving the screen either.
    await click(screenBack());
    expect(stored()['3:18']).toEqual({ value: 'dosyadan gelen', timestamp: stamp(20) });
  });

  it('keeps what was being written when a file is brought in: it is newer than any file', async () => {
    await mount({ wide: true });
    await click(noteOf('3:18'));
    await click(labelled('Edit the note'));
    await type(host.querySelector('#marks-screen textarea'), 'yazılmakta olan');
    await click(labelled('Options'));
    await click(optionKeys().find((key) => key.textContent === 'Import'));
    // What was typed is in the store before the file is even looked at, and the editor is gone.
    expect(stored()['3:18'].value).toBe('yazılmakta olan');
    expect(host.querySelector('#marks-screen textarea')).toBeNull();
    await choose(fromFile);
    expect(host.textContent).toContain('Keep older : 1');
    await confirm();
    expect(stored()['3:18'].value).toBe('yazılmakta olan');
    await click(screenBack());
    expect(stored()['3:18'].value).toBe('yazılmakta olan');
  });

  it('does not leave the screen for closing an editor that was opened after an import, though a verse opened the first one', async () => {
    await mount({ editKey: '3:18', wide: true });
    expect(host.querySelector('#marks-screen textarea')).not.toBeNull();
    await click(labelled('Options'));
    await click(optionKeys().find((key) => key.textContent === 'Import'));
    expect(host.querySelector('#marks-screen textarea')).toBeNull();
    expect(onBack).not.toHaveBeenCalled();
    // The options are put away, a note is opened in the editor and closed again with its key.
    await click(labelled('Options'));
    await click(labelled('Edit the note'));
    expect(host.querySelector('#marks-screen textarea')).not.toBeNull();
    await click(labelled('Edit the note'));
    expect(host.querySelector('#marks-screen textarea')).toBeNull();
    expect(onBack).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('puts what is being written into an exported file', async () => {
    let exported = null;
    const blobs = jest.spyOn(global, 'Blob').mockImplementation(function Blob(parts) { exported = parts.join(''); });
    global.URL.createObjectURL = () => 'blob:x';
    global.URL.revokeObjectURL = () => {};
    // The download itself is the browser's business.
    const download = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await mount({ wide: true });
    await click(noteOf('3:18'));
    await click(labelled('Edit the note'));
    await type(host.querySelector('#marks-screen textarea'), 'henüz kaydedilmedi');
    await click(labelled('Options'));
    await click(optionKeys().find((key) => key.textContent === 'Export'));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(JSON.parse(exported).bookmarks['3:18'].value).toBe('henüz kaydedilmedi');
    // The file never says when a note changed.
    expect(JSON.parse(exported).bookmarks['3:18'].updated).toBeUndefined();
    // The editor stays open, and what is written afterwards is still kept.
    expect(host.querySelector('#marks-screen textarea')).not.toBeNull();
    expect(download).toHaveBeenCalledTimes(1);
    blobs.mockRestore();
  });

  it('shows the list and a note side by side, the rows still one line each', async () => {
    await mount({ wide: true });
    expect(keys()).toEqual(['2:255', '17:36', '3:18', '12:2']);
    // The first note is in the second pane before any is chosen.
    const pane = () => host.querySelector('#marks-screen .rn.flex-1.min-h-0');
    expect(pane().innerHTML).toBe('<p><b>Kürsi ayeti.</b> Ezberlenecek.</p><p>Bkz. 59:22-24</p>');
    await click(noteOf('3:18'));
    expect(noteOf('3:18').className).toContain('truncate');
    expect(host.querySelector('#marks-screen .mk-open')).toBeNull();
    expect(pane().innerHTML).toBe('<p>Tanrı, melekler ve bilgi sahipleri</p>');
    // Over the note its verse stands as a title in the middle; the key that edits it is beside it.
    const head = pane().previousSibling;
    const title = head.querySelector('.mk-key');
    expect(title.textContent).toBe('3:18');
    expect(title.tagName).toBe('DIV');
    expect(title.className).toContain('text-center');
    expect(head.contains(labelled('Edit the note'))).toBe(true);
    // There is one back key on the screen, the one beside the search box.
    expect(host.querySelectorAll('[aria-label="Back"]')).toHaveLength(1);
    expect(head.querySelector('[aria-label="Back"]')).toBeNull();
  });

  it('writes the note in that pane', async () => {
    await mount({ wide: true });
    await click(noteOf('3:18'));
    await click(labelled('Edit the note'));
    expect(host.querySelector('#marks-editor')).toBeNull();
    const field = host.querySelector('#marks-screen textarea');
    expect(field.value).toBe('Tanrı, melekler ve bilgi sahipleri');
    await type(field, 'geniş ekranda');
    // The key that opened the editor shows it open and closes it again.
    const pencil = labelled('Edit the note');
    expect(pencil.getAttribute('aria-pressed')).toBe('true');
    expect(pencil.className).toContain(colorThemes.sky.accent['on-deep']);
    await click(pencil);
    expect(host.querySelector('#marks-screen textarea')).toBeNull();
    expect(labelled('Edit the note').getAttribute('aria-pressed')).toBe('false');
    expect(stored()['3:18'].value).toBe('geniş ekranda');
    expect(onBack).not.toHaveBeenCalled();
  });
});

describe('what is being written', () => {
  const edit = async (key) => {
    await click(noteOf(key));
    await click(labelled('Edit the note'));
  };

  it('is kept when the screen is turned and the editor changes its place', async () => {
    await mount();
    await edit('3:18');
    await type(host.querySelector('#marks-editor textarea'), 'çevirmeden önce');
    await resize(true);
    expect(host.querySelector('#marks-editor')).toBeNull();
    const field = host.querySelector('#marks-screen textarea');
    expect(field.value).toBe('çevirmeden önce');
    expect(document.activeElement).toBe(field);
    expect(stored()['3:18'].value).toBe('çevirmeden önce');
    await type(field, 'çevirdikten sonra');
    await resize(false);
    expect(host.querySelector('#marks-screen textarea')).toBeNull();
    expect(host.querySelector('#marks-editor textarea').value).toBe('çevirdikten sonra');
    // Left as it is now, it is not written a second time.
    await click(editorBack());
    expect(stored()['3:18'].value).toBe('çevirdikten sonra');
  });

  it('is kept when the screen is turned, where the editor would take a moment to leave', async () => {
    // A browser with animations: what leaves a screen stays up for the moment that takes.
    Element.prototype.animate = function animate() {
      return { playState: 'running', currentTime: 0, playbackRate: 1, effect: { target: this }, reverse() {}, cancel() { this.playState = 'idle'; } };
    };
    try {
      await mount();
      await edit('3:18');
      await type(host.querySelector('#marks-editor textarea'), 'dar ekranda yazıldı');
      await resize(true);
      // The editor over the list is gone at once: the pane beside the list is the editor now, and
      // one that lingered would take the pane's hold on its field away with it when it went.
      expect(host.querySelector('#marks-editor')).toBeNull();
      await act(async () => { jest.advanceTimersByTime(600); });
      await type(host.querySelector('#marks-screen textarea'), 'yan bölmede yazıldı');
      await resize(false);
      expect(stored()['3:18'].value).toBe('yan bölmede yazıldı');
      expect(host.querySelector('#marks-editor textarea').value).toBe('yan bölmede yazıldı');
    } finally {
      delete Element.prototype.animate;
    }
  });

  it('stays in its pane while the list beside it is searched', async () => {
    await mount({ wide: true });
    await edit('3:18');
    const field = host.querySelector('#marks-screen textarea');
    await type(field, 'arama sırasında');
    await type(host.querySelector('#marks-screen input[type="text"]'), 'kürsi');
    expect(keys()).toEqual(['2:255']);
    expect(host.querySelector('#marks-screen textarea')).toBe(field);
    expect(field.value).toBe('arama sırasında');
    // The back key beside the search box steps out of the editor first.
    await click(screenBack());
    expect(host.querySelector('#marks-screen textarea')).toBeNull();
    expect(onBack).not.toHaveBeenCalled();
    expect(stored()['3:18'].value).toBe('arama sırasında');
  });

  it('is kept when the reader goes on to another note without leaving the editor first', async () => {
    await mount({ wide: true });
    await edit('3:18');
    await type(host.querySelector('#marks-screen textarea'), 'yarıda bırakıldı');
    await click(noteOf('17:36'));
    expect(stored()['3:18'].value).toBe('yarıda bırakıldı');
    // The verse without a note opens for writing, and gets only what is written for it.
    await type(host.querySelector('#marks-screen textarea'), 'öbür not');
    await click(screenBack());
    expect(stored()['17:36'].value).toBe('öbür not');
    expect(stored()['3:18'].value).toBe('yarıda bırakıldı');
  });

  it('is kept when the app is put away in the middle of it', async () => {
    await mount();
    await edit('3:18');
    await type(host.querySelector('#marks-editor textarea'), 'arka planda');
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    try {
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    } finally {
      delete document.hidden;
    }
    expect(stored()['3:18'].value).toBe('arka planda');
    expect(host.querySelector('#marks-editor')).not.toBeNull();
  });

  it('is let go when its bookmark was removed elsewhere, and the bookmark is not brought back', async () => {
    await mount();
    await edit('3:18');
    await type(host.querySelector('#marks-editor textarea'), 'artık yeri yok');
    const rest = { ...SEED };
    delete rest['3:18'];
    await fromElsewhere(rest);
    expect(host.querySelector('#marks-editor')).toBeNull();
    expect(stored()['3:18']).toBeUndefined();
    expect(keys()).toEqual(['2:255', '17:36', '12:2']);
    // The screen is not left waiting for an editor that is gone.
    await act(async () => {
      window.dispatchEvent(new CustomEvent('marks:back'));
    });
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

describe('for a reader who does not see the screen', () => {
  it('a row says whether its note is open, and closes with the keyboard as a key does', async () => {
    await mount();
    expect(noteOf('3:18').getAttribute('aria-expanded')).toBe('false');
    // A row without a note opens the editor; there is nothing to unfold.
    expect(noteOf('17:36').hasAttribute('aria-expanded')).toBe(false);
    await click(noteOf('3:18'));
    expect(noteOf('3:18').getAttribute('aria-expanded')).toBe('true');
    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    await act(async () => {
      noteOf('3:18').dispatchEvent(space);
    });
    expect(space.defaultPrevented).toBe(true);
    expect(noteOf('3:18').className).toContain('truncate');
  });

  it('the search box and the two panels have names, and the row shown beside the list is marked', async () => {
    await mount({ wide: true });
    expect(host.querySelector('#marks-screen input[type="text"]').getAttribute('aria-label')).toBe('Ara');
    expect(noteOf('2:255').getAttribute('aria-current')).toBe('true');
    expect(noteOf('3:18').hasAttribute('aria-current')).toBe(false);
    expect(noteOf('3:18').hasAttribute('aria-expanded')).toBe(false);
    await click(labelled('Order'));
    expect(orderPanel().getAttribute('aria-label')).toBe('Order');
    await click(labelled('Options'));
    expect(optionsPanel().getAttribute('aria-label')).toBe('Options');
  });
});

describe('where the engine has editing commands', () => {
  const saved = {};
  let shimmed = false;

  beforeEach(() => {
    ['execCommand', 'queryCommandSupported', 'queryCommandState', 'queryCommandEnabled'].forEach((name) => {
      saved[name] = document[name];
    });
    document.execCommand = () => true;
    document.queryCommandSupported = () => true;
    document.queryCommandState = () => false;
    document.queryCommandEnabled = () => true;
    shimmed = !('contentEditable' in document.documentElement);
    if (shimmed) {
      Object.defineProperty(HTMLElement.prototype, 'contentEditable', {
        configurable: true,
        get() { return this.getAttribute('contenteditable') || 'inherit'; },
        set(value) { this.setAttribute('contenteditable', value); },
      });
    }
  });

  afterEach(() => {
    Object.keys(saved).forEach((name) => {
      if (saved[name] === undefined) {
        delete document[name];
      } else {
        document[name] = saved[name];
      }
    });
    if (shimmed) {
      delete HTMLElement.prototype.contentEditable;
    }
  });

  it('the tools of the editor are named in the reader\'s language, and in English where a name is missing', async () => {
    TEXTS.editor_bold = 'Kalın';
    TEXTS.editor_undo = 'Geri al';
    try {
      await mount();
      await click(noteOf('2:255'));
      await click(labelled('Edit the note'));
      const editor = host.querySelector('#marks-editor');
      expect(editor.querySelector('[role="toolbar"]')).not.toBeNull();
      expect(editor.querySelector('[aria-label="Kalın"]')).not.toBeNull();
      expect(editor.querySelector('[aria-label="Geri al"]')).not.toBeNull();
      expect(editor.querySelector('[aria-label="Italic"]')).not.toBeNull();
      expect(editor.querySelector('[aria-label="Bold"]')).toBeNull();
      // The formatted note is what the editor opens with, and leaving it unchanged writes nothing.
      expect(editor.querySelector('[role="textbox"]').innerHTML).toBe('<p><b>Kürsi ayeti.</b> Ezberlenecek.</p><p>Bkz. 59:22-24</p>');
      await click(editorBack());
      expect(stored()['2:255']).toEqual(SEED['2:255']);
    } finally {
      delete TEXTS.editor_bold;
      delete TEXTS.editor_undo;
    }
  });

  it('a line made inside a paragraph is kept as a line', async () => {
    await mount();
    await click(noteOf('3:18'));
    await click(labelled('Edit the note'));
    const body = host.querySelector('#marks-editor [role="textbox"]');
    await act(async () => {
      body.innerHTML = '<p><b>ilk</b> satır\nikinci satır</p>';
      body.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(editorBack());
    expect(stored()['3:18']).toEqual({ value: 'ilk satır\nikinci satır', timestamp: stamp(6), rich: '<p><b>ilk</b> satır<br>ikinci satır</p>', updated: '30/11/2026 10:00:00', noted: NOW });
    expect(noteOf('3:18').innerHTML).toBe('<p><b>ilk</b> satır<br>ikinci satır</p>');
  });
});

describe('the back key beside the search box', () => {
  const book = fs.readFileSync(path.join(__dirname, '..', 'components', 'Book.js'), 'utf8');
  const drawn = (key) => key.querySelector('path').getAttribute('d');

  it('stands before the search box, drawn as the back key of the book\'s bar, and leads back', async () => {
    await mount();
    const bar = host.querySelector('#marks-screen input[type="text"]').parentElement.parentElement;
    expect(bar.firstElementChild).toBe(screenBack());
    // The very arrow the bar at the bottom of the book draws on its left.
    expect(book).toContain(`d="${drawn(screenBack())}"`);
    expect(drawn(screenBack())).toBe('M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3');
    expect(screenBack().querySelector('svg').getAttribute('class')).toBe('w-8 h-8');
    await click(screenBack());
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes an open menu before it leaves', async () => {
    await mount();
    await click(labelled('Order'));
    await click(screenBack());
    expect(orderPanel()).toBeNull();
    expect(onBack).not.toHaveBeenCalled();
    await click(screenBack());
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('is the only back key a reader is told of while the editor covers the list', async () => {
    await mount();
    expect(host.querySelector('#marks-screen').hasAttribute('aria-hidden')).toBe(false);
    await click(noteOf('3:18'));
    await click(labelled('Edit the note'));
    expect(host.querySelector('#marks-screen').getAttribute('aria-hidden')).toBe('true');
    expect(drawn(editorBack())).toBe(drawn(screenBack()));
    await click(editorBack());
    expect(host.querySelector('#marks-screen').hasAttribute('aria-hidden')).toBe(false);
    expect(onBack).not.toHaveBeenCalled();
  });

  it('goes to a verse without taking the way back', async () => {
    await mount();
    await click(rowOf('3:18').querySelector('.mk-key'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
  });
});

describe('opened from the note under a verse', () => {
  it('shows that verse\'s bookmark in the list, its note open', async () => {
    const seen = jest.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    await mount({ showKey: '3:18' });
    expect(host.querySelector('#marks-editor')).toBeNull();
    expect(noteOf('3:18').className).toContain('mk-open');
    expect(seen.mock.instances[0]).toBe(rowOf('3:18'));
    expect(rowOf('3:18').querySelector('.mk-line').className).toContain('animate-pulse');
    await click(screenBack());
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('blinks the verse number of that bookmark too, in the accent colour, long enough to be seen', async () => {
    jest.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    await mount({ showKey: '3:18' });
    const accent = colorThemes.sky.accent;
    const number = () => rowOf('3:18').querySelector('.mk-key');
    const line = () => rowOf('3:18').querySelector('.mk-line');
    expect(number().className).toContain('animate-pulse');
    expect(number().className).toContain(accent['on-deep']);
    expect(number().className).toContain(`ring-2 ${accent.ring}`);
    expect(number().className).not.toContain('text-sky-500');
    expect(line().className).toContain(accent.border);
    // No other row blinks.
    expect(rowOf('2:255').querySelector('.mk-key').className).not.toContain('animate-pulse');
    expect(rowOf('2:255').querySelector('.mk-key').className).toContain('text-sky-500');
    // Three beats of the pulse: still going after the four seconds it used to last.
    await act(async () => { jest.advanceTimersByTime(4000); });
    expect(number().className).toContain('animate-pulse');
    expect(line().className).toContain('animate-pulse');
    await act(async () => { jest.advanceTimersByTime(2100); });
    expect(number().className).not.toContain('animate-pulse');
    expect(number().className).toContain('text-sky-500');
    expect(line().className).not.toContain('animate-pulse');
  });

  it('does not forget the bookmark that is gone to next while it is still showing this one', async () => {
    jest.useFakeTimers('modern');
    jest.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    await mount({ showKey: '3:18' });
    // Gone to another verse from the list: the screen is closed, and stays up a moment to leave.
    await act(async () => { jest.advanceTimersByTime(5900); });
    await click(rowOf('2:255').querySelector('.mk-key'));
    expect(sessionStorage.getItem('qurantft-lcb')).toBe('2:255');
    // The six seconds of the bookmark it was showing run out while it is still there.
    await act(async () => { jest.advanceTimersByTime(400); });
    expect(sessionStorage.getItem('qurantft-lcb')).toBe('2:255');
  });

  it('shows it beside the list on a wide screen', async () => {
    await mount({ showKey: '12:2', wide: true });
    expect(noteOf('12:2').getAttribute('aria-current')).toBe('true');
    expect(host.querySelector('#marks-screen .rn.flex-1.min-h-0').innerHTML).toBe('<p>Arapça bir Kuran</p>');
  });

  it('is the list as usual when that verse has no bookmark', async () => {
    await mount({ showKey: '9:99' });
    expect(keys()).toHaveLength(4);
    expect(host.querySelector('#marks-screen .mk-open')).toBeNull();
  });
});

describe('in a right-to-left language', () => {
  it('is laid out the other way round, the back key pointing right', async () => {
    await mount({ direction: 'rtl', wide: true });
    const bar = host.querySelector('#marks-screen input[type="text"]').parentElement.parentElement;
    expect(bar.getAttribute('dir')).toBe('rtl');
    expect(bar.className).toContain('space-x-reverse');
    expect(bar.firstElementChild).toBe(screenBack());
    const book = fs.readFileSync(path.join(__dirname, '..', 'components', 'Book.js'), 'utf8');
    const drawn = screenBack().querySelector('path').getAttribute('d');
    expect(drawn).toBe('M15 15l6-6m0 0l-6-6m6 6H9a6 6 0 000 12h3');
    expect(book).toContain(`d="${drawn}"`);
    // The list and the note beside it, and the two halves of a row, follow the direction.
    const panes = host.querySelector('#marks-screen .mk-line').parentElement.parentElement.parentElement;
    expect(panes.getAttribute('dir')).toBe('rtl');
    expect(panes.className).toContain('space-x-reverse');
    expect(rowOf('3:18').firstElementChild.className).toContain('space-x-reverse');
    // The verse number itself is read left to right in every language.
    expect(rowOf('3:18').querySelector('.mk-key').getAttribute('dir')).toBe('ltr');
    // The scroll bar of a right-to-left list is on its left, and that is the side with more room.
    expect(host.querySelector('#marks-screen .mk-line').parentElement.parentElement.className).toContain('pr-1 pl-2');
    // So do the two keys under the gear: export comes first, which is on the right here. Their
    // row is a grid, and a grid follows the direction it is given.
    await click(labelled('Options'));
    const pair = optionKeys()[0].parentElement;
    expect(pair.getAttribute('dir')).toBe('rtl');
    expect(pair.className).toContain('mk-pair');
    expect(pair.className).not.toContain('space-x');
    expect(optionKeys().map((item) => item.textContent)).toEqual(['Export', 'Import']);
  });

  it('keeps the usual order and the left arrow in a left-to-right language', async () => {
    await mount({ wide: true });
    const bar = host.querySelector('#marks-screen input[type="text"]').parentElement.parentElement;
    expect(bar.className).not.toContain('space-x-reverse');
    expect(host.querySelector('#marks-screen .mk-line').parentElement.parentElement.className).toContain('pl-1 pr-2');
  });
});
