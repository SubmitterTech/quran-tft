import fs from 'fs';
import path from 'path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ScreenMotion, { GROW_FROM, PART_MS, SCREEN_MS, SETTLE_MS, useCursorOnVisit, useEasedHeight, useScreenVisit } from '../utils/ScreenMotion';

// How the screens over the book come and go. jsdom has none of the browser's animations, so
// the ones a screen asks for are recorded here and the clock is turned by hand.

const SMALL = `scale(${GROW_FROM})`;
const LATE = 'cubic-bezier(0.4, 0, 1, 1)';
// A little longer than a screen takes, which is when it is settled.
const DONE = SCREEN_MS + 100;
// What is on its way is let go by a timer, SETTLE_MS after its last frame. Where the length of a
// way matters, that moment is held from both sides: not yet one millisecond before it, done one
// millisecond after. A looser hold lets a wrong length through that differs by less than the margin.

let host;
let root;
let made;

const box = (left, top, width, height) => () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });

// A screen as the three real ones are built: the layer with the blur, and what moves on it.
const Screenful = ({ label = 'screen', editor = false }) => (
    <>
        <div data-screen-veil id="veil">
            <div data-screen-body id="body">
                {label}
                <input id="field" />
            </div>
        </div>
        {editor && <div data-screen-body="cover" id="editor">editor</div>}
    </>
);

const show = async (props, inside = <Screenful />) => {
    // This is React's own render, not Testing Library's, and it needs act.
    // eslint-disable-next-line testing-library/no-unnecessary-act
    await act(async () => {
        root.render(<ScreenMotion {...props}>{inside}</ScreenMotion>);
    });
};
const later = async (ms) => {
    // eslint-disable-next-line testing-library/no-unnecessary-act
    await act(async () => {
        jest.advanceTimersByTime(ms);
    });
};
const key = (name, left, top, width = 40, height = 40) => {
    const element = document.createElement('button');
    element.id = name;
    element.getBoundingClientRect = box(left, top, width, height);
    document.body.appendChild(element);
    return element;
};
const tap = (element) => element.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 1, clientY: 1 }));
const on = (id) => made.filter((animation) => animation.target.id === id);
const lastOn = (id) => on(id)[on(id).length - 1];
const present = () => host.querySelector('#body') !== null;
const wrapper = () => host.firstElementChild;

const withAnimations = () => {
    Element.prototype.animate = function animate(frames, options) {
        const animation = {
            target: this,
            effect: { target: this },
            frames,
            options,
            playState: 'running',
            // As in a browser: after reverse() this still says the old rate until the next
            // frame, which never comes here. Code that reads it to tell the direction is wrong.
            playbackRate: 1,
            currentTime: 0,
            turned: 0,
            reverse() {
                this.turned += 1;
                // And turned round before it has run at all, a browser's goes to its end.
                if (this.turned % 2 === 1 && this.currentTime <= 0) {
                    this.currentTime = options.duration;
                }
            },
            cancel() { this.playState = 'idle'; },
        };
        made.push(animation);
        return animation;
    };
};

beforeEach(() => {
    jest.useFakeTimers();
    made = [];
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const menu = document.createElement('div');
    menu.className = 'menu-icon';
    menu.getBoundingClientRect = box(170, 650, 40, 40);
    document.body.appendChild(menu);
});

afterEach(async () => {
    // eslint-disable-next-line testing-library/no-unnecessary-act
    await act(async () => {
        root.unmount();
    });
    document.body.innerHTML = '';
    delete Element.prototype.animate;
    delete window.matchMedia;
    jest.useRealTimers();
});

describe('the lengths of time', () => {
    it('are whole numbers of nineteens, every one of them', () => {
        // A screen has the longer way to go, a part inside a screen the shorter.
        expect(SCREEN_MS).toBe(209);
        expect(PART_MS).toBe(171);
        expect(SCREEN_MS % 19).toBe(0);
        expect(PART_MS % 19).toBe(0);
        // Written as a count of nineteens in the file itself, so that a new one cannot be anything else.
        const source = fs.readFileSync(path.join(__dirname, '../utils/ScreenMotion.js'), 'utf8');
        const times = source.match(/^(?:export )?const \w+_MS = .*;$/gm);
        expect(times).toHaveLength(4);
        times.forEach((line) => expect(line).toMatch(/_MS = \d+ \* NINETEEN;$/));
        expect(source).toMatch(/^const NINETEEN = 19;$/m);
    });
});

describe('where the browser has no animations', () => {
    it('shows a screen exactly while it is open', async () => {
        await show({ open: false });
        expect(present()).toBe(false);
        await show({ open: true });
        expect(present()).toBe(true);
        await show({ open: false });
        expect(present()).toBe(false);
    });
});

