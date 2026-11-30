import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * How the screens that cover the book come and go: the menu, the search screen and the
 * bookmarks screen.
 *
 * A screen grows out of the key that opened it and goes back into it. Leaving for the book it
 * goes into the menu key, where it can be found again, unless the key it came from is still
 * on the page (the note under a verse). The blur behind a screen is never animated itself:
 * the blurred layer fades, which costs a phone nothing.
 *
 * Between the menu and a screen opened from it the book must not show through, so only the
 * layer on top does the moving. Going in, the menu lets go late, under the screen that is
 * already answering the tap (`under`). Coming back, the menu is simply there under the screen
 * that leaves (`over` tells that screen so), or fades in where it would be seen (`fades`).
 *
 * A screen marks the layer that carries its blur with `data-screen-veil` and what moves in
 * front of it with `data-screen-body`. A body that covers the others while it is up (the
 * editor of a note, over the list) says `data-screen-body="cover"`: it moves alone, and what
 * is under it stays out of sight meanwhile, or it would show through the body that fades.
 * Only opacity and transform are animated, and by the browser's own animations, so that they
 * go on while the page is busy drawing the screen.
 *
 * A change of mind on the way turns a screen round where it stands. It is then the same
 * screen that comes back, not a new one: what a screen does as it is put up (the search box
 * taking the cursor) it does again on `useScreenVisit`, which counts its openings.
 */

// Every length of time in here is a whole number of nineteens.
const NINETEEN = 19;
// How long a screen takes to come and to go: the menu, the search screen, the bookmarks screen.
export const SCREEN_MS = 11 * NINETEEN;
// And a part inside a screen, which has a shorter way to go: a view of the menu's card and the
// card's own height, a menu under a key, the editor of a note, the list of suggestions.
export const PART_MS = 9 * NINETEEN;
// The size it starts from and ends at, beside the key.
export const GROW_FROM = 0.15;

const ARRIVE = 'cubic-bezier(0, 0, 0.2, 1)';
const LET_GO_LATE = 'cubic-bezier(0.4, 0, 1, 1)';
const TRAVEL = 'cubic-bezier(0.2, 0, 0, 1)';

// A tap older than this did not open the screen that appears now.
const TAP_MS = 52 * NINETEEN;
// What counts as the key under a tap, when nothing is marked with `data-origin`.
const KEY = 'button, a, select, [role="button"], .menu-icon, .cursor-pointer';
// The settling is done by a timer, a little after the last frame, and never by an event of
// the animation: an event that does not come would leave a screen that cannot be touched.
export const SETTLE_MS = 2 * NINETEEN;

// A key counts as being there when it is drawn and its middle is in the window: one that the
// page has scrolled away is no place to grow out of or to go back into.
const centreOf = (element) => {
    const box = element.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const inSight = x >= 0 && y >= 0 && x <= window.innerWidth && y <= window.innerHeight;
    return { x, y, drawn: (box.width > 0 || box.height > 0) && inSight };
};

// Counted on the page's own clock, which a change of the device's time does not move.
const clock = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

let lastTap = null;
let watchers = 0;

const noteTap = (event) => {
    const target = event.target;
    if (!target || typeof target.closest !== 'function') {
        return;
    }
    const key = target.closest('[data-origin]') || target.closest(KEY);
    const pointed = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : null;
    lastTap = {
        element: key || target,
        point: key ? centreOf(key) : (pointed || centreOf(target)),
        at: clock(),
    };
};

const watchTaps = () => {
    if (watchers === 0) {
        window.addEventListener('pointerdown', noteTap, true);
        window.addEventListener('click', noteTap, true);
    }
    watchers += 1;
    return () => {
        watchers -= 1;
        if (watchers === 0) {
            window.removeEventListener('pointerdown', noteTap, true);
            window.removeEventListener('click', noteTap, true);
            lastTap = null;
        }
    };
};

// The menu key in the bar at the bottom of the book: the way into every screen.
const menuPoint = () => {
    const key = document.querySelector('.menu-icon');
    const centre = key ? centreOf(key) : null;
    return centre && centre.drawn ? centre : { x: window.innerWidth / 2, y: window.innerHeight };
};

const canMove = () => typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';

const prefersStill = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const play = (element, frames, easing, duration) => element.animate(frames, { duration, easing, fill: 'both' });

// How many times the screen around a part has been opened: see `useScreenVisit`.
const Visit = createContext(0);

