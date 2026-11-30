import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { RichNoteEditor, cleanRich, hasFormatting, noteFromHtml, renderRich, renderRichLine, richToText, textToRich } from '../utils/RichNote';

const ALLOWED = ['b', 'i', 'u', 'mark', 'ul', 'ol', 'li', 'p', 'br'];
const tagsOf = (html) => [...new Set((html.match(/<\/?([a-z0-9]+)/gi) || []).map((tag) => tag.replace(/[</]/g, '').toLowerCase()))];
const hasAttributes = (html) => /<[a-z0-9]+\s[^>]*>/i.test(html);

describe('a note is kept in nine tags', () => {
  it('takes what Chrome\'s editing commands write', () => {
    const raw = '<b>Kürsi ayeti.</b> Ezberlenecek.<div><ul><li>Sabah ve akşam oku</li><li><span style="background-color: rgb(251, 191, 36);">Çocuklara öğret</span></li></ul></div>';
    expect(cleanRich(raw)).toBe('<p><b>Kürsi ayeti.</b> Ezberlenecek.</p><ul><li>Sabah ve akşam oku</li><li><mark>Çocuklara öğret</mark></li></ul>');
  });

  it('takes one line for each block, and an empty line where a block holds only a line break', () => {
    expect(cleanRich('first<div>second</div><div><br></div><div>fourth</div>')).toBe('<p>first</p><p>second</p><p><br></p><p>fourth</p>');
  });

  it('keeps no empty line before the first or after the last one', () => {
    expect(cleanRich('<div><br></div><p>only</p><div><br></div><p><br></p>')).toBe('<p>only</p>');
  });

  it('does not read the white space between two blocks as a line', () => {
    expect(cleanRich('<p>one</p>\n  <p>two</p>\n<ul>\n <li>three</li>\n</ul>\n')).toBe('<p>one</p><p>two</p><ul><li>three</li></ul>');
  });

  it('reads the formatting an engine writes as a style', () => {
    const raw = '<span style="font-weight: bold">a</span><span style="font-weight: 700; font-style: italic">b</span><span style="text-decoration: underline">c</span><font style="background-color: yellow">d</font>';
    expect(cleanRich(raw)).toBe('<p><b>a</b><b><i>b</i></b><u>c</u><mark>d</mark></p>');
  });

  it('reads a highlight taken off again as no highlight', () => {
    expect(cleanRich('<span style="background-color: transparent">a</span><span style="background-color: rgba(0, 0, 0, 0)">b</span>')).toBe('<p>ab</p>');
  });

  it('reads a piece taken out of a highlight, or out of bold or italic, as taken out', () => {
    const highlighted = '<span style="background-color: rgb(251, 191, 36);">a<span style="background-color: transparent;">b</span>c</span>';
    expect(cleanRich(highlighted)).toBe('<p><mark>a</mark>b<mark>c</mark></p>');
    expect(cleanRich('<mark>a<span style="background-color: rgba(0, 0, 0, 0)">b</span></mark>')).toBe('<p><mark>a</mark>b</p>');
    expect(cleanRich('<b>a<span style="font-weight: normal">b</span></b><i>c<span style="font-style: normal">d</span></i>')).toBe('<p><b>a</b>b<i>c</i>d</p>');
  });

  it('writes the marks of a piece of text in one order', () => {
    expect(cleanRich('<mark><u><i><b>x</b></i></u></mark>')).toBe('<p><b><i><u><mark>x</mark></u></i></b></p>');
    expect(cleanRich('<strong><em>x</em></strong><ins>y</ins>')).toBe('<p><b><i>x</i></b><u>y</u></p>');
  });

  it('carries a list inside a list on as items of the outer one, and a stray item as a line', () => {
    expect(cleanRich('<ol><li>a<ul><li>b</li></ul></li><li>c</li></ol><li>d</li>')).toBe('<ol><li>a</li><li>b</li><li>c</li></ol><p>d</p>');
  });

  it('lets nothing else through', () => {
    const hostile = [
      '<p onclick="steal()">a<script>alert(1)</script><style>p{display:none}</style></p>',
      '<img src="x" onerror="alert(2)"><iframe src="https://example.com"></iframe>',
      '<a href="javascript:alert(3)">b</a><b style="position:fixed" class="x" id="y">c</b>',
      '<svg onload="alert(4)"><text>d</text></svg><object data="x"></object><form action="/x"><input value="e"><button>f</button></form>',
      '<h1>g</h1><table><tr><td>h</td></tr></table><template><b>i</b></template>',
    ].join('');
    const cleaned = cleanRich(hostile);
    expect(tagsOf(cleaned).filter((tag) => !ALLOWED.includes(tag))).toEqual([]);
    expect(hasAttributes(cleaned)).toBe(false);
    expect(cleaned).not.toMatch(/alert|steal|javascript|example\.com|display/);
    expect(cleaned).toBe('<p>a</p><p>b<b>c</b></p><p>g</p><p>h</p>');
  });

  it('keeps text that looks like a tag as text', () => {
    const cleaned = cleanRich('<p>1 &lt; 2 &amp; <b>&lt;script&gt;</b></p>');
    expect(cleaned).toBe('<p>1 &lt; 2 &amp; <b>&lt;script&gt;</b></p>');
    expect(richToText(cleaned)).toBe('1 < 2 & <script>');
  });

  it('gives the same note when it is read a second time', () => {
    const samples = [
      '<b>Kürsi ayeti.</b> Ezberlenecek.<div><ul><li>a</li><li><span style="background-color: rgb(251, 191, 36);">b</span></li></ul></div>',
      'first<div>second</div><div><br></div><div>fourth</div>',
      '<ol><li>a<ul><li>b</li></ul></li></ol>x<br>y',
    ];
    samples.forEach((sample) => {
      const once = cleanRich(sample);
      expect(cleanRich(once)).toBe(once);
    });
  });

  it('leaves out what is nested deeper than any note is, instead of failing on it', () => {
    // Browsers stop nesting at 512 elements themselves; this is deep enough to be past any note.
    const deep = `${'<div>'.repeat(400)}lost${'</div>'.repeat(400)}`;
    expect(() => cleanRich(deep)).not.toThrow();
    expect(cleanRich(`<p>kept</p>${deep}`)).toBe('<p>kept</p>');
    expect(richToText(`${'<b>'.repeat(400)}lost`)).toBe('');
    // What a note is ever made of is nowhere near that deep.
    expect(cleanRich(`${'<div>'.repeat(30)}<ul><li><b><i><u>a</u></i></b></li></ul>`)).toBe('<ul><li><b><i><u>a</u></i></b></li></ul>');
  });

  it('is empty for nothing, for white space and for what is not a string', () => {
    [null, undefined, '', '   ', '<p></p>', '<div><br></div>', '<script>x</script>'].forEach((value) => {
      expect(cleanRich(value)).toBe('');
    });
    expect(cleanRich(42)).toBe('<p>42</p>');
  });
});