describe('coming and going', () => {
    beforeEach(withAnimations);

    it('leaves a screen alone that is there when the book opens', async () => {
        await show({ open: true });
        expect(present()).toBe(true);
        expect(made).toHaveLength(0);
    });

    it('grows out of the key that was tapped, while the blurred layer fades in', async () => {
        await show({ open: false });
        tap(key('tile', 100, 600));
        await show({ open: true });
        expect(lastOn('veil').frames).toEqual([{ opacity: 0 }, { opacity: 1 }]);
        expect(lastOn('body').frames).toEqual([{ opacity: 0, transform: SMALL }, { opacity: 1, transform: 'none' }]);
        expect(lastOn('body').options.duration).toBe(SCREEN_MS);
        // The middle of the key, measured from the corner of what grows.
        expect(host.querySelector('#body').style.transformOrigin).toBe('120px 620px');
    });

    it('takes the key under the finger and not a picture inside it', async () => {
        await show({ open: false });
        const tile = key('tile', 100, 600);
        tile.setAttribute('data-origin', '');
        const inner = document.createElement('button');
        inner.getBoundingClientRect = box(104, 604, 8, 8);
        tile.appendChild(inner);
        tap(inner);
        await show({ open: true });
        expect(host.querySelector('#body').style.transformOrigin).toBe('120px 620px');
    });

    it('grows out of the key where it stands now, when what it opened has moved the key', async () => {
        await show({ open: false });
        const moving = key('theme-key', 300, 440);
        tap(moving);
        moving.getBoundingClientRect = box(300, 500, 40, 40);
        await show({ open: true });
        expect(host.querySelector('#body').style.transformOrigin).toBe('320px 520px');
    });

    it('grows out of the menu key when no tap opened it', async () => {
        await show({ open: false });
        await show({ open: true });
        expect(host.querySelector('#body').style.transformOrigin).toBe('190px 670px');
    });

    it('does not take a tap from long before for the one that opened it', async () => {
        await show({ open: false });
        tap(key('tile', 100, 600));
        await later(5000);
        await show({ open: true });
        expect(host.querySelector('#body').style.transformOrigin).toBe('190px 670px');
    });

    it('is the screen itself again once it has arrived', async () => {
        await show({ open: false });
        await show({ open: true });
        await later(DONE);
        expect(made.every((animation) => animation.playState === 'idle')).toBe(true);
        expect(host.querySelector('#body').style.transformOrigin).toBe('');
        expect(wrapper().hasAttribute('inert')).toBe(false);
    });

    it('stays for the time it takes to leave, out of reach, and is then taken away', async () => {
        await show({ open: false });
        await show({ open: true });
        await later(DONE);
        made.length = 0;
        await show({ open: false });
        expect(present()).toBe(true);
        expect(wrapper().hasAttribute('inert')).toBe(true);
        expect(wrapper().getAttribute('aria-hidden')).toBe('true');
        expect(wrapper().style.pointerEvents).toBe('none');
        expect(lastOn('veil').frames).toEqual([{ opacity: 1 }, { opacity: 0 }]);
        expect(lastOn('body').frames).toEqual([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: SMALL }]);
        await later(SCREEN_MS - 1);
        expect(present()).toBe(true);
        await later(100);
        expect(present()).toBe(false);
    });

    it('takes the cursor out of a screen that leaves', async () => {
        await show({ open: true });
        host.querySelector('#field').focus();
        expect(document.activeElement.id).toBe('field');
        await show({ open: false });
        expect(document.activeElement.id).not.toBe('field');
    });

    it('is drawn as it was while it leaves', async () => {
        await show({ open: true }, <Screenful label="the page it was on" />);
        await show({ open: false }, <Screenful label="the page the book went to" />);
        expect(host.querySelector('#body').textContent).toBe('the page it was on');
    });

    it('goes back into the key it came from while that key is on the page', async () => {
        await show({ open: false });
        const pencil = key('pencil', 300, 340);
        tap(pencil);
        await show({ open: true });
        await later(DONE);
        // The page under the screen has moved a little meanwhile.
        pencil.getBoundingClientRect = box(300, 240, 40, 40);
        await show({ open: false });
        expect(host.querySelector('#body').style.transformOrigin).toBe('320px 260px');
    });

    it('goes into the menu key when the key it came from has been scrolled out of the window', async () => {
        await show({ open: false });
        const note = key('note', 20, 340);
        tap(note);
        await show({ open: true });
        await later(DONE);
        // Still on the page, but the page has gone on to another verse far below.
        note.getBoundingClientRect = box(20, -2400, 40, 40);
        await show({ open: false });
        expect(host.querySelector('#body').style.transformOrigin).toBe('190px 670px');
    });

    it('measures the point as its own box does while the screen around it is being scaled', async () => {
        await show({ open: false });
        tap(key('theme-key', 300, 440));
        // Drawn at half its size at that moment: 150 by 200 on the screen, 300 by 400 in itself.
        const sized = (element) => {
            element.getBoundingClientRect = box(100, 200, 150, 200);
            Object.defineProperty(element, 'offsetWidth', { configurable: true, value: 300 });
            Object.defineProperty(element, 'offsetHeight', { configurable: true, value: 400 });
        };
        const Sized = () => <div data-screen-body id="body" ref={(element) => { if (element) { sized(element); } }} />;
        await show({ open: true }, <Sized />);
        // The key's middle is 220 right and 260 below the corner as drawn: twice that in the box itself.
        expect(host.querySelector('#body').style.transformOrigin).toBe('440px 520px');
    });

    it('goes into the menu key once the key it came from is gone', async () => {
        await show({ open: false });
        const tile = key('tile', 100, 200);
        tap(tile);
        await show({ open: true });
        await later(DONE);
        tile.remove();
        await show({ open: false });
        expect(host.querySelector('#body').style.transformOrigin).toBe('190px 670px');
    });

    it('goes back to the place of its key in the menu when the menu is drawn again under it', async () => {
        await show({ open: false, over: true });
        const tile = key('tile', 100, 200);
        tap(tile);
        await show({ open: true, over: false });
        await later(DONE);
        tile.remove();
        await show({ open: false, over: true });
        expect(host.querySelector('#body').style.transformOrigin).toBe('120px 220px');
    });
});

