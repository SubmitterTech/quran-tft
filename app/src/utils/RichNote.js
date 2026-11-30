import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';

/*
    A bookmark's note may carry a little formatting: bold, italic, underline, highlight and lists.
    It is kept as HTML made of nine tags and nothing else (b i u mark ul ol li p br), with no
    attributes. Whatever is read, from the editor, from storage or from a backup file, is taken
    apart into paragraphs and lists first and written out again from that, so nothing but these
    tags and plain text can come through.
*/

// Left out together with everything inside them; any other unknown element only loses its tag.
const DROPPED = new Set([
    'SCRIPT', 'STYLE', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH', 'HEAD', 'TITLE',
    'NOSCRIPT', 'TEXTAREA', 'SELECT', 'BUTTON', 'INPUT', 'IMG', 'VIDEO', 'AUDIO', 'CANVAS', 'LINK', 'META',
]);
const BLOCKS = new Set([
    'P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'SECTION', 'ARTICLE',
    'HEADER', 'FOOTER', 'ASIDE', 'NAV', 'MAIN', 'TABLE', 'TBODY', 'THEAD', 'TR', 'TD', 'TH',
    'DL', 'DT', 'DD', 'FIGURE', 'FIGCAPTION', 'HR', 'ADDRESS', 'FORM', 'FIELDSET',
]);
const MARK_TAGS = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', INS: 'u', MARK: 'mark' };
const MARK_ORDER = ['b', 'i', 'u', 'mark'];
// A note written by hand nests a few elements deep; what goes deeper than this is left out.
const MAX_DEPTH = 64;
const NO_MARKS = '';
// A character without width. The editor puts one where the cursor leaves a highlight (see
// leaveHighlight); it is never part of what is read from the editor.
const GAP = '\u200b';
const GAPS = /\u200b/g;
// A note may hold that character itself (text copied from a page often does), and it may hold a
// space that does not break, which the engine also writes on its own for a space that was
// typed. While a note is in the editor each of the reader's own is written in a disguise, U+2060
// before it (U+200B as U+2060 U+FEFF, and U+2060 itself twice), and comes back as it was when
// the editor is read. What stands there without the disguise is the editor's or the engine's:
// the marker goes, and a hard space is the space that was typed. A U+2060 left on its own is
// half of a pair someone typed into, and goes too.
const hideGaps = (text) => String(text).replace(/[\u200b\u2060\u00a0]/g, (found) => `\u2060${found === GAP ? '\ufeff' : found}`);
const showGaps = (text) => text.replace(/\u2060([\u2060\ufeff\u00a0])|\u2060|\u00a0/g, (found, second) => {
    if (second === undefined) {
        return found === '\u00a0' ? ' ' : '';
    }
    return second === '\ufeff' ? GAP : second;
});

const hasMark = (marks, mark) => marks.split(' ').includes(mark);
const withMark = (marks, mark) => (hasMark(marks, mark) ? marks : MARK_ORDER.filter((each) => each === mark || hasMark(marks, each)).join(' '));
const withoutMark = (marks, mark) => marks.split(' ').filter((each) => each && each !== mark).join(' ');

const isColour = (value) => {
    const colour = String(value || '').replace(/\s+/g, '').toLowerCase();
    if (!colour || colour === 'transparent' || colour === 'initial' || colour === 'inherit' || colour === 'unset' || colour === 'none') {
        return false;
    }
    // A colour that is fully see-through is no highlight.
    return !/^rgba\(.*,0(\.0+)?\)$/.test(colour);
};