/**
 * A number that changes each time the screen this is used in is opened, also when it is
 * opened again while it was still leaving and so was never taken down. An effect that
 * depends on it does at every opening what it would otherwise do only once, when put up.
 */
export const useScreenVisit = () => useContext(Visit);

/**
 * Gives a field the cursor at every opening of its screen, where `wanted` allows it. The
 * browser is asked not to move the page for it: the field takes the cursor while its screen
 * is still growing out of a key, and iOS would otherwise scroll to where the field is at that
 * moment and leave it out of sight when the keyboard has come.
 */
export const useCursorOnVisit = (field, wanted) => {
    const visit = useScreenVisit();
    const allowed = useRef(wanted);
    allowed.current = wanted;
    useEffect(() => {
        const element = field.current;
        if (!element || (typeof allowed.current === 'function' && !allowed.current())) {
            return;
        }
        try {
            element.focus({ preventScroll: true });
        } catch (error) {
            element.focus();
        }
    }, [field, visit]);
};

/**
 * A box whose content changes height (the menu's card: its keys or its theme view, and under
 * the keys the titles of the page that is picked, more of them on one page than another)
 * takes the time of a transition to become as tall as what it holds now, where it would
 * otherwise jump there at once. `view` names the view that is up.
 *
 * While its height is on the way the box says so with `data-easing`, and holds the height it
 * is going to until it is let go. The value tells the two cases apart: "view" when the view
 * changed, and a view in it may then stand on its bottom, out of the flow; "height" when what
 * the same view holds changed, and what does not fit yet is then cut off at its edge.
 *
 * Going back to the height it came from on the way, it is turned round, in step with the
 * views in it. Sent to yet another height, it goes there from where it stands.
 */
export const useEasedHeight = (box, view) => {
    const state = useRef({ view, height: null, flight: null, from: 0, to: 0, mode: null, back: false });
    const timer = useRef(null);

    useEffect(() => {
        // A window that changes size changes the height with nothing drawn anew.
        const onResize = () => {
            const element = box.current;
            if (element && !state.current.flight) {
                state.current.height = element.offsetHeight;
            }
        };
        window.addEventListener('resize', onResize);
        return () => {
            window.removeEventListener('resize', onResize);
            clearTimeout(timer.current);
        };
    }, [box]);

    useLayoutEffect(() => {
        const element = box.current;
        if (!element) {
            return;
        }
        const now = state.current;
        const changedView = now.view !== view;
        now.view = view;

        const letGo = () => {
            if (now.flight) {
                now.flight.cancel();
                now.flight = null;
            }
            element.removeAttribute('data-easing');
        };
        const settleIn = (wait) => {
            clearTimeout(timer.current);
            timer.current = setTimeout(() => {
                letGo();
                now.height = element.offsetHeight;
            }, wait + SETTLE_MS);
        };
        const fly = (from, to, mode, at, back) => {
            element.setAttribute('data-easing', mode);
            now.from = from;
            now.to = to;
            now.mode = mode;
            now.back = back;
            now.flight = element.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: PART_MS, easing: TRAVEL, fill: 'both' });
            if (at > 0) {
                now.flight.currentTime = at;
            }
            // Set outright, which takes effect at once. `reverse()` would not: what it asks
            // for is only true a frame later, and at the very start it jumps to the end.
            if (back) {
                now.flight.playbackRate = -1;
            }
        };

        // What was on its way is taken off for a moment, so that the box can be measured as
        // what it holds makes it. `offsetHeight` is the height of its own box, whatever is
        // scaling the screen around it at that moment.
        const was = now.flight ? {
            from: now.from,
            to: now.to,
            mode: now.mode,
            at: Number(now.flight.currentTime) || 0,
            back: now.back,
            running: now.flight.playState === 'running',
        } : null;
        const drawn = element.offsetHeight;
        letGo();
        const natural = element.offsetHeight;

        if (now.height === null || !canMove() || prefersStill()) {
            clearTimeout(timer.current);
            now.height = natural;
            return;
        }
        const heading = was ? (was.back ? was.from : was.to) : now.height;
        if (Math.abs(natural - heading) < 1) {
            // Nothing new about its height: what was on its way goes on from where it was.
            if (was && was.running) {
                fly(was.from, was.to, was.mode, was.at, was.back);
            } else {
                clearTimeout(timer.current);
                now.height = natural;
            }
            return;
        }
        const leaving = was && was.running ? (was.back ? was.to : was.from) : null;
        if (leaving !== null && Math.abs(natural - leaving) < 1) {
            fly(was.from, was.to, was.mode, was.at, !was.back);
            settleIn(was.back ? PART_MS - was.at : was.at);
            return;
        }
        fly(was ? drawn : now.height, natural, changedView ? 'view' : (was && was.running ? was.mode : 'height'), 0, false);
        settleIn(PART_MS);
    });
};