describe('a change of mind on the way', () => {
    beforeEach(withAnimations);

    it('turns a screen that is arriving round where it stands, and gives it as long to leave as it had come', async () => {
        await show({ open: false });
        await show({ open: true });
        const flying = [...made];
        flying.forEach((animation) => { animation.currentTime = 170; });
        await show({ open: false });
        expect(made).toHaveLength(flying.length);
        expect(flying.every((animation) => animation.turned === 1)).toBe(true);
        // It has 170 ms of its way to go back, not the 39 that were left of its way in.
        await later(170 + SETTLE_MS - 1);
        expect(present()).toBe(true);
        await later(2);
        expect(present()).toBe(false);
    });

    it('turns a screen that is leaving round, and it stays, whole again when it is back', async () => {
        await show({ open: true });
        await show({ open: false });
        const flying = [...made];
        flying.forEach((animation) => { animation.currentTime = 200; });
        await show({ open: true });
        expect(made).toHaveLength(flying.length);
        expect(flying.every((animation) => animation.turned === 1)).toBe(true);
        expect(wrapper().hasAttribute('inert')).toBe(false);
        // It has 200 ms to come back, not the 9 that were left of its way out.
        await later(200 + SETTLE_MS - 1);
        expect(flying.every((animation) => animation.playState === 'running')).toBe(true);
        await later(2);
        expect(present()).toBe(true);
        expect(flying.every((animation) => animation.playState === 'idle')).toBe(true);
        expect(host.querySelector('#body').style.transformOrigin).toBe('');
    });

    it('counts the way right when the mind is changed twice', async () => {
        await show({ open: false });
        await show({ open: true });
        const flying = [...made];
        flying.forEach((animation) => { animation.currentTime = 150; });
        await show({ open: false });
        // Going back: at 100 of its frames now, 50 ms into the way back.
        flying.forEach((animation) => { animation.currentTime = 100; });
        await show({ open: true });
        expect(flying.every((animation) => animation.turned === 2)).toBe(true);
        // Forward again from 100: the rest of its length to the end.
        await later(SCREEN_MS - 100 + SETTLE_MS - 1);
        expect(flying.every((animation) => animation.playState === 'running')).toBe(true);
        await later(2);
        expect(present()).toBe(true);
        expect(flying.every((animation) => animation.playState === 'idle')).toBe(true);
    });

    it('is simply gone when it is closed before it has moved at all', async () => {
        await show({ open: false });
        await show({ open: true });
        const flying = [...made];
        await show({ open: false });
        // Not turned round: a browser would then show it whole and play all of its leaving.
        expect(flying.every((animation) => animation.turned === 0)).toBe(true);
        expect(present()).toBe(false);
    });

    it('simply stays when it is opened again before it has begun to leave', async () => {
        await show({ open: true });
        await show({ open: false });
        const flying = [...made];
        await show({ open: true });
        expect(flying.every((animation) => animation.turned === 0)).toBe(true);
        expect(flying.every((animation) => animation.playState === 'idle')).toBe(true);
        expect(present()).toBe(true);
        expect(wrapper().hasAttribute('inert')).toBe(false);
    });

    it('lets a screen that is opened for something else while it leaves arrive as a new one', async () => {
        await show({ open: true }, <Screenful key="one" label="the first note" />);
        await show({ open: false }, <Screenful key="one" label="the first note" />);
        const leaving = [...made];
        leaving.forEach((animation) => { animation.currentTime = 120; });
        tap(key('pencil', 300, 340));
        await show({ open: true }, <Screenful key="two" label="the second note" />);
        expect(host.querySelector('#body').textContent).toBe('the second note');
        // Nothing of the screen that was leaving is turned round: it is no longer there.
        expect(leaving.every((animation) => animation.turned === 0)).toBe(true);
        expect(lastOn('body').frames).toEqual([{ opacity: 0, transform: SMALL }, { opacity: 1, transform: 'none' }]);
        expect(lastOn('body').target.isConnected).toBe(true);
        expect(host.querySelector('#body').style.transformOrigin).toBe('320px 360px');
        await later(DONE);
        expect(present()).toBe(true);
        expect(wrapper().hasAttribute('inert')).toBe(false);
    });

    it('ends as it was last told, clean, after being opened and closed many times at every pace', async () => {
        await show({ open: false });
        const paces = [60, 200, 0, 208, 150, 20, 190, 0, 90];
        for (let turn = 0; turn < paces.length; turn += 1) {
            await show({ open: turn % 2 === 0 });
            made.forEach((animation) => { if (animation.playState === 'running') { animation.currentTime = paces[turn]; } });
            await later(30);
        }
        await later(DONE * 2);
        expect(present()).toBe(true);
        expect(wrapper().hasAttribute('inert')).toBe(false);
        expect(wrapper().style.pointerEvents).toBe('');
        expect(made.every((animation) => animation.playState === 'idle')).toBe(true);
        expect(host.querySelector('#body').style.transformOrigin).toBe('');
        await show({ open: false });
        await later(DONE);
        expect(present()).toBe(false);
    });
});