// What an element's own style adds or takes away: the browser's editing commands write a
// highlight, and on some engines bold and the others too, as a span with a style, and they take
// a piece out of a highlight by giving it a see-through background of its own.
const marksOfStyle = (element, marks) => {
    const style = element.style;
    if (!style) {
        return marks;
    }
    let next = marks;
    const weight = String(style.fontWeight || '');
    if (weight === 'bold' || weight === 'bolder' || parseInt(weight, 10) >= 600) {
        next = withMark(next, 'b');
    } else if (weight === 'normal' || parseInt(weight, 10) <= 500) {
        next = withoutMark(next, 'b');
    }
    if (style.fontStyle === 'italic' || style.fontStyle === 'oblique') {
        next = withMark(next, 'i');
    } else if (style.fontStyle === 'normal') {
        next = withoutMark(next, 'i');
    }
    if (`${style.textDecoration || ''} ${style.textDecorationLine || ''}`.includes('underline')) {
        next = withMark(next, 'u');
    }
    if (isColour(style.backgroundColor)) {
        next = withMark(next, 'mark');
    } else if (style.backgroundColor) {
        next = withoutMark(next, 'mark');
    }
    return next;
};

/*
    The note as a list of blocks: { type: 'p', runs } and { type: 'ul' | 'ol', items: [runs] }.
    A run is { text, marks } or { br: true }; marks is a string such as 'b i'.

    `typed` says the source is the editor's own content, where a new line inside a text is a
    line the reader made (the editor keeps white space as it is typed). Anywhere else such a new
    line is only the way the source was laid out.
*/
const readBlocks = (html, typed = false) => {
    const source = String(html ?? '');
    if (!source.trim() || typeof DOMParser === 'undefined') {
        return [];
    }
    let body;
    try {
        body = new DOMParser().parseFromString(`<body>${source}</body>`, 'text/html').body;
    } catch (_error) {
        return [];
    }
    if (!body) {
        return [];
    }

    const blocks = [];
    let paragraph = null;
    let list = null;
    let item = null;

    const endParagraph = () => {
        if (paragraph) {
            // White space between two blocks of the source is not a line; an empty line is
            // written with a line break.
            const meant = paragraph.some((run) => run.br || run.text.replace(/\u00a0/g, ' ').trim());
            if (meant) {
                blocks.push({ type: 'p', runs: paragraph });
            }
            paragraph = null;
        }
    };
    const endList = () => {
        if (list) {
            if (list.items.length > 0) {
                blocks.push(list);
            }
            list = null;
            item = null;
        }
    };
    const target = () => {
        if (list) {
            if (!item) {
                item = [];
                list.items.push(item);
            }
            return item;
        }
        if (!paragraph) {
            paragraph = [];
        }
        return paragraph;
    };

    const walk = (node, marks, depth) => {
        if (depth > MAX_DEPTH) {
            return;
        }
        node.childNodes.forEach((child) => {
            if (child.nodeType === 3) {
                if (!typed) {
                    if (child.nodeValue) {
                        target().push({ text: child.nodeValue, marks });
                    }
                    return;
                }
                showGaps(child.nodeValue.replace(GAPS, '')).split('\n').forEach((piece, index) => {
                    if (index > 0) {
                        target().push({ br: true });
                    }
                    if (piece) {
                        target().push({ text: piece, marks });
                    }
                });
                return;
            }
            if (child.nodeType !== 1) {
                return;
            }
            const tag = String(child.tagName || '').toUpperCase();
            if (DROPPED.has(tag)) {
                return;
            }
            if (tag === 'BR') {
                target().push({ br: true });
                return;
            }
            if (tag === 'UL' || tag === 'OL') {
                // A list inside a list goes on as further items of the outer one.
                if (list) {
                    item = null;
                    walk(child, marks, depth + 1);
                    item = null;
                    return;
                }
                endParagraph();
                list = { type: tag === 'UL' ? 'ul' : 'ol', items: [] };
                item = null;
                walk(child, marks, depth + 1);
                endList();
                return;
            }
            if (tag === 'LI' && list) {
                item = [];
                list.items.push(item);
                walk(child, marksOfStyle(child, marks), depth + 1);
                item = null;
                return;
            }
            if (BLOCKS.has(tag) || tag === 'LI') {
                if (list) {
                    // A block inside an item is a new line of that item.
                    if (item && item.length > 0) {
                        item.push({ br: true });
                    }
                    walk(child, marksOfStyle(child, marks), depth + 1);
                    return;
                }
                endParagraph();
                walk(child, marksOfStyle(child, marks), depth + 1);
                endParagraph();
                return;
            }
            const own = MARK_TAGS[tag] ? withMark(marks, MARK_TAGS[tag]) : marks;
            walk(child, marksOfStyle(child, own), depth + 1);
        });
    };
    try {
        walk(body, NO_MARKS, 0);
    } catch (_error) {
        return [];
    }
    endParagraph();
    endList();

    const tidy = (runs) => {
        // The line break a browser leaves at the end of a line stands for nothing.
        const kept = runs.filter((run) => run.br || run.text !== '');
        while (kept.length > 0 && kept[kept.length - 1].br) {
            kept.pop();
        }
        const merged = [];
        kept.forEach((run) => {
            const last = merged[merged.length - 1];
            if (!run.br && last && !last.br && last.marks === run.marks) {
                last.text += run.text;
            } else {
                merged.push({ ...run });
            }
        });
        return merged;
    };
    const isBlank = (runs) => runs.every((run) => run.br || !run.text.replace(/\u00a0/g, ' ').trim());

    const tidied = blocks
        .map((block) => (block.type === 'p'
            ? { type: 'p', runs: tidy(block.runs) }
            : { type: block.type, items: block.items.map(tidy).filter((runs) => !isBlank(runs)) }))
        .filter((block) => block.type === 'p' || block.items.length > 0);

    // Empty lines stay between paragraphs, not before the first or after the last one.
    while (tidied.length > 0 && tidied[0].type === 'p' && isBlank(tidied[0].runs)) {
        tidied.shift();
    }
    while (tidied.length > 0 && tidied[tidied.length - 1].type === 'p' && isBlank(tidied[tidied.length - 1].runs)) {
        tidied.pop();
    }
    return tidied.map((block) => (block.type === 'p' && isBlank(block.runs) ? { type: 'p', runs: [] } : block));
};