describe('a note as plain text', () => {
  it('has a line for each paragraph and each line break, and a marker for each list item', () => {
    const rich = '<p><b>Kürsi ayeti.</b> Ezberlenecek.</p><p>Bkz. 59:22-24<br>ve 3:2</p><ul><li>bir</li><li><mark>iki</mark></li></ul><ol><li>üç</li><li>dört</li></ol>';
    expect(richToText(rich)).toBe('Kürsi ayeti. Ezberlenecek.\nBkz. 59:22-24\nve 3:2\n• bir\n• iki\n1. üç\n2. dört');
  });

  it('comes back unchanged through the editor\'s form', () => {
    ['one line', 'two\nlines', 'a gap\n\nbetween', '  kept  spaces  ', 'İstanbul’da ıslak ğ', '1 < 2 & 3 > 2'].forEach((text) => {
      expect(richToText(textToRich(text))).toBe(text);
    });
    expect(textToRich('')).toBe('');
    expect(textToRich('  \n ')).toBe('');
  });

  it('keeps a line that only looks empty as an empty line, in a note written before there was an editor', () => {
    // The old field kept "a", a line holding one space, "b". Edited now, the gap must stay.
    expect(textToRich('a\n \nb')).toBe('<p>a</p><p><br></p><p>b</p>');
    expect(richToText(textToRich('a\n \nb'))).toBe('a\n\nb');
    expect(noteFromHtml(textToRich('a\n\t\nb'), true).text).toBe('a\n\nb');
  });

  it('leaves the joiner of Persian words where it is', () => {
    // U+200C keeps two letters apart inside one word; only the editor's own marker, U+200B, goes.
    const word = 'می\u200cخواهم';
    expect(richToText(textToRich(word))).toBe(word);
    expect(noteFromHtml(textToRich(word), true).text).toBe(word);
    expect(cleanRich(`<p><b>${word}</b></p>`)).toBe(`<p><b>${word}</b></p>`);
  });

  it('reads a space that cannot break as a space', () => {
    expect(richToText('<p>a&nbsp;&nbsp;b</p>')).toBe('a  b');
  });
});