describe('the menu under a screen', () => {
    beforeEach(withAnimations);

    it('lets go late and does not move when a screen opens over it', async () => {
        await show({ open: true, under: false });
        await show({ open: false, under: true });
        expect(on('veil')).toHaveLength(1);
        expect(lastOn('veil').frames).toEqual([{ opacity: 1 }, { opacity: 0 }]);
        expect(lastOn('veil').options.easing).toBe(LATE);
        expect(on('body')).toHaveLength(0);
        await later(DONE);
        expect(present()).toBe(false);
    });

    it('is simply there when that screen leaves', async () => {
        await show({ open: false, under: true });
        await show({ open: true, under: false });
        expect(present()).toBe(true);
        expect(made).toHaveLength(0);
    });

    it('fades in instead, where what leaves over it would let it be seen to jump in', async () => {
        await show({ open: false, under: true, fades: true });
        await show({ open: true, under: false, fades: true });
        expect(on('body')).toHaveLength(0);
        expect(lastOn('veil').frames).toEqual([{ opacity: 0 }, { opacity: 1 }]);
        await later(DONE);
        expect(present()).toBe(true);
        expect(made.every((animation) => animation.playState === 'idle')).toBe(true);
    });

    it('fades out at once there too, and not late: it would be seen through what comes over it', async () => {
        await show({ open: true, under: false, fades: true });
        await show({ open: false, under: true, fades: true });
        expect(lastOn('veil').frames).toEqual([{ opacity: 1 }, { opacity: 0 }]);
        expect(lastOn('veil').options.easing).toBe('cubic-bezier(0, 0, 0.2, 1)');
        expect(on('body')).toHaveLength(0);
    });

    it('goes into the menu key afterwards', async () => {
        await show({ open: false, under: true });
        tap(key('tile', 20, 20));
        await show({ open: true, under: false });
        await show({ open: false, under: false });
        expect(host.querySelector('#body').style.transformOrigin).toBe('190px 670px');
    });
});

describe('what covers the rest of a screen', () => {
    beforeEach(withAnimations);

    it('moves alone, with what is under it kept out of sight', async () => {
        await show({ open: false }, <Screenful editor />);
        await show({ open: true }, <Screenful editor />);
        expect(lastOn('editor').frames).toEqual([{ opacity: 0, transform: SMALL }, { opacity: 1, transform: 'none' }]);
        expect(lastOn('body').frames).toEqual([{ opacity: 0 }, { opacity: 0 }]);
        await later(DONE);
        made.length = 0;
        await show({ open: false }, <Screenful editor />);
        expect(lastOn('editor').frames).toEqual([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: SMALL }]);
        expect(lastOn('body').frames).toEqual([{ opacity: 0 }, { opacity: 0 }]);
    });
});

describe('a part of a screen that comes and goes by itself', () => {
    beforeEach(withAnimations);

    // The menu's card: its own body, and inside it a view with a wrapper of its own.
    const Card = ({ view }) => (
        <div data-screen-veil id="veil">
            <div data-screen-body id="body">
                <ScreenMotion open={view}>
                    <div data-screen-body id="view">theme</div>
                </ScreenMotion>
            </div>
        </div>
    );

    it('is left alone when the screen around it moves', async () => {
        await show({ open: false }, <Card view />);
        await show({ open: true }, <Card view />);
        expect(on('body')).toHaveLength(1);
        expect(on('veil')).toHaveLength(1);
        expect(on('view')).toHaveLength(0);
        await later(DONE);
        made.length = 0;
        await show({ open: false }, <Card view />);
        expect(on('body')).toHaveLength(1);
        expect(on('view')).toHaveLength(0);
    });

    it('grows out of its own key inside a screen that stands still', async () => {
        await show({ open: true }, <Card view={false} />);
        expect(host.querySelector('#view')).toBeNull();
        host.querySelector('#body').getBoundingClientRect = box(10, 100, 300, 400);
        tap(key('theme-key', 250, 440));
        await show({ open: true }, <Card view />);
        expect(on('body')).toHaveLength(0);
        expect(lastOn('view').frames).toEqual([{ opacity: 0, transform: SMALL }, { opacity: 1, transform: 'none' }]);
        await later(DONE);
        made.length = 0;
        await show({ open: true }, <Card view={false} />);
        expect(lastOn('view').frames).toEqual([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: SMALL }]);
        expect(host.querySelector('#view')).not.toBeNull();
        await later(DONE);
        expect(host.querySelector('#view')).toBeNull();
        expect(present()).toBe(true);
    });

    it('counts a change of mind by its own time too', async () => {
        await show({ open: true }, <Card view={false} />);
        await show({ open: true }, <Card view />);
        const flying = on('view');
        flying.forEach((animation) => { animation.currentTime = 100; });
        await show({ open: true }, <Card view={false} />);
        flying.forEach((animation) => { animation.currentTime = 60; });
        await show({ open: true }, <Card view />);
        expect(flying.every((animation) => animation.turned === 2)).toBe(true);
        // Forward again from 60: the rest of a part's length to go, not of a screen's.
        await later(PART_MS - 60 + SETTLE_MS - 1);
        expect(flying.every((animation) => animation.playState === 'running')).toBe(true);
        await later(2);
        expect(flying.every((animation) => animation.playState === 'idle')).toBe(true);
        expect(host.querySelector('#view')).not.toBeNull();
    });

    it('takes a part\'s time, which is shorter than its screen\'s', async () => {
        await show({ open: false }, <Card view />);
        await show({ open: true }, <Card view />);
        expect(lastOn('body').options.duration).toBe(SCREEN_MS);
        await later(DONE);
        await show({ open: true }, <Card view={false} />);
        expect(lastOn('view').options.duration).toBe(PART_MS);
        // Taken away when its own time is up, a moment after its last frame, and not when the screen's would be.
        await later(PART_MS + SETTLE_MS - 1);
        expect(host.querySelector('#view')).not.toBeNull();
        await later(2);
        expect(host.querySelector('#view')).toBeNull();
    });
});