const escapeText = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const writeRuns = (runs) => runs.map((run) => {
    if (run.br) {
        return '<br>';
    }
    const marks = run.marks ? run.marks.split(' ') : [];
    return `${marks.map((mark) => `<${mark}>`).join('')}${escapeText(run.text)}${marks.slice().reverse().map((mark) => `</${mark}>`).join('')}`;
}).join('');

const writeBlocks = (blocks) => blocks.map((block) => {
    if (block.type === 'p') {
        return `<p>${block.runs.length > 0 ? writeRuns(block.runs) : '<br>'}</p>`;
    }
    return `<${block.type}>${block.items.map((runs) => `<li>${writeRuns(runs)}</li>`).join('')}</${block.type}>`;
}).join('');

/** The note with nothing in it but the nine tags; an empty string when nothing is left. */
export const cleanRich = (html) => writeBlocks(readBlocks(html));

// In text that was not read from the editor a hard space is read as a space: markup from
// elsewhere is full of them. What the editor hands over holds only the reader's own (`hard`).
const textOfRuns = (runs, hard) => runs.map((run) => {
    if (run.br) return '\n';
    return hard ? run.text : run.text.replace(/\u00a0/g, ' ');
}).join('');

const textOfBlocks = (blocks, hard = false) => blocks.map((block) => {
    if (block.type === 'p') {
        return textOfRuns(block.runs, hard);
    }
    return block.items.map((runs, index) => `${block.type === 'ul' ? '•' : `${index + 1}.`} ${textOfRuns(runs, hard)}`).join('\n');
}).join('\n');

/** The note as plain text: what search, older versions and the delete question read. */
export const richToText = (html) => textOfBlocks(readBlocks(html));