const ScreenMotion = ({ open, under = false, over = false, fades = false, shared = false, cuts = false, origin = null, children }) => {
    // A part that would be seen to jump while it fades (a view of the menu's card, which is
    // not eased for a reader who asked for less motion) is cut instead: there, or not.
    const moves = canMove() && !(cuts && prefersStill());
    const [present, setPresent] = useState(open);
    // While it leaves a screen is drawn as it was when it was closed, whatever the book does
    // meanwhile: the page it sent the reader to must not show in it on the way out.
    const kept = useRef(children);
    if (open) {
        kept.current = children;
    } else if (!(moves && present)) {
        // Taken down, it holds on to nothing: the book's whole text hangs from what it was given.
        kept.current = null;
    }
    const visits = useRef(open ? 1 : 0);
    const wasOpen = useRef(open);
    if (open && !wasOpen.current) {
        visits.current += 1;
    }
    wasOpen.current = open;
    const box = useRef(null);
    const flight = useRef([]);
    // Whether what is on its way is running against its own frames, after a change of mind.
    // Kept here: right after `reverse()` the animation itself still tells the old direction.
    const turned = useRef(false);
    const moved = useRef([]);
    const timer = useRef(null);
    const from = useRef(null);
    const last = useRef({ open, under });

    useEffect(() => watchTaps(), []);
    useEffect(() => () => clearTimeout(timer.current), []);

    useLayoutEffect(() => {
        const was = last.current;
        last.current = { open, under };
        // A screen that is there when the book opens was not opened by anyone: it does not move.
        if (was.open === open || !moves) {
            return;
        }
        clearTimeout(timer.current);
        if (open) {
            setPresent(true);
        }
        const node = box.current;
        if (!node) {
            if (!open) {
                setPresent(false);
            }
            return;
        }
        if (!open) {
            // What the reader was typing in goes with the screen, and the keyboard with it.
            const active = document.activeElement;
            if (active && node.contains(active) && typeof active.blur === 'function') {
                active.blur();
            }
        }

        // Inside another screen it is a part of that screen, and takes a part's time.
        const span = node.parentElement && node.parentElement.closest('[data-screen-box]') ? PART_MS : SCREEN_MS;
        const rest = () => {
            flight.current.forEach((animation) => animation.cancel());
            flight.current = [];
            moved.current.forEach((element) => { element.style.transformOrigin = ''; });
            moved.current = [];
        };
        // A screen may hold a part that comes and goes by itself (the theme view in the menu's
        // card): what is marked inside that part is that part's to move, not this screen's.
        // Unless the part is shared: then the screen moves it too, when it is the screen that
        // comes or goes (the editor of a note, up already when its screen arrives).
        // A shared part that is itself on its way out is left to finish that: taken over, it
        // would be shown whole again to be taken away a second time.
        const mine = (element) => {
            let home = element.closest('[data-screen-box]');
            while (home && home !== node && home.getAttribute('data-screen-box') === 'shared' && !home.hasAttribute('inert')) {
                home = home.parentElement ? home.parentElement.closest('[data-screen-box]') : null;
            }
            return home === node;
        };
        const own = (selector) => [...node.querySelectorAll(selector)].filter(mine);
        const veils = () => own('[data-screen-veil]');
        const all = own('[data-screen-body]');
        const covering = all.filter((body) => body.getAttribute('data-screen-body') === 'cover');
        const bodies = () => (covering.length > 0 ? covering : all);
        const unseen = () => (covering.length > 0 ? all.filter((body) => !covering.includes(body)) : [])
            .map((body) => play(body, [{ opacity: 0 }, { opacity: 0 }], 'linear', span));
        const scale = (body, point, leaving) => {
            const small = { opacity: 0 };
            const full = { opacity: 1 };
            if (!prefersStill()) {
                // The point is given as the window sees it; the origin is wanted as the body's
                // own box measures it, which is smaller while the screen around it is scaling.
                const frame = body.getBoundingClientRect();
                const wide = body.offsetWidth > 0 && frame.width > 0 ? frame.width / body.offsetWidth : 1;
                const tall = body.offsetHeight > 0 && frame.height > 0 ? frame.height / body.offsetHeight : 1;
                // Set on the element and not in the frames: with it in the frames the browser
                // would run the whole animation on the page's own thread.
                body.style.transformOrigin = `${Math.round((point.x - frame.left) / wide)}px ${Math.round((point.y - frame.top) / tall)}px`;
                moved.current.push(body);
                small.transform = `scale(${GROW_FROM})`;
                full.transform = 'none';
            }
            return play(body, leaving ? [full, small] : [small, full], TRAVEL, span);
        };
        const arrive = () => {
            if (was.under) {
                // Under a screen the blur of that screen hides it until it is whole again. Where
                // what leaves over it has gaps (the theme view over the keys of the card), it
                // would be seen to jump in, so there it fades in.
                from.current = null;
                return fades ? veils().map((veil) => play(veil, [{ opacity: 0 }, { opacity: 1 }], ARRIVE, span)) : [];
            }
            // What no key opened comes out of the thing it belongs to (the suggestions, out
            // of the box that is being typed in).
            const named = origin && origin.current ? origin.current : null;
            const tap = !named && lastTap && clock() - lastTap.at < TAP_MS ? lastTap : null;
            const source = named || (tap ? tap.element : null);
            // Where the key is now, not where it was touched: what the tap opened may have
            // moved the key itself (the theme key, when its view makes the card taller).
            const now = source && source.isConnected ? centreOf(source) : null;
            const point = now && now.drawn ? now : (tap ? tap.point : menuPoint());
            from.current = source ? { element: source, point } : null;
            return [
                ...veils().map((veil) => play(veil, [{ opacity: 0 }, { opacity: 1 }], ARRIVE, span)),
                ...bodies().map((body) => scale(body, point, false)),
                ...unseen(),
            ];
        };
        const leave = () => {
            if (under) {
                // Late under a screen, whose blur covers it meanwhile. At once where it would
                // be seen through what comes over it.
                return veils().map((veil) => play(veil, [{ opacity: 1 }, { opacity: 0 }], fades ? ARRIVE : LET_GO_LATE, span));
            }
            const known = from.current;
            let point = null;
            if (known && over) {
                // Back to the menu: the key is where it was, in a menu drawn anew.
                point = known.point;
            } else if (known && known.element && known.element.isConnected) {
                const centre = centreOf(known.element);
                point = centre.drawn ? centre : null;
            }
            point = point || menuPoint();
            return [
                ...veils().map((veil) => play(veil, [{ opacity: 1 }, { opacity: 0 }], ARRIVE, span)),
                ...bodies().map((body) => scale(body, point, true)),
                ...unseen(),
            ];
        };

        // What is still on its way, on parts that are still the screen's own. A screen that was
        // opened anew for something else while it was leaving is another screen, drawn afresh:
        // its old parts are gone, and it arrives like any other.
        const flying = flight.current.filter((animation) => animation.playState === 'running'
            && (!animation.effect || !animation.effect.target || animation.effect.target.isConnected));
        const at = flying.length > 0 ? Math.max(...flying.map((animation) => Number(animation.currentTime) || 0)) : 0;
        let wait = 0;
        if (flying.length > 0 && at > 0) {
            // A change of mind on the way: back from where it stands, not from the start.
            flying.forEach((animation) => animation.reverse());
            turned.current = !turned.current;
            wait = turned.current ? at : Math.max(span - at, 0);
        } else if (flying.length > 0) {
            // Turned round before it had moved at all: it simply is where it was.
            rest();
            turned.current = false;
        } else {
            rest();
            turned.current = false;
            flight.current = open ? arrive() : leave();
            wait = flight.current.length > 0 ? span : 0;
        }
        const settle = () => {
            if (open) {
                rest();
            } else {
                flight.current = [];
                moved.current = [];
                setPresent(false);
            }
        };
        if (wait > 0) {
            timer.current = setTimeout(settle, wait + SETTLE_MS);
        } else {
            settle();
        }
    }, [open, under, over, fades, origin, moves]);

    const shown = open || (moves && present);
    if (!shown) {
        return null;
    }
    const leaving = !open;
    // The box draws nothing of its own, so the screens in it stand where they always stood.
    return (
        <div
            ref={box}
            data-screen-box={shared ? 'shared' : ''}
            style={{ display: 'contents', pointerEvents: leaving ? 'none' : undefined }}
            inert={leaving ? '' : undefined}
            aria-hidden={leaving ? 'true' : undefined}>
            <Visit.Provider value={visits.current}>{kept.current}</Visit.Provider>
        </div>
    );
};

export default ScreenMotion;