describe('a part that a screen shares with its own coming and going', () => {
    beforeEach(withAnimations);

    // The bookmarks screen: its list, and the editor of a note that covers the list.
    const Notes = ({ editing }) => (
        <>
            <div data-screen-veil id="veil">
                <div data-screen-body id="body">list</div>
            </div>
            <ScreenMotion open={editing} shared>
                {editing && <div data-screen-body="cover" id="editor">editor</div>}
            </ScreenMotion>
        </>
    );

    it('moves with the screen when it is up as the screen arrives, and when the screen leaves', async () => {
        await show({ open: false }, <Notes editing />);
        tap(key('verse-pencil', 300, 340));
        await show({ open: true }, <Notes editing />);
        expect(on('editor')).toHaveLength(1);
        expect(lastOn('editor').frames).toEqual([{ opacity: 0, transform: SMALL }, { opacity: 1, transform: 'none' }]);
        // The list under it stays out of sight meanwhile.
        expect(lastOn('body').frames).toEqual([{ opacity: 0 }, { opacity: 0 }]);
        await later(DONE);
        made.length = 0;
        await show({ open: false }, <Notes editing />);
        expect(lastOn('editor').frames).toEqual([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: SMALL }]);
    });

    it('is left to finish its own way out when the screen leaves in that moment', async () => {
        await show({ open: true }, <Notes editing />);
        await show({ open: true }, <Notes editing={false} />);
        expect(on('editor')).toHaveLength(1);
        made.forEach((animation) => { animation.currentTime = 100; });
        // The back key again, before the editor has gone: now it is the screen that leaves.
        await show({ open: false }, <Notes editing={false} />);
        // Not taken over and shown whole to be taken away a second time, and the list is not hidden for it.
        expect(on('editor')).toHaveLength(1);
        expect(lastOn('body').frames).toEqual([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: SMALL }]);
        await later(DONE);
        expect(host.querySelector('#editor')).toBeNull();
        expect(present()).toBe(false);
    });

    it('comes and goes by itself inside a screen that stands still', async () => {
        await show({ open: true }, <Notes editing={false} />);
        tap(key('row-pencil', 320, 200));
        await show({ open: true }, <Notes editing />);
        expect(on('body')).toHaveLength(0);
        expect(on('veil')).toHaveLength(0);
        expect(lastOn('editor').frames).toEqual([{ opacity: 0, transform: SMALL }, { opacity: 1, transform: 'none' }]);
        expect(host.querySelector('#editor').style.transformOrigin).toBe('340px 220px');
        await later(DONE);
        made.length = 0;
        await show({ open: true }, <Notes editing={false} />);
        expect(lastOn('editor').frames).toEqual([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: SMALL }]);
        expect(host.querySelector('#editor')).not.toBeNull();
        await later(DONE);
        expect(host.querySelector('#editor')).toBeNull();
    });
});

describe('what no key opened', () => {
    beforeEach(withAnimations);

    it('comes out of the thing it is said to belong to, and goes back into it', async () => {
        const input = key('search-box', 20, 40, 300, 40);
        const origin = { current: input };
        await show({ open: false, origin });
        // A tap elsewhere a moment ago has nothing to do with it.
        tap(key('elsewhere', 300, 600));
        await show({ open: true, origin });
        expect(host.querySelector('#body').style.transformOrigin).toBe('170px 60px');
        await later(DONE);
        await show({ open: false, origin });
        expect(host.querySelector('#body').style.transformOrigin).toBe('170px 60px');
    });
});