/** A plain note as the editor takes it: one paragraph for each line. */
export const textToRich = (text) => {
    const source = String(text ?? '');
    if (!source.trim()) {
        return '';
    }
    // A line with nothing on it but a stray space is an empty line to the one who wrote it, and
    // is kept as one; left as a space it would be taken for the gap between two paragraphs.
    return source.split(/\r?\n/).map((line) => `<p>${line.trim() ? escapeText(line) : '<br>'}</p>`).join('');
};

const isFormatted = (blocks) => blocks.some((block) => (block.type === 'p'
    ? block.runs.some((run) => !run.br && run.marks)
    : true));

/** Whether the note says anything a plain text would not. */
export const hasFormatting = (html) => isFormatted(readBlocks(html));

/**
 * What the editor's content comes to when it is saved: the plain text always, and the formatted
 * note only when it has formatting, so a note written plainly is stored as it always was.
 * `typed` is for the editor's own content (see readBlocks).
 */
export const noteFromHtml = (html, typed = false) => {
    const blocks = readBlocks(html, typed);
    const text = textOfBlocks(blocks, typed);
    if (!text.trim()) {
        return { text: '', rich: null };
    }
    return { text, rich: isFormatted(blocks) ? writeBlocks(blocks) : null };
};

const renderRuns = (runs, renderText, keyPrefix) => runs.map((run, index) => {
    const key = `${keyPrefix}-${index}`;
    if (run.br) {
        return <br key={key} />;
    }
    const marks = run.marks ? run.marks.split(' ') : [];
    return marks.reduceRight(
        (inner, mark) => React.createElement(mark, { key }, inner),
        <React.Fragment key={key}>{renderText(run.text, key)}</React.Fragment>
    );
});

const plainText = (text) => text;

/**
 * The note as React elements. `renderText` is given every piece of text and may return elements
 * of its own, which is how the verse view keeps the references in a note clickable.
 */
export const renderRich = (html, renderText = plainText, keyPrefix = 'rn') => readBlocks(html).map((block, index) => {
    const key = `${keyPrefix}-${index}`;
    if (block.type === 'p') {
        return <p key={key}>{block.runs.length > 0 ? renderRuns(block.runs, renderText, key) : <br />}</p>;
    }
    return React.createElement(
        block.type,
        { key },
        block.items.map((runs, itemIndex) => <li key={`${key}-${itemIndex}`}>{renderRuns(runs, renderText, `${key}-${itemIndex}`)}</li>)
    );
});

/** The note on one line, formatting kept, for a row that shows only its beginning. */
export const renderRichLine = (html, keyPrefix = 'rl') => {
    const runs = [];
    readBlocks(html).forEach((block) => {
        const lines = block.type === 'p' ? [block.runs] : block.items.map((item, index) => [{ text: block.type === 'ul' ? '• ' : `${index + 1}. `, marks: NO_MARKS }, ...item]);
        lines.forEach((line) => {
            if (runs.length > 0 && line.length > 0) {
                runs.push({ text: ' ', marks: NO_MARKS });
            }
            line.forEach((run) => runs.push(run.br ? { text: ' ', marks: NO_MARKS } : run));
        });
    });
    return renderRuns(runs, plainText, keyPrefix);
};

/*
    The editor. It is the browser's own editable region and editing commands: every engine the
    app runs on has them, they follow the keyboard of the device as any text field does, and they
    add nothing to what the app ships. What they produce differs from engine to engine, which is
    why nothing is kept as they left it: saving goes through noteFromHtml.
*/
export const canEditRich = () => {
    try {
        return typeof document !== 'undefined'
            && typeof document.execCommand === 'function'
            && typeof document.queryCommandSupported === 'function'
            && document.queryCommandSupported('bold')
            && 'contentEditable' in document.documentElement;
    } catch (_error) {
        return false;
    }
};

const HIGHLIGHT = '#fbbf24';