describe('what is saved', () => {
  it('is the text alone for a note written plainly', () => {
    expect(noteFromHtml('first<div>second</div>')).toEqual({ text: 'first\nsecond', rich: null });
    expect(hasFormatting('<p>first</p><p>second</p>')).toBe(false);
  });

  it('is the text and the formatted note when there is formatting', () => {
    expect(noteFromHtml('<b>a</b> b')).toEqual({ text: 'a b', rich: '<p><b>a</b> b</p>' });
    expect(noteFromHtml('<ul><li>a</li></ul>')).toEqual({ text: '• a', rich: '<ul><li>a</li></ul>' });
    expect(hasFormatting('<p>a <mark>b</mark></p>')).toBe(true);
  });

  it('takes a new line inside the editor\'s text for a line the reader made, and nowhere else', () => {
    // The editor keeps white space as typed, so there a new line in a text is a line.
    expect(noteFromHtml('<p>a\nb</p>', true)).toEqual({ text: 'a\nb', rich: null });
    expect(noteFromHtml('<p><b>a</b>\nb\n</p><ul><li>c\nd</li></ul>', true)).toEqual({ text: 'a\nb\n• c\nd', rich: '<p><b>a</b><br>b</p><ul><li>c<br>d</li></ul>' });
    // In a note that comes from a file it is only how the file was laid out.
    expect(noteFromHtml('<p><b>a</b></p>\n<p>b</p>')).toEqual({ text: 'a\nb', rich: '<p><b>a</b></p><p>b</p>' });
    expect(cleanRich('<p><b>a</b>\nb</p>')).toBe('<p><b>a</b>\nb</p>');
  });

  it('is nothing for an editor left empty', () => {
    ['', '<br>', '<div><br></div>', '<p>&nbsp;</p>', '<ul><li><br></li></ul>'].forEach((html) => {
      expect(noteFromHtml(html)).toEqual({ text: '', rich: null });
    });
  });
});

describe('a note on the screen', () => {
  const markup = (nodes) => renderToStaticMarkup(<div>{nodes}</div>);

  it('is drawn from the same nine tags', () => {
    const rich = '<p><b>a</b> b</p><p><br></p><ul><li><i>c</i></li></ul><ol><li><u><mark>d</mark></u></li></ol>';
    expect(markup(renderRich(rich))).toBe('<div><p><b>a</b> b</p><p><br/></p><ul><li><i>c</i></li></ul><ol><li><u><mark>d</mark></u></li></ol></div>');
  });

  it('draws what cannot be trusted as what it is cleaned to', () => {
    expect(markup(renderRich('<p onclick="x()">a<img src=x onerror=alert(1)><script>alert(2)</script></p>'))).toBe('<div><p>a</p></div>');
  });

  it('hands every piece of text to the caller, which may draw it its own way', () => {
    const seen = [];
    const view = markup(renderRich('<p>see <b>2:255</b></p>', (text, key) => {
      seen.push(text);
      return <span key={key} className="ref">{text}</span>;
    }));
    expect(seen).toEqual(['see ', '2:255']);
    expect(view).toBe('<div><p><span class="ref">see </span><b><span class="ref">2:255</span></b></p></div>');
  });

  it('is one line with its formatting where only its beginning is shown', () => {
    const rich = '<p><b>a</b> b</p><p>c<br>d</p><ul><li>e</li><li><mark>f</mark></li></ul><ol><li>g</li></ol>';
    expect(markup(renderRichLine(rich))).toBe('<div><b>a</b> b c d • e • <mark>f</mark> 1. g</div>');
  });
});