describe('a box whose content changes height', () => {
    beforeEach(withAnimations);

    // jsdom lays nothing out: the box is as tall as the test says its view is, or, while an
    // animation is on its way, as tall as the test says it is drawn at that moment.
    let tall;
    let drawn;
    const measured = (element) => {
        if (element) {
            Object.defineProperty(element, 'offsetHeight', {
                configurable: true,
                get: () => {
                    const flying = lastOn('place');
                    return flying && flying.playState === 'running' && drawn !== null ? drawn : tall[element.getAttribute('data-view')];
                },
            });
        }
    };
    const Box = ({ view }) => {
        const ref = React.useRef(null);
        useEasedHeight(ref, view);
        return <div ref={(element) => { measured(element); ref.current = element; }} id="place" data-view={view} />;
    };
    const draw = async (view) => {
        // eslint-disable-next-line testing-library/no-unnecessary-act
        await act(async () => {
            root.render(<Box view={view} />);
        });
    };
    const place = () => host.querySelector('#place');

    beforeEach(() => {
        tall = { keys: 229, theme: 337 };
        drawn = null;
    });

    it('is simply as tall as what it holds when it is first drawn', async () => {
        await draw('keys');
        expect(made).toHaveLength(0);
        expect(place().hasAttribute('data-easing')).toBe(false);
    });

    it('takes the time of a transition to become as tall as the view that comes', async () => {
        await draw('keys');
        await draw('theme');
        expect(lastOn('place').frames).toEqual([{ height: '229px' }, { height: '337px' }]);
        // In step with the views of the card, which are parts of the menu.
        expect(lastOn('place').options.duration).toBe(PART_MS);
        expect(place().getAttribute('data-easing')).toBe('view');
        await later(DONE);
        expect(place().hasAttribute('data-easing')).toBe(false);
        expect(lastOn('place').playState).toBe('idle');
        made.length = 0;
        await draw('keys');
        expect(lastOn('place').frames).toEqual([{ height: '337px' }, { height: '229px' }]);
        expect(place().getAttribute('data-easing')).toBe('view');
    });

    it('does the same when the view it holds comes to hold more, and cuts off what does not fit yet', async () => {
        await draw('keys');
        tall.keys = 265;
        await draw('keys');
        expect(lastOn('place').frames).toEqual([{ height: '229px' }, { height: '265px' }]);
        expect(place().getAttribute('data-easing')).toBe('height');
        await later(DONE);
        expect(place().hasAttribute('data-easing')).toBe(false);
        made.length = 0;
        tall.keys = 229;
        await draw('keys');
        expect(lastOn('place').frames).toEqual([{ height: '265px' }, { height: '229px' }]);
    });

    it('is turned round, in step with the views, when it is sent back to where it came from', async () => {
        await draw('keys');
        await draw('theme');
        lastOn('place').currentTime = 100;
        drawn = 290;
        await draw('keys');
        const back = lastOn('place');
        expect(back.frames).toEqual([{ height: '229px' }, { height: '337px' }]);
        expect(back.currentTime).toBe(100);
        expect(back.playbackRate).toBe(-1);
        expect(place().getAttribute('data-easing')).toBe('view');
        // It has a hundred milliseconds to go back, not the whole length and not what was left of it.
        await later(100 + SETTLE_MS - 1);
        expect(place().getAttribute('data-easing')).toBe('view');
        await later(2);
        expect(place().hasAttribute('data-easing')).toBe(false);
        expect(back.playState).toBe('idle');
    });

    it('counts the way right when it is turned round twice', async () => {
        await draw('keys');
        await draw('theme');
        lastOn('place').currentTime = 100;
        drawn = 290;
        await draw('keys');
        // Going back now: 70 of its frames left to undo.
        lastOn('place').currentTime = 70;
        drawn = 270;
        await draw('theme');
        const again = lastOn('place');
        expect(again.frames).toEqual([{ height: '229px' }, { height: '337px' }]);
        expect(again.currentTime).toBe(70);
        expect(again.playbackRate).toBe(1);
        // Forward from 70: the rest of its length to go.
        await later(PART_MS - 70 + SETTLE_MS - 1);
        expect(place().getAttribute('data-easing')).toBe('view');
        await later(2);
        expect(place().hasAttribute('data-easing')).toBe(false);
        expect(again.playState).toBe('idle');
    });

    it('goes on from where it stands when it is sent to yet another height on the way', async () => {
        await draw('keys');
        tall.keys = 265;
        await draw('keys');
        lastOn('place').currentTime = 150;
        drawn = 250;
        tall.keys = 301;
        await draw('keys');
        expect(lastOn('place').frames).toEqual([{ height: '250px' }, { height: '301px' }]);
        expect(lastOn('place').currentTime).toBe(0);
        expect(place().getAttribute('data-easing')).toBe('height');
    });

    it('is not disturbed on its way by a drawing that changes nothing about its height', async () => {
        await draw('keys');
        await draw('theme');
        lastOn('place').currentTime = 120;
        drawn = 300;
        await draw('theme');
        expect(lastOn('place').frames).toEqual([{ height: '229px' }, { height: '337px' }]);
        expect(lastOn('place').currentTime).toBe(120);
        expect(lastOn('place').playbackRate).toBe(1);
        expect(place().getAttribute('data-easing')).toBe('view');
        // Let go when the first one would have been, not later.
        await later(DONE);
        expect(place().hasAttribute('data-easing')).toBe(false);
    });

    it('stays as it is between views of one height, and for a reader who asked for less motion', async () => {
        tall = { keys: 229, theme: 229 };
        await draw('keys');
        await draw('theme');
        expect(made).toHaveLength(0);
        tall = { keys: 229, theme: 337 };
        window.matchMedia = (query) => ({ matches: query.includes('prefers-reduced-motion'), media: query });
        await draw('theme');
        await draw('keys');
        expect(made).toHaveLength(0);
        expect(place().hasAttribute('data-easing')).toBe(false);
    });
});