// Heroicons, 24 px outline.
const TOOL_ICONS = {
    bold: 'M6.75 3.744h-.753v8.25h7.125a4.125 4.125 0 0 0 0-8.25H6.75Zm0 0v.38m0 16.122h6.747a4.5 4.5 0 0 0 0-9.001h-7.5v9h.753Zm0 0v-.37m0-15.751h6a3.75 3.75 0 1 1 0 7.5h-6m0-7.5v7.5m0 0v8.25m0-8.25h6.375a4.125 4.125 0 0 1 0 8.25H6.75m.747-15.38h4.875a3.375 3.375 0 0 1 0 6.75H7.497v-6.75Zm0 7.5h5.25a3.75 3.75 0 0 1 0 7.5h-5.25v-7.5Z',
    italic: 'M5.248 20.246H9.05m0 0h3.696m-3.696 0 5.893-16.502m0 0h-3.697m3.697 0h3.803',
    underline: 'M17.995 3.744v7.5a6 6 0 1 1-12 0v-7.5m-2.25 16.502h16.5',
    highlight: 'M9.53 16.122a3 3 0 0 0-5.78 1.128 2.25 2.25 0 0 1-2.4 2.245 4.5 4.5 0 0 0 8.4-2.245c0-.399-.078-.78-.22-1.128Zm0 0a15.998 15.998 0 0 0 3.388-1.62m-5.043-.025a15.994 15.994 0 0 1 1.622-3.395m3.42 3.42a15.995 15.995 0 0 0 4.764-4.648l3.876-5.814a1.151 1.151 0 0 0-1.597-1.597L14.146 6.32a15.996 15.996 0 0 0-4.649 4.763m3.42 3.42a6.776 6.776 0 0 0-3.42-3.42',
    bullets: 'M8.25 6.75h12M8.25 12h12m-12 5.25h12M3.75 6.75h.007v.008H3.75V6.75Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0ZM3.75 12h.007v.008H3.75V12Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm-.375 5.25h.007v.008H3.75v-.008Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Z',
    numbers: 'M8.242 5.992h12m-12 6.003H20.24m-12 5.999h12M4.117 7.495v-3.75H2.99m1.125 3.75H2.99m1.125 0H5.24m-1.92 2.577a1.125 1.125 0 1 1 1.591 1.59l-1.83 1.83h2.16M2.99 15.745h1.125a1.125 1.125 0 0 1 0 2.25H3.74m0-.002h.375a1.125 1.125 0 0 1 0 2.25H2.99',
    undo: 'M9 15 3 9m0 0 6-6M3 9h12a6 6 0 0 1 0 12h-3',
    redo: 'm15 15 6-6m0 0-6-6m6 6H9a6 6 0 0 0 0 12h3',
};

const TOOLS = [
    { id: 'bold', command: 'bold', label: 'Bold' },
    { id: 'italic', command: 'italic', label: 'Italic' },
    { id: 'underline', command: 'underline', label: 'Underline' },
    { id: 'highlight', label: 'Highlight' },
    null,
    { id: 'bullets', command: 'insertUnorderedList', label: 'Bulleted list' },
    { id: 'numbers', command: 'insertOrderedList', label: 'Numbered list' },
    null,
    { id: 'undo', command: 'undo', label: 'Undo', action: true },
    { id: 'redo', command: 'redo', label: 'Redo', action: true },
];

const queryState = (command) => {
    try {
        return Boolean(document.queryCommandState(command));
    } catch (_error) {
        return false;
    }
};

const queryEnabled = (command) => {
    try {
        return Boolean(document.queryCommandEnabled(command));
    } catch (_error) {
        return true;
    }
};