describe('the editor, where the engine has editing commands', () => {
  const saved = {};
  let shimmed = false;
  let host;
  let root;
  let mounted;
  let commands;
  let refuseInsert;
  let editor;
  let onLeave;

  const mount = async (props = {}) => {
    editor = React.createRef();
    onLeave = jest.fn();
    // This is React's own render, not Testing Library's, and it needs act.
    // eslint-disable-next-line testing-library/no-unnecessary-act
    await act(async () => {
      root.render(<RichNoteEditor ref={editor} onLeave={onLeave} placeholder="Write a note..." {...props} />);
    });
    mounted = true;
  };
  const body = () => host.querySelector('[role="textbox"]');
  const tool = (label) => host.querySelector(`[aria-label="${label}"]`);
  const click = async (element) => {
    await act(async () => {
      element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  };
  const caret = async (node, offset) => {
    await act(async () => {
      const range = document.createRange();
      range.setStart(node, offset);
      range.collapse(true);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
  };

  beforeEach(() => {
    commands = [];
    refuseInsert = false;
    ['execCommand', 'queryCommandSupported', 'queryCommandState', 'queryCommandEnabled'].forEach((name) => {
      saved[name] = document[name];
    });
    document.execCommand = (command, _ui, value) => {
      commands.push(value === null || value === undefined ? command : `${command} ${value}`);
      return !(refuseInsert && command === 'insertText');
    };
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
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    mounted = false;
  });

  afterEach(async () => {
    if (mounted) {
      await act(async () => {
        root.unmount();
      });
    }
    host.remove();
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

  it('opens with the note, a highlight in the form the commands write it, and reads it back as it was', async () => {
    await mount({ rich: '<p><b>a</b> <mark>b</mark></p><ul><li>c</li></ul>' });
    expect(body().innerHTML).toBe('<p><b>a</b> <span style="background-color: #fbbf24;">b</span></p><ul><li>c</li></ul>');
    expect(editor.current.read()).toEqual({ text: 'a b\n• c', rich: '<p><b>a</b> <mark>b</mark></p><ul><li>c</li></ul>' });
  });

  it('opens with a plain note as one paragraph for each line', async () => {
    await mount({ text: 'first\n\nthird' });
    expect(body().innerHTML).toBe('<p>first</p><p><br></p><p>third</p>');
    expect(editor.current.read()).toEqual({ text: 'first\n\nthird', rich: null });
  });

  it('names its tools as it is told to, and in English where it is not told', async () => {
    await mount({ labels: { bold: 'Kalın', redo: 'Yinele' } });
    const names = [...host.querySelectorAll('[role="toolbar"] button')].map((key) => key.getAttribute('aria-label'));
    expect(names).toEqual(['Kalın', 'Italic', 'Underline', 'Highlight', 'Bulleted list', 'Numbered list', 'Undo', 'Yinele']);
  });

  it('gives its tools to the engine\'s commands', async () => {
    await mount({ text: 'a' });
    await click(tool('Bold'));
    await click(tool('Bulleted list'));
    await click(tool('Undo'));
    expect(commands).toEqual(['bold', 'insertUnorderedList', 'undo']);
  });

  it('shows a highlight switched on at the cursor before anything is typed, and off again', async () => {
    await mount({ text: 'ab' });
    const text = body().querySelector('p').firstChild;
    await caret(text, 1);
    const key = tool('Highlight');
    expect(key.getAttribute('aria-pressed')).toBe('false');
    await click(key);
    expect(commands).toEqual(['hiliteColor #fbbf24']);
    expect(key.getAttribute('aria-pressed')).toBe('true');
    // A second press takes back the first, though the text shows neither.
    await click(key);
    expect(commands).toEqual(['hiliteColor #fbbf24', 'hiliteColor transparent']);
    expect(key.getAttribute('aria-pressed')).toBe('false');
    // Once the cursor is somewhere else the text itself says what is highlighted there.
    await click(key);
    expect(key.getAttribute('aria-pressed')).toBe('true');
    await caret(text, 2);
    expect(key.getAttribute('aria-pressed')).toBe('false');
  });

  it('takes a selected piece out of a highlight with the engine\'s command', async () => {
    await mount({ rich: '<p>a <mark>bcd</mark></p>' });
    const text = body().querySelector('span').firstChild;
    await act(async () => {
      const range = document.createRange();
      range.setStart(text, 1);
      range.setEnd(text, 2);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(tool('Highlight').getAttribute('aria-pressed')).toBe('true');
    await click(tool('Highlight'));
    expect(commands).toEqual(['hiliteColor transparent']);
  });

  // The engines drop a see-through background from what is to be typed, so their command
  // cannot end a highlight at the cursor. The editor divides the highlight itself.
  it('leads the cursor out of the highlight it stands in, so that what is typed next is plain', async () => {
    await mount({ rich: '<p>a <mark>bc</mark></p>' });
    await caret(body().querySelector('span').firstChild, 1);
    expect(tool('Highlight').getAttribute('aria-pressed')).toBe('true');
    await click(tool('Highlight'));
    expect(commands).toEqual([]);
    expect(tool('Highlight').getAttribute('aria-pressed')).toBe('false');
    const paragraph = body().querySelector('p');
    expect([...paragraph.childNodes].map((node) => (node.nodeType === 3 ? JSON.stringify(node.nodeValue) : node.textContent))).toEqual(['"a "', 'b', '"\u200b"', 'c']);
    // The cursor waits between the two halves, behind a character that is not part of the note.
    const selection = window.getSelection();
    expect(selection.anchorNode).toBe(paragraph.childNodes[2]);
    expect(selection.anchorOffset).toBe(1);
    expect(editor.current.read()).toEqual({ text: 'a bc', rich: '<p>a <mark>bc</mark></p>' });
    await act(async () => {
      paragraph.childNodes[2].nodeValue += 'X';
      body().dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(editor.current.read()).toEqual({ text: 'a bXc', rich: '<p>a <mark>b</mark>X<mark>c</mark></p>' });
  });

  it('knows the highlight a note ends with, where the cursor stands as the editor opens', async () => {
    await mount({ rich: '<p>a <mark>bc</mark></p>' });
    // The end of the note, as focus() sets it: behind the last paragraph, not inside its text.
    await act(async () => {
      editor.current.focus();
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(window.getSelection().anchorNode).toBe(body());
    expect(tool('Highlight').getAttribute('aria-pressed')).toBe('true');
    await click(tool('Highlight'));
    expect(commands).toEqual([]);
    expect(tool('Highlight').getAttribute('aria-pressed')).toBe('false');
    expect(body().innerHTML).toBe('<p>a <span style="background-color: #fbbf24;">bc</span>\u200b</p>');
    expect(window.getSelection().anchorNode).toBe(body().querySelector('p').lastChild);
  });

  it('leaves no empty highlight behind when the cursor stood at its end or at its beginning', async () => {
    await mount({ rich: '<p><mark>bc</mark> d</p>' });
    await caret(body().querySelector('span').firstChild, 2);
    await click(tool('Highlight'));
    expect(body().querySelectorAll('span')).toHaveLength(1);
    expect(body().querySelector('p').innerHTML).toBe('<span style="background-color: #fbbf24;">bc</span>\u200b d');
    await caret(body().querySelector('span').firstChild, 0);
    await click(tool('Highlight'));
    expect(body().querySelectorAll('span')).toHaveLength(1);
    expect(body().querySelector('p').firstChild.nodeValue).toBe('\u200b');
    expect(editor.current.read()).toEqual({ text: 'bc d', rich: '<p><mark>bc</mark> d</p>' });
  });

  const paste = async (text) => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    event.clipboardData = { getData: (type) => (type === 'text/plain' ? text : '<b>not this</b>') };
    await act(async () => {
      body().dispatchEvent(event);
    });
    return event;
  };

  it('takes only the words of what is pasted, through the command that can be undone', async () => {
    await mount({ text: 'ab' });
    await caret(body().querySelector('p').firstChild, 1);
    const event = await paste('X');
    expect(event.defaultPrevented).toBe(true);
    expect(commands).toEqual(['insertText X']);
  });

  it('does not lose what is pasted where the engine refuses that command', async () => {
    refuseInsert = true;
    await mount({ text: 'ab' });
    await caret(body().querySelector('p').firstChild, 1);
    await paste('X\nY');
    expect(editor.current.read()).toEqual({ text: 'aX\nYb', rich: null });
    // The cursor stands after what came in.
    await paste('!');
    expect(editor.current.read().text).toBe('aX\nY!b');
  });

  it('gives back a character without width that the reader\'s own note holds, and still takes its own away', async () => {
    // Text copied from a page often has U+200B in it; the editor uses the same character for
    // the place where a highlight is left. Only the editor's own may go.
    const own = 'uzun\u200bkelime ve <vurgu>';
    await mount({ text: own });
    expect(body().textContent).not.toContain('\u200b');
    expect(editor.current.read()).toEqual({ text: own, rich: null });
    // The editor's own marker, put in while the note is open, is not part of the note.
    await act(async () => {
      body().querySelector('p').appendChild(document.createTextNode('\u200b sonra'));
    });
    expect(editor.current.read().text).toBe(`${own} sonra`);
  });

  it('keeps that character in what is pasted too', async () => {
    refuseInsert = true;
    await mount({ text: 'ab' });
    await caret(body().querySelector('p').firstChild, 1);
    await paste('x\u200by');
    expect(editor.current.read().text).toBe('ax\u200byb');
    refuseInsert = false;
    await paste('p\u200bq');
    expect(commands[commands.length - 1]).toBe('insertText p\u2060\ufeffq');
  });

  it('gives back exactly what a note holds, whichever characters without width those are', async () => {
    // The disguise uses U+2060 and U+FEFF; a note that holds these itself, side by side or
    // next to U+200B, comes back as it was.
    const through = async (own) => {
      await mount({ text: own });
      const seen = body().textContent;
      const read = editor.current.read();
      await act(async () => { root.unmount(); });
      root = createRoot(host);
      mounted = false;
      return { seen, read };
    };
    const notes = ['a\u2060\ufeffb', 'a\u200b\u2060\ufeffb', 'a\u2060b', 'a\ufeffb', '\u2060\u2060\u200b\u200b\ufeff\u2060', '5\u00a0km ve 3\u00a0\u2060\u00a0m', 'düz metin'];
    for (let index = 0; index < notes.length; index += 1) {
      const { seen, read } = await through(notes[index]);
      expect(seen).not.toContain('\u200b');
      expect(read).toEqual({ text: notes[index], rich: null });
    }
  });

  it('keeps a space that does not break where the reader put one, and reads the engine\'s own as the space that was typed', async () => {
    await mount({ text: '5\u00a0km yol' });
    // The engine writes a hard space for a space typed at the end of a line or after another.
    await act(async () => {
      body().querySelector('p').appendChild(document.createTextNode(' \u00a0sonra'));
    });
    expect(editor.current.read()).toEqual({ text: '5\u00a0km yol  sonra', rich: null });
    // Typed into the disguise of the reader's own, nothing invisible is left behind.
    await act(async () => {
      const first = body().querySelector('p').firstChild;
      first.nodeValue = first.nodeValue.replace('\u2060\u00a0', '\u2060x\u00a0');
    });
    expect(editor.current.read().text).toBe('5x km yol  sonra');
  });

  const copyEvent = (type) => {
    const carried = {};
    const event = new Event(type, { bubbles: true, cancelable: true });
    event.clipboardData = { setData: (kind, value) => { carried[kind] = value; }, getData: (kind) => carried[kind] || '' };
    return { event, carried };
  };
  const selectAll = async () => {
    await act(async () => {
      const range = document.createRange();
      range.selectNodeContents(body());
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
  };

  it('hands over what is copied without its own marker, and the reader\'s own character as it is', async () => {
    await mount({ rich: '<p><mark>ab</mark> c\u200bd</p>' });
    // The editor's own marker, as it stands after a highlight was left.
    await act(async () => {
      body().querySelector('p').insertBefore(document.createTextNode('\u200b'), body().querySelector('mark, span').nextSibling);
    });
    await selectAll();
    const { event, carried } = copyEvent('copy');
    await act(async () => { body().dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(carried['text/plain']).toBe('ab c\u200bd');
    expect(carried['text/html']).not.toContain('\u2060');
    expect((carried['text/html'].match(/\u200b/g) || []).length).toBe(1);
    // With nothing selected the engine is left to itself.
    await caret(body().querySelector('p').lastChild, 1);
    const none = copyEvent('copy');
    await act(async () => { body().dispatchEvent(none.event); });
    expect(none.event.defaultPrevented).toBe(false);
  });

  it('takes what is cut out of the note, handing it over the same way', async () => {
    await mount({ text: 'kesilecek' });
    await selectAll();
    const { event, carried } = copyEvent('cut');
    await act(async () => { body().dispatchEvent(event); });
    expect(carried['text/plain']).toBe('kesilecek');
    expect(commands).toContain('delete');
  });

  it('says what it holds as it is taken down', async () => {
    await mount({ text: 'ab' });
    await act(async () => {
      body().innerHTML = '<p>ab <b>cd</b></p>';
    });
    expect(onLeave).not.toHaveBeenCalled();
    await act(async () => {
      root.unmount();
    });
    mounted = false;
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(onLeave).toHaveBeenCalledWith({ text: 'ab cd', rich: '<p>ab <b>cd</b></p>' });
  });
});