describe('what a screen does as it is put up', () => {
    beforeEach(withAnimations);

    it('can be done again at every opening, also one that only turns it round', async () => {
        const seen = [];
        const Counting = () => {
            const visit = useScreenVisit();
            React.useEffect(() => { seen.push(visit); }, [visit]);
            return <div data-screen-body id="body" />;
        };
        await show({ open: false }, <Counting />);
        await show({ open: true }, <Counting />);
        expect(seen).toEqual([1]);
        made.forEach((animation) => { animation.currentTime = 200; });
        await show({ open: false }, <Counting />);
        expect(seen).toEqual([1]);
        // Opened again while it leaves: the same screen, never taken down, and told so.
        await show({ open: true }, <Counting />);
        expect(seen).toEqual([1, 2]);
        await later(DONE);
        await show({ open: false }, <Counting />);
        await later(DONE);
        await show({ open: true }, <Counting />);
        // Put up anew, it does it as any new screen does.
        expect(seen).toEqual([1, 2, 3]);
    });

    it('is told once for a screen that is there when the book opens', async () => {
        const seen = [];
        const Counting = () => {
            const visit = useScreenVisit();
            React.useEffect(() => { seen.push(visit); }, [visit]);
            return null;
        };
        await show({ open: true }, <Counting />);
        await show({ open: true }, <Counting />);
        expect(seen).toEqual([1]);
    });
});

describe('a field that takes the cursor as its screen opens', () => {
    beforeEach(withAnimations);

    let asked;
    const Search = ({ wanted }) => {
        const field = React.useRef(null);
        useCursorOnVisit(field, wanted);
        return (
            <div data-screen-body id="body">
                <input id="box" ref={(element) => {
                    field.current = element;
                    if (element && !element.watched) {
                        element.watched = true;
                        const focus = element.focus.bind(element);
                        element.focus = (options) => { asked.push(options); focus(options); };
                    }
                }} />
            </div>
        );
    };

    beforeEach(() => {
        asked = [];
    });

    it('takes it without letting the browser move the page, which iOS would do to a field that is still growing', async () => {
        await show({ open: false }, <Search />);
        await show({ open: true }, <Search />);
        expect(document.activeElement.id).toBe('box');
        expect(asked).toEqual([{ preventScroll: true }]);
    });

    it('takes it again when its screen is opened again while it was still leaving', async () => {
        await show({ open: true }, <Search />);
        expect(document.activeElement.id).toBe('box');
        made.forEach((animation) => { animation.currentTime = 0; });
        await show({ open: false }, <Search />);
        made.forEach((animation) => { animation.currentTime = 90; });
        // The screen that leaves gives the cursor up, and the keyboard with it.
        expect(document.activeElement.id).not.toBe('box');
        await show({ open: true }, <Search />);
        expect(host.querySelector('#box')).not.toBeNull();
        expect(document.activeElement.id).toBe('box');
        expect(asked).toHaveLength(2);
    });

    it('leaves it alone where it is not wanted: the reader came back to a result they had picked', async () => {
        await show({ open: false }, <Search wanted={() => false} />);
        await show({ open: true }, <Search wanted={() => false} />);
        expect(document.activeElement.id).not.toBe('box');
        expect(asked).toEqual([]);
    });

    it('still takes it in a browser that does not know how to be asked not to scroll', async () => {
        const Old = () => {
            const field = React.useRef(null);
            useCursorOnVisit(field);
            return (
                <input id="old" ref={(element) => {
                    field.current = element;
                    if (element && !element.watched) {
                        element.watched = true;
                        const focus = element.focus.bind(element);
                        element.focus = (options) => { if (options) { throw new TypeError('no options'); } focus(); };
                    }
                }} />
            );
        };
        await show({ open: true }, <Old />);
        expect(document.activeElement.id).toBe('old');
    });
});