// The highlight the cursor stands in, if it stands in one. The engine's own answer cannot be
// used: it reports the background of whatever lies behind the text, the editor's own included.
const highlightAt = (body) => {
    const selection = typeof window.getSelection === 'function' ? window.getSelection() : null;
    if (!selection || selection.rangeCount === 0) {
        return null;
    }
    // Where the selection begins; a selection that begins at an element begins at the first
    // text inside it. A cursor that stands behind an element (at the end of the note, where the
    // editor puts it as it opens) stands at the end of the text in that element: that is where
    // the engine types.
    const range = selection.getRangeAt(0);
    let node = range.startContainer;
    if (node && node.nodeType === 1) {
        const behind = selection.isCollapsed && range.startOffset > 0 ? node.childNodes[range.startOffset - 1] : null;
        if (behind) {
            node = behind;
            while (node.nodeType === 1 && node.lastChild) {
                node = node.lastChild;
            }
        } else {
            node = node.childNodes[range.startOffset] || node;
            while (node && node.nodeType === 1 && node.firstChild) {
                node = node.firstChild;
            }
        }
    }
    if (node && node.nodeType === 3) {
        node = node.parentNode;
    }
    while (node && node !== body && body.contains(node)) {
        if (node.style && node.style.backgroundColor) {
            return isColour(node.style.backgroundColor) ? node : null;
        }
        if (node.tagName === 'MARK') {
            return node;
        }
        node = node.parentNode;
    }
    return null;
};

const isHighlighted = (body) => Boolean(highlightAt(body));

const holdsNothing = (node) => node.textContent.replace(GAPS, '') === '' && !node.querySelector('br');

/*
    Takes the cursor out of the highlight it stands in, so that what is typed next is plain.
    The engines' own command cannot do this: what is to be typed takes on a colour, but a
    see-through background is dropped from it, and the text goes on highlighted. So the
    highlight is divided at the cursor and the cursor put between the two parts, behind a
    character without width: an engine keeps a cursor between two elements only where there is
    a character for it to stand behind.
*/
const leaveHighlight = (marked, selection) => {
    const cursor = selection.getRangeAt(0);
    const rest = document.createRange();
    rest.setStart(cursor.startContainer, cursor.startOffset);
    rest.setEndAfter(marked);
    const after = rest.extractContents();
    const parent = marked.parentNode;
    const gap = document.createTextNode(GAP);
    parent.insertBefore(gap, marked.nextSibling);
    if (!holdsNothing(after)) {
        parent.insertBefore(after, gap.nextSibling);
    }
    if (holdsNothing(marked)) {
        parent.removeChild(marked);
    }
    const place = document.createRange();
    place.setStart(gap, 1);
    place.collapse(true);
    selection.removeAllRanges();
    selection.addRange(place);
};

// A highlight in the form the editing commands write it, so that the same command takes it off.
const editableForm = (html) => html
    .replace(/<mark>/g, `<span style="background-color: ${HIGHLIGHT};">`)
    .replace(/<\/mark>/g, '</span>');

// Puts plain text where the cursor is. The editing command does it and can be undone; where an
// engine refuses the command the text is put in by hand, so that what was pasted is never lost.
const insertPlain = (given) => {
    const text = hideGaps(given);
    let done = false;
    try {
        done = document.execCommand('insertText', false, text);
    } catch (_error) {
        done = false;
    }
    if (done) {
        return;
    }
    const selection = typeof window.getSelection === 'function' ? window.getSelection() : null;
    if (!selection || selection.rangeCount === 0) {
        return;
    }
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
};

const keepFocus = (event) => {
    // A tool is pressed while the text keeps its selection and the keyboard stays up.
    event.preventDefault();
};

/**
 * The note's editor: the text and a row of tools. `rich` and `text` are what it starts from;
 * the parent reads the result with ref.current.read(), which gives { text, rich }.
 */