describe('where the screens are put up', () => {
    const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

    it('wraps the three screens of the book, each told what is under or over it', () => {
        const book = read('components/Book.js');
        // The menu is under the two screens that open from it; they are over the menu.
        expect(book).toMatch(/<ScreenMotion open=\{isJumpOpen\} under=\{isScreenOpen\}>\s*<Jump\b/);
        expect(book).toMatch(/<ScreenMotion open=\{isMagnifyOpen\} over=\{isJumpOpen\}>\s*<Magnify\b/);
        expect(book).toMatch(/<ScreenMotion open=\{isMarksOpen\} over=\{isJumpOpen\}>[\s\S]{0,400}?<Marks\b/);
        expect(book).toContain('const isScreenOpen = isMagnifyOpen || isMarksOpen;');
        // What the bookmarks screen is opened for is read once: opened for something else, it is another screen.
        // eslint-disable-next-line no-template-curly-in-string
        expect(book).toContain("key={`${marksFrom}|${marksEditKey || ''}|${marksShowKey || ''}`}");
        // None of them is put up bare any more.
        expect(book).not.toMatch(/\{is(Jump|Magnify|Marks)Open &&\s*</);
    });

    it('marks in each screen the layer that fades and what moves on it', () => {
        // The layer that fades is the one that carries the blur, in all three.
        const jump = read('components/Jump.js');
        expect(jump).toMatch(/<div data-screen-veil className=\{`[^`]*backdrop-blur-xl[^`]*jump-layout[^`]*`\}>/);
        expect(jump).toMatch(/<div data-screen-body className=\{`shadow-/);
        const find = read('components/Magnify.js');
        expect(find).toMatch(/<div data-screen-veil className=\{`[^`]*backdrop-blur-2xl[^`]*`\} id="jump-screen">/);
        expect(find).toMatch(/ref=\{islandRootRef\}\s*data-screen-body/);
        const marks = read('components/Marks.js');
        expect(marks).toMatch(/<div data-screen-veil className=\{`[^`]*backdrop-blur-2xl[^`]*`\} id="marks-screen"/);
        expect(marks).toMatch(/<div id="marks-editor" data-screen-body="cover"/);
    });

    it('makes the two screens as tall as the window is, not as tall as it can ever be', () => {
        // In a phone's browser the two differ by the browser's own bar while it shows, and the end of
        // a list would lie under the bar at the bottom of the book. The menu has always been h-full.
        const outer = (file, id) => read(file).match(new RegExp('<div data-screen-veil className=\\{`([^`]*)`\\} id="' + id + '"'))[1].trim().split(/\s+/);
        [outer('components/Magnify.js', 'jump-screen'), outer('components/Marks.js', 'marks-screen')].forEach((classes) => {
            expect(classes).toContain('h-full');
            expect(classes).not.toContain('h-screen');
            expect(classes).toContain('fixed');
            expect(classes).toContain('top-0');
        });
        expect(read('components/Jump.js')).toMatch(/<div className=\{`w-screen h-full fixed left-0 top-0 inset-0 z-50[^`]*`\} id="jump-screen">/);
    });

    it('gives the menu\'s card its two views, each with a way of its own, and eases the card\'s height', () => {
        const jump = read('components/Jump.js');
        expect(jump).toContain('<div ref={viewsRef} className={`jump-views w-full`}>');
        expect(jump).toContain('<ScreenMotion open={!showThemes} under={showThemes} fades cuts>');
        expect(jump).toContain('<div data-jump-view="main" data-screen-veil className={`w-full`}>');
        expect(jump).toContain('<ScreenMotion open={showThemes} cuts>');
        expect(jump).toContain('<div data-jump-view="theme" data-screen-body className={`m-2`}>');
        expect(jump).toContain("useEasedHeight(viewsRef, showThemes ? 'theme' : 'main');");
        // The key the search screen grows out of is the whole key, not the picture in it.
        expect(jump).toMatch(/onClick=\{onMagnify\}\s*data-origin/);
        // Every press of the random key is a roll of its own.
        // eslint-disable-next-line no-template-curly-in-string
        expect(jump).toContain('key={`roll-${rollNumber}`}');
        expect(jump).toContain('setRollNumber((roll) => roll + 1);');
    });

    it('lays the two views out with the rules the wrappers count on', () => {
        const css = read('index.css');
        const rule = (selector) => {
            const at = css.indexOf(`${selector} {`);
            expect(at).toBeGreaterThan(-1);
            return css.slice(at, css.indexOf('}', at)).replace(/\s+/g, ' ');
        };
        // No order of its own for the place or for the keys: the layer a long press on the sura key puts
        // over the card stays under what the keys raise, as before.
        expect(rule('.jump-views')).toBe('.jump-views { position: relative; ');
        expect(css).not.toMatch(/\.jump-views \[data-jump-view\] \{/);
        expect(css).not.toMatch(/\.jump-views[^{]*\{[^}]*isolation/);
        // The theme view over the keys and over what they raise (their pickers go up to 50).
        expect(rule('.jump-views [data-jump-view="theme"]')).toContain('z-index: 60;');
        // What leaves is out of the flow, and the theme view stands on the bottom while the card's height is on its way.
        expect(css).toMatch(/\.jump-views > \[inert\] > \[data-jump-view\],\s*\.jump-views\[data-easing\] \[data-jump-view="theme"\] \{\s*position: absolute;\s*bottom: 0;\s*left: 0;\s*right: 0;\s*\}/);
        expect(rule('.jump-views[data-easing="height"]')).toContain('overflow: hidden;');
    });

    it('wraps the menus inside the two screens, the editor shared with its screen and another for each layout', () => {
        const marks = read('components/Marks.js');
        expect(marks).toContain('<ScreenMotion open={orderOpen}>{orderOpen && (');
        expect(marks).toContain('<ScreenMotion open={settingsVisible}>{settingsVisible && (');
        expect(marks).toContain("<ScreenMotion key={wide ? 'beside' : 'over'} open={Boolean(editingItem && !wide)} shared>{editingItem && !wide && (");
        const find = read('components/Magnify.js');
        expect(find).toContain('<ScreenMotion open={optionsVisible}>{optionsVisible && (');
        // The suggestions come out of the box that is typed in: no key opens them.
        expect(find).toContain('<ScreenMotion open={showDidYouMeanInline} origin={inputRef}>{showDidYouMeanInline && (');
        expect(find).toContain('useCursorOnVisit(inputRef, () => lastSelection.current === "");');
    });
});

describe('a reader who asked for less motion', () => {
    beforeEach(() => {
        withAnimations();
        window.matchMedia = (query) => ({ matches: query.includes('prefers-reduced-motion'), media: query });
    });

    it('gets a part cut, not faded, that would be seen to jump while it fades', async () => {
        await show({ open: true, cuts: true });
        await show({ open: false, cuts: true });
        expect(made).toHaveLength(0);
        expect(present()).toBe(false);
        await show({ open: true, cuts: true });
        expect(made).toHaveLength(0);
        expect(present()).toBe(true);
    });

    it('gets the fade without the growing', async () => {
        await show({ open: false });
        await show({ open: true });
        expect(lastOn('body').frames).toEqual([{ opacity: 0 }, { opacity: 1 }]);
        expect(host.querySelector('#body').style.transformOrigin).toBe('');
        await later(DONE);
        made.length = 0;
        await show({ open: false });
        expect(lastOn('body').frames).toEqual([{ opacity: 1 }, { opacity: 0 }]);
    });
});