export const RichNoteEditor = forwardRef(function RichNoteEditor({
    rich = null,
    text = '',
    dir = 'ltr',
    lang,
    placeholder = '',
    toolsFirst = false,
    bodyClassName = '',
    toolsClassName = '',
    toolClassName = '',
    toolOnClassName = '',
    toolOffClassName = '',
    iconClassName = '',
    gapClassName = '',
    labels = {},
    // Told what the editor holds as it is taken down, however that comes about.
    onLeave = null,
}, ref) {
    const editable = useRef(canEditRich()).current;
    const bodyRef = useRef(null);
    const [active, setActive] = useState({});
    const [empty, setEmpty] = useState(!String(text || '').trim() && !rich);
    // A highlight switched on or off at the cursor, with nothing selected, shows nowhere in the
    // text until something is typed. It is remembered here, with where the cursor stood.
    const pendingHighlight = useRef(null);

    const refresh = useCallback(() => {
        const body = bodyRef.current;
        if (!body) {
            return;
        }
        setEmpty(!body.textContent.replace(GAPS, '').replace(/\u00a0/g, ' ').trim() && !body.querySelector('li'));
        if (!editable) {
            return;
        }
        const selection = typeof window.getSelection === 'function' ? window.getSelection() : null;
        if (!selection || selection.rangeCount === 0 || !body.contains(selection.anchorNode)) {
            return;
        }
        const pending = pendingHighlight.current;
        if (pending && !(selection.isCollapsed && selection.anchorNode === pending.node && selection.anchorOffset === pending.offset)) {
            // The cursor moved or something was typed: the text itself says what is highlighted.
            pendingHighlight.current = null;
        }
        setActive({
            bold: queryState('bold'),
            italic: queryState('italic'),
            underline: queryState('underline'),
            bullets: queryState('insertUnorderedList'),
            numbers: queryState('insertOrderedList'),
            highlight: pendingHighlight.current ? pendingHighlight.current.on : isHighlighted(body),
            undo: queryEnabled('undo'),
            redo: queryEnabled('redo'),
        });
    }, [editable]);

    // What it starts from is written once; from then on the text belongs to the reader.
    const filled = useRef(false);
    useLayoutEffect(() => {
        const body = bodyRef.current;
        if (!body || filled.current) {
            return;
        }
        filled.current = true;
        if (editable) {
            body.innerHTML = hideGaps(editableForm(cleanRich(rich) || textToRich(text)));
        } else {
            body.value = String(text || '');
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (!editable) {
            return undefined;
        }
        document.addEventListener('selectionchange', refresh);
        return () => document.removeEventListener('selectionchange', refresh);
    }, [editable, refresh]);

    const read = useCallback(() => {
        const body = bodyRef.current;
        if (!body) {
            return { text: String(text || ''), rich: rich || null };
        }
        if (!editable) {
            return { text: String(body.value || ''), rich: null };
        }
        return noteFromHtml(body.innerHTML, true);
    }, [editable, rich, text]);

    // This runs while the editor is being taken down and its text can still be read.
    const leaving = useRef(null);
    leaving.current = () => {
        if (typeof onLeave === 'function') {
            onLeave(read());
        }
    };
    useLayoutEffect(() => () => leaving.current(), []);

    useImperativeHandle(ref, () => ({
        read,
        focus: () => {
            const body = bodyRef.current;
            if (!body) {
                return;
            }
            try {
                body.focus({ preventScroll: true });
            } catch (_error) {
                body.focus();
            }
            if (!editable) {
                const end = body.value.length;
                body.setSelectionRange(end, end);
                return;
            }
            // The cursor goes to the end of the note.
            const selection = window.getSelection();
            if (selection && typeof document.createRange === 'function') {
                const range = document.createRange();
                range.selectNodeContents(body);
                range.collapse(false);
                selection.removeAllRanges();
                selection.addRange(range);
            }
        },
    }), [editable, read]);

    const run = useCallback((tool) => {
        const body = bodyRef.current;
        if (!body || !editable) {
            return;
        }
        if (document.activeElement !== body) {
            body.focus();
        }
        try {
            if (tool.id === 'highlight') {
                const selection = window.getSelection();
                const atCursor = Boolean(selection) && selection.rangeCount > 0 && selection.isCollapsed;
                const marked = atCursor && !pendingHighlight.current ? highlightAt(body) : null;
                if (marked) {
                    leaveHighlight(marked, selection);
                } else {
                    const on = pendingHighlight.current ? pendingHighlight.current.on : isHighlighted(body);
                    const colour = on ? 'transparent' : HIGHLIGHT;
                    if (!document.execCommand('hiliteColor', false, colour)) {
                        document.execCommand('backColor', false, colour);
                    }
                    pendingHighlight.current = atCursor
                        ? { on: !on, node: selection.anchorNode, offset: selection.anchorOffset }
                        : null;
                }
            } else {
                document.execCommand(tool.command, false, null);
            }
        } catch (_error) {
            // An engine that refuses a command leaves the text as it is.
        }
        refresh();
    }, [editable, refresh]);

    const paste = useCallback((event) => {
        // Only the words come in; what they looked like elsewhere stays there.
        const pasted = event.clipboardData ? event.clipboardData.getData('text/plain') : '';
        event.preventDefault();
        if (pasted) {
            insertPlain(pasted);
        }
        refresh();
    }, [refresh]);

    // What is copied out of the editor is the note as it will be read: without the editor's own
    // marker and with the reader's own characters undisguised. Otherwise a marker copied and
    // pasted back in would be taken for one of the reader's and stay in the note.
    const copy = useCallback((event) => {
        const selection = typeof window.getSelection === 'function' ? window.getSelection() : null;
        if (!event.clipboardData || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
            return false;
        }
        const holder = document.createElement('div');
        holder.appendChild(selection.getRangeAt(0).cloneContents());
        const clean = (text) => showGaps(text.replace(GAPS, ''));
        event.clipboardData.setData('text/plain', clean(selection.toString()));
        event.clipboardData.setData('text/html', clean(holder.innerHTML));
        event.preventDefault();
        return true;
    }, []);

    const cut = useCallback((event) => {
        if (!copy(event)) {
            return;
        }
        try {
            document.execCommand('delete');
        } catch (_error) {
            const selection = window.getSelection();
            if (selection && selection.rangeCount > 0) {
                selection.getRangeAt(0).deleteContents();
            }
        }
        refresh();
    }, [copy, refresh]);

    const tools = editable ? (
        <div className={toolsClassName} role="toolbar" dir="ltr">
            {TOOLS.map((tool, index) => {
                if (!tool) {
                    return <span key={`gap-${index}`} aria-hidden="true" className={gapClassName} />;
                }
                const pressed = tool.action ? undefined : Boolean(active[tool.id]);
                const dimmed = tool.action && active[tool.id] === false;
                return (
                    <button
                        key={tool.id}
                        type="button"
                        aria-label={labels[tool.id] || tool.label}
                        aria-pressed={pressed}
                        onPointerDown={keepFocus}
                        onMouseDown={keepFocus}
                        onClick={() => run(tool)}
                        className={`${toolClassName} ${pressed ? toolOnClassName : toolOffClassName} ${dimmed ? 'opacity-40' : ''}`}>
                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true" className={iconClassName}>
                            <path strokeLinecap="round" strokeLinejoin="round" d={TOOL_ICONS[tool.id]} />
                        </svg>
                    </button>
                );
            })}
        </div>
    ) : null;

    const body = editable ? (
        <div
            ref={bodyRef}
            role="textbox"
            aria-multiline="true"
            aria-label={placeholder || undefined}
            contentEditable
            suppressContentEditableWarning
            dir={dir}
            lang={lang}
            data-placeholder={placeholder}
            data-empty={empty ? 'true' : 'false'}
            onInput={refresh}
            onPaste={paste}
            onCopy={copy}
            onCut={cut}
            onDrop={(event) => event.preventDefault()}
            className={`rn rn-edit ${bodyClassName}`}
        />
    ) : (
        <textarea
            ref={bodyRef}
            dir={dir}
            lang={lang}
            placeholder={placeholder}
            onInput={refresh}
            className={bodyClassName}
        />
    );

    return toolsFirst ? <>{tools}{body}</> : <>{body}{tools}</>;
});
