import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSpring, animated } from '@react-spring/web';
import { useDrag } from '@use-gesture/react';
import { supportsUnicodeRegex, supportsLookAhead, triggerActionHaptic } from '../utils/Device';
import Bookmarks from '../utils/Bookmarks';
import { renderRich } from '../utils/RichNote';
import { getSpecializedGodWordMatches } from '../utils/GodWords';
import { useHoverIntent } from '../hooks/HoverIntent';
import { LanguageRing, readRingVerse } from '../hooks/LanguageRing';
import languages from '../utils/LanguageCatalog';
import { readingScript } from '../utils/Theme';

const SWIPE_LOCK_THRESHOLD_PX = 19;
// The ring's arrows take the colour of the encrypted text's panel, lifted away from the verse's own
// surface so they can be seen: lighter on the dark surfaces, darker on the light one. Leaf's panel is
// dark on a light page and is used as it is.
const RING_ARROW_LIFT = { light: 'brightness-[0.65]', leaf: '' };
// The name of a language other than the book's is written in the theme's accent, except on the
// light themes, where the accent is too pale for text this small: light uses a deeper shade of it,
// leaf the dark green of its encrypted text's panel.
const RING_NAME_COLOR = { light: 'text-rose-700', leaf: 'text-[#36472f]' };
// An arrow a mouse rests by turns to the accent, the colour of that name. Leaf's name has the colour
// its arrows already have, so leaf takes a deep shade of its accent green instead, one that still
// stands out from its light page.
const RING_ARROW_ACCENT = { light: 'bg-rose-700', leaf: 'bg-lime-700' };
const ARABIC_MARK_PATTERN = '[\\u0610-\\u061A\\u064B-\\u065F\\u0670\\u06D6-\\u06ED]*';
const ALLAH_WORD_RAW_FORMS = [
    'تالله', 'الله', 'لله', 'ولله', 'والله',
    'بالله', 'فلله', 'فالله', 'ابالله', 'أبالله', 'وتالله',
];

const createAllahWordPattern = (raw) =>
    raw
        .split('')
        .map((ch, index) => {
            if (ch === 'ا') {
                const base = '[اٱ]';
                if (index === 0) {
                    return `(?:ء${ARABIC_MARK_PATTERN})?${base}${ARABIC_MARK_PATTERN}`;
                }
                return `${base}${ARABIC_MARK_PATTERN}`;
            }

            return `${ch}${ARABIC_MARK_PATTERN}`;
        })
        .join('');

export const getStandaloneAllahWordMatches = (text) => {
    let reMark = null;
    let reArabicBaseOrDigit = null;
    try {
        if (supportsUnicodeRegex()) {
            reMark = new RegExp('[\\p{M}\\u0640\\u200D]', 'u');
            reArabicBaseOrDigit = new RegExp('[\\p{Script=Arabic}\\u0660-\\u0669\\u06F0-\\u06F9]', 'u');
        }
    } catch {
        reMark = null;
        reArabicBaseOrDigit = null;
    }

    const fallbackMark = /[\u0640\u200D\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/;
    const fallbackArabicBaseOrDigit = /[\u0600-\u06FF\u0660-\u0669\u06F0-\u06F9]/;

    const isMark = (ch) => {
        const s = String(ch ?? '');
        if (!s) return false;
        return reMark ? reMark.test(s) : fallbackMark.test(s);
    };

    const isArabicBaseOrDigit = (ch) => {
        const s = String(ch ?? '');
        if (!s) return false;
        return reArabicBaseOrDigit ? reArabicBaseOrDigit.test(s) : fallbackArabicBaseOrDigit.test(s);
    };

    const core = ALLAH_WORD_RAW_FORMS.map(createAllahWordPattern).join('|');

    let regex;
    try {
        regex = new RegExp(core, 'gu');
        regex.test('');
    } catch {
        regex = new RegExp(core, 'g');
    }

    const matches = [...text.matchAll(regex)];
    return matches.filter((match) => {
        const start = match.index;
        const end = start + match[0].length;

        let li = start - 1;
        while (li >= 0 && isMark(text[li])) li--;
        if (li >= 0 && isArabicBaseOrDigit(text[li])) return false;

        let ri = end;
        while (ri < text.length && isMark(text[ri])) ri++;
        if (ri < text.length && isArabicBaseOrDigit(text[ri])) return false;

        return true;
    });
};

/*
    The pencil beside the note icon under a verse. The two drawings are built differently: the
    note icon fills a square of 16.5 units of the grid, the pencil runs from corner to corner
    over 19.5. Drawn on the same grid the pencil stands a good sixth taller than the icon and
    looks the larger of the two. Here it is drawn so that the pair weighs the same to the eye:
    - its drawing covers 20.5 px where the icon's square covers 19.25 (a thin slanting shape
      needs a little more than a square to look as large);
    - its line is as thick as the icon's, 1.75 px;
    - its outer end is as far from the edge of the box as the icon is from the other edge
      (10.4 px), though the box keeps more room on the side the scroll bar comes on.
    The key itself is 28 px square.
*/
const NOTE_PENCIL = (() => {
    const unit = 20.5 / 19.5;                 // px to a unit of the grid
    const side = 28 / unit;                   // the key, in units
    const outer = (10.375 - 8) / unit;        // from the drawing's outer end to the key's edge
    const top = 12 - side / 2;
    const round = (value) => Math.round(value * 1000) / 1000;
    return {
        stroke: round(1.75 / unit),
        // The outer end is the right one where the pencil stands on the right, and the left one
        // in a language written from right to left.
        viewBox: `${round(21.75 + outer - side)} ${round(top)} ${round(side)} ${round(side)}`,
        viewBoxRtl: `${round(2.25 - outer)} ${round(top)} ${round(side)} ${round(side)}`,
    };
})();

const Verse = ({ besmele,
    colors,
    theme,
    translationApplication,
    relationalData,
    verseClassName,
    hasAsterisk,
    suraNumber,
    verseNumber,
    verseText,
    displayVerseText,
    encryptedText,
    verseRefs,
    handleVerseClick,
    pulse,
    grapFocus,
    pageGWC,
    handleClickReference,
    hasTitle,
    hasNotes,
    path,
    isScrolling,
    isScrollingRef,
    onSwipeStateChange,
    direction,
    parseReferences,
    startCopyTimer,
    kvdo,
    onEditBookmark,
    onShowBookmark
}) => {
    const currentVerseKey = `${suraNumber}:${verseNumber}`;
    const [mode, setMode] = useState((hasAsterisk && path.current[currentVerseKey] === undefined) ? 'light' : 'idle');

    const [relatedVerses, setRelatedVerses] = useState([]);
    const lang = localStorage.getItem("lang");
    const [bookmark, setBookmark] = useState(null);
    // The same note with its formatting, where it has any.
    const [bookmarkRich, setBookmarkRich] = useState(null);
    const [swipeDistance, setSwipeDistance] = useState(0);
    const swipeActiveRef = useRef(false);
    const hasBesmele = encryptedText.includes(besmele);
    const [{ x }, api] = useSpring(() => ({ x: 0 }));

    useEffect(() => {
        if (kvdo) {
            setMode("reading");
        }
    }, [kvdo]);

    useEffect(() => {
        setBookmark(Bookmarks.get(currentVerseKey));
        setBookmarkRich(Bookmarks.entry(currentVerseKey)?.rich || null);

        const handleBookmarkChange = (nbm) => {
            setBookmark(nbm ? nbm.value !== null ? nbm.value : nbm.timestamp : null);
            setBookmarkRich(nbm && typeof nbm.rich === 'string' && nbm.value !== null ? nbm.rich : null);
        };

        Bookmarks.subscribe(currentVerseKey, handleBookmarkChange);
        return () => {
            Bookmarks.unsubscribe(currentVerseKey, handleBookmarkChange);
        };
    }, [currentVerseKey]);

    const handleBookmark = useCallback(async () => {
        void triggerActionHaptic();
        if (bookmark) {
            await Bookmarks.remove(currentVerseKey);
        } else {
            Bookmarks.set(currentVerseKey, null);
        }
    }, [bookmark, currentVerseKey]);

    const handleCopy = useCallback(() => {
        void triggerActionHaptic();
        startCopyTimer(currentVerseKey, verseText, hasTitle, hasNotes, translationApplication);
    }, [currentVerseKey, verseText, hasTitle, hasNotes, translationApplication, startCopyTimer]);

    const setSwipeActive = useCallback((isActive) => {
        if (swipeActiveRef.current === isActive) {
            return;
        }

        swipeActiveRef.current = isActive;
        if (typeof onSwipeStateChange === 'function') {
            onSwipeStateChange(isActive);
        }
    }, [onSwipeStateChange]);

    const handleActions = () => {
        const isScrollBusy = Boolean(isScrollingRef?.current ?? isScrolling);
        if (!isScrollBusy && Math.abs(swipeDistance) > 100) {
            if (swipeDistance > 100) {
                handleBookmark();
            } else if (swipeDistance < -100) {
                handleCopy();
            }
        }
    };

    const bindDrag = useDrag(({ down, movement: [mx, my], memo, event }) => {
        if (mode === 'reading' || event.pointerType === 'mouse') {
            if (!down) {
                setSwipeActive(false);
            }
            return memo;
        }

        if (!memo) {
            return {
                startX: mx,
                startY: my,
                lock: null,
            };
        }
        const deltaX = mx - memo.startX;
        const deltaY = my - memo.startY;
        const absX = Math.abs(deltaX);
        const absY = Math.abs(deltaY);

        if (
            memo.lock === null
            && (absX >= SWIPE_LOCK_THRESHOLD_PX || absY >= SWIPE_LOCK_THRESHOLD_PX)
        ) {
            memo.lock = absX >= absY ? 'x' : 'y';
        }

        if (memo.lock !== 'x') {
            setSwipeActive(false);
            if (!down) {
                setSwipeDistance(0);
                api.start({ x: 0, config: { tension: 190, friction: 38 } });
            }
            return memo;
        }

        if (event.cancelable) {
            event.preventDefault();
        }

        setSwipeActive(down);
        setSwipeDistance(deltaX);
        if (!down) {
            const isScrollBusy = Boolean(isScrollingRef?.current ?? isScrolling);
            if (!isScrollBusy && Math.abs(deltaX) > 100) {
                if (deltaX > 0) {
                    handleBookmark();
                } else {
                    handleCopy();
                }
                api.start({ x: 0, config: { tension: 190, friction: 38 } });
            } else {
                api.start({ x: 0, config: { tension: 190, friction: 38 } });
            }
        } else {
            api.start({ x: deltaX, immediate: true });
        }

        return memo;
    }, {
        axis: 'x',
        pointer: { touch: true },
        eventOptions: { passive: false }
    });

    const revealSide = useCallback((side) => {
        if (mode === 'reading') {
            return;
        }
        const distance = side === 'left' ? 110 : -110;
        api.start({ x: distance });
        setSwipeDistance(distance);
    }, [api, mode]);

    const concealSide = useCallback(() => {
        setSwipeDistance(0);
        api.start({ x: 0 });
    }, [api]);

    const { bindHoverIntent, cancelHoverIntent, commitHoverIntent, isMousePointer } = useHoverIntent({
        onReveal: revealSide,
        onConceal: concealSide,
    });

    const handleEdgeClick = (side) => {
        if (!isMousePointer()) {
            handleActions();
            return;
        }
        const isScrollBusy = Boolean(isScrollingRef?.current ?? isScrolling);
        if (isScrollBusy) {
            return;
        }
        // A click on an edge is intent enough; the card opens with it instead of after the rest.
        commitHoverIntent(side);
        if (side === 'left') {
            handleBookmark();
        } else {
            handleCopy();
        }
    };

    // A verse being read does not draw its edges, so no leave event follows the mouse out of them.
    useEffect(() => {
        if (mode === 'reading') {
            cancelHoverIntent();
            concealSide();
        }
    }, [mode, cancelHoverIntent, concealSide]);

    useEffect(() => {
        if (isScrolling) {
            cancelHoverIntent();
        }
    }, [isScrolling, cancelHoverIntent]);

    useEffect(() => {
        return () => {
            setSwipeActive(false);
        };
    }, [setSwipeActive]);

    const onRelatedVerseClick = (verseKey, from = null) => {
        if (!path.current[currentVerseKey]) { path.current[currentVerseKey] = {} }
        path.current[currentVerseKey][verseKey] = true;
        handleClickReference(verseKey, from);
    };

    const findRelatedVerses = useCallback(() => {
        const related = new Map();

        const addReferences = (theme, referenceString) => {
            referenceString.split(';').forEach(refGroup => {
                const [sura, verses] = refGroup.trim().split(':');
                if (verses && verses.includes(',')) {
                    verses.split(',').forEach(verseRange => {
                        if (verseRange) {
                            if (verseRange.includes('-')) {
                                const [start, end] = verseRange.split('-');
                                for (let verse = parseInt(start.trim()); verse <= parseInt(end.trim()); verse++) {

                                    const individualKey = `${sura}:${verse}`;

                                    if (individualKey !== currentVerseKey) {
                                        const themeRelated = related.get(theme) || [];

                                        if (!themeRelated.includes(individualKey)) {
                                            themeRelated.push(individualKey);
                                            related.set(theme, themeRelated);
                                        }
                                    }
                                }
                            } else {
                                const individualKey = `${sura}:${verseRange.trim()}`;
                                if (individualKey !== currentVerseKey) {
                                    const themeRelated = related.get(theme) || [];
                                    if (!themeRelated.includes(individualKey)) {
                                        themeRelated.push(individualKey);
                                        related.set(theme, themeRelated);
                                    }
                                }
                            }
                        }
                    });
                } else if (verses && verses.includes('-')) {
                    const [start, end] = verses.split('-');
                    for (let verse = parseInt(start.trim()); verse <= parseInt(end.trim()); verse++) {
                        const individualKey = `${sura}:${verse}`;
                        if (individualKey !== currentVerseKey) {
                            const themeRelated = related.get(theme) || [];
                            if (!themeRelated.includes(individualKey)) {
                                themeRelated.push(individualKey);
                                related.set(theme, themeRelated);
                            }
                        }
                    }
                } else if (verses) {
                    const individualKey = `${sura}:${verses.trim()}`;
                    if (individualKey !== currentVerseKey) {
                        const themeRelated = related.get(theme) || [];
                        if (!themeRelated.includes(individualKey)) {
                            themeRelated.push(individualKey);
                            related.set(theme, themeRelated);
                        }
                    }
                }
            });
        };

        const processTheme = (theme, references) => {
            // Split the references string by ';' to separate different references
            references.split(';').forEach(refGroup => {
                const [sura, versesPart] = refGroup.trim().split(':').map(part => part.trim());;
                // Handle different formats within the verses part
                if (versesPart) {
                    if (versesPart.trim().includes(',')) {
                        versesPart.split(',').map(vp => vp.trim()).forEach(vp => {

                            if (vp.includes('-')) {
                                // Handle range of verses
                                const [start, end] = vp.split('-').filter(e => e.trim()).map(Number);

                                for (let verse = start; verse <= end; verse++) {
                                    const individualKey = `${sura}:${verse}`;
                                    if (individualKey === currentVerseKey) {
                                        addReferences(theme, references);
                                    }
                                }
                            } else {
                                // Handle single verse
                                const individualKey = `${sura}:${vp}`;
                                if (individualKey === currentVerseKey) {
                                    addReferences(theme, references);
                                }
                            }
                        });
                    } else {
                        const verse = versesPart.trim();
                        if (verse.includes('-')) {
                            // Handle range of verses
                            const [start, end] = verse.split('-').filter(e => e.trim()).map(Number);

                            for (let v = start; v <= end; v++) {
                                const individualKey = `${sura}:${v}`;
                                if (individualKey === currentVerseKey) {
                                    addReferences(theme, references);
                                }
                            }
                        } else {
                            // Handle single verse
                            const singleKey = `${sura}:${verse}`;
                            if (singleKey === currentVerseKey) {
                                addReferences(theme, references);
                            }
                        }
                    }
                }
            });
        };

        // Navigate through the JSON structure to find the current verse's references
        Object.entries(relationalData).forEach(([_, word]) => {
            Object.entries(word).forEach(([theme, themeorref]) => {
                if (themeorref) {
                    if (typeof themeorref === 'object') {
                        Object.entries(themeorref).forEach(([t, ref]) => {
                            const subt = t === "" ? "" : "\n· " + t;
                            processTheme(theme + subt, ref)
                        });
                    } else {
                        processTheme(theme, themeorref)
                    }
                }
            });
        });
        return related;
    }, [currentVerseKey, relationalData]);

    useEffect(() => {
        if (mode === "reading") {
            const foundRelatedVerses = findRelatedVerses();
            setRelatedVerses(foundRelatedVerses);
        }
    }, [mode, currentVerseKey, findRelatedVerses]);

    // `language` is given for a verse shown in another language than the book's, as the ring does.
    const lightGODwords = useCallback((verse, paint = false, language = null) => {
        const gw = language ? language.gw : (translationApplication ? translationApplication.gw : "GOD");
        const textDirection = language ? language.direction : direction;
        const specializedMatches = getSpecializedGodWordMatches(verse, language ? language.lang : lang, currentVerseKey);

        if (specializedMatches !== null) {
            const elements = [];
            let lastIndex = 0;

            specializedMatches.forEach((match, index) => {
                elements.push(verse.substring(lastIndex, match.index));
                elements.push(
                    <span
                        key={`${match.index}-${index}`}
                        dir={textDirection}
                        className={`font-bold ${paint ? 'text-sky-500' : ''}`}
                    >
                        {match.text}
                    </span>
                );
                lastIndex = match.index + match.text.length;
            });

            if (lastIndex < verse.length) {
                elements.push(verse.substring(lastIndex));
            }
            return elements;
        }

        if (textDirection === 'rtl') {
            try {
                const regex = supportsUnicodeRegex()
                    ? new RegExp(`(?<!\\p{L})(${gw})(?!\\p{L})`, 'gu') // Enhanced with Unicode properties for RTL
                    : new RegExp(`(^|(?<=[^\u0600-\u06FF]))${gw}(?=[^\u0600-\u06FF]|$)`, 'g'); // Fallback regex for environments without Unicode support

                const elements = [];
                let lastIndex = 0;

                const matches = [...verse.matchAll(regex)];

                matches.forEach(match => {
                    elements.push(verse.substring(lastIndex, match.index));
                    elements.push(<span key={match.index} dir={textDirection} className={`font-bold ${paint ? 'text-sky-500' : ''}`}>{match[0]}</span>);
                    lastIndex = match.index + match[0].length;
                });

                if (lastIndex < verse.length) {
                    elements.push(verse.substring(lastIndex));
                }
                return elements;
            } catch (error) {
                console.error("Error processing regex: ", error);
                // Fallback behavior in case of regex failure
                return [<span key="fallback" dir={textDirection}>{verse}</span>];
            }
        } else {
            try {
                const regex = new RegExp(`\\b(${gw})\\b`, 'g');

                return verse.split(regex).reduce((prev, current, index) => {
                    if (index % 2 === 0) {
                        return [...prev, current];
                    } else {
                        return [...prev, <span key={index} dir={textDirection} className={`font-bold ${paint ? 'text-sky-500' : ''}`}>{gw}</span>];
                    }
                }, []);
            } catch (error) {
                console.error("Error processing regex for LTR: ", error);
                // Fallback behavior in case of regex failure
                return [<span key="fallback" dir={textDirection}>{verse}</span>];
            }
        }
    }, [translationApplication, direction, lang, currentVerseKey]);


    const formatHitCount = (count) => {
        const factor = 19;
        if (count % factor === 0) {
            return `${count} (${factor} x ${count / factor})`;
        }
        return count;
    };

    const lightAllahwords = (text) => {
        if (!pageGWC[currentVerseKey]) return text;
        const filtered = getStandaloneAllahWordMatches(text);

        if (filtered.length === 0) return text;

        const parts = [];
        let cursor = 0;
        const startCount =
            pageGWC[currentVerseKey].cumulative - pageGWC[currentVerseKey].local + 1;

        filtered.forEach((m, i) => {
            parts.push(
                <span key={`${currentVerseKey}-t-${cursor}`} dir="rtl">
                    {text.slice(cursor, m.index)}
                </span>
            );
            parts.push(
                <span key={`${currentVerseKey}-h-${i}`} className="text-sky-500" dir="rtl">
                    {m[0]}
                    <sub dir="ltr" className="text-sm md:text-base lg:text-lg whitespace-nowrap">
                        {formatHitCount(startCount + i)}
                    </sub>
                </span>
            );
            cursor = m.index + m[0].length;
        });

        parts.push(
            <span key={`${currentVerseKey}-r-${cursor}`} dir="rtl">
                {text.slice(cursor)}
            </span>
        );

        return parts;
    };

    const renderVerseText = displayVerseText || verseText;

    // The look of a verse is derived from its state, not stored in one. Assigning it from an
    // effect meant every verse first painted without its surface colour and only gained it on the
    // next render; on iOS that gap has been seen to last long enough to notice.
    const cn = useMemo(() => {
        if (mode === "reading") {
            return `${verseClassName} ${colors[theme]["surface"]["verse-detail"]} flex-col ring-1 ${colors[theme]["border"]["focus"]}`;
        }

        const bookmarkBorder = bookmark ? `border-l-2 ${colors[theme]["accent"]["border"]}` : '';
        const besmeleGradient = direction === 'rtl' ? ' from-sky-500 to-cyan-300' : ' from-cyan-300 to-sky-500';
        const surface = hasBesmele
            ? `bg-gradient-to-r ${besmeleGradient} text-neutral-800 ${bookmarkBorder}`
            : `${colors[theme]["surface"]["top"]} ${bookmarkBorder}`;

        return `${verseClassName} ${surface}`;
    }, [mode, verseClassName, colors, theme, hasBesmele, bookmark, direction]);

    const text = useMemo(
        () => lightGODwords(renderVerseText, mode === "reading"),
        [lightGODwords, renderVerseText, mode],
    );

    // A verse being read can turn through its ring of languages; each is read for this verse when
    // the ring first turns to it.
    const loadRingLanguage = useCallback(
        (code) => readRingVerse(code, suraNumber, verseNumber),
        [suraNumber, verseNumber],
    );

    // The verse's text with its number, inner titles and line breaks, written in `bodyDirection`.
    const renderVerseBody = (body, bodyDirection) => (
        Array.isArray(body) ? (
            body.some(element => typeof element === 'string' && element.includes('\n')) ? (
                body.flatMap((element, index) => {
                    if (typeof element === 'string' && element.includes('\n')) {
                        return element.split('\n').map((line, lineIndex) => ({
                            line,
                            indexToStart: `${lineIndex}`
                        }));
                    }
                    return [{ line: element, combinedIndex: index }];
                })
                    .map(({ line, indexToStart }, index) => {
                        // SPECIAL CASE FOR RTL 29:17 inner title HACK for proper demonstration
                        if (currentVerseKey === `29:17` && bodyDirection === 'rtl' && index !== 0) {
                            if (parseInt(index) === 5) {
                                line = line?.props?.children + body[4].split('\n')[0];
                                const isTitle = true;
                                return (
                                    <React.Fragment key={index}>
                                        {index === 0 && typeof line === 'string' && (
                                            <span className={mode === "light" ? `${colors[theme]["accent"]["top"]} font-semibold` : `brightness-150`}>
                                                {`${verseNumber}. `}
                                            </span>
                                        )}
                                        <span className={isTitle ? `text-center w-full block py-1.5 md:py-2 transform italic font-semibold ${colors[theme]["surface"]["base"]} ${colors[theme]["text"]["on-deep"]} ${mode === `reading` ? `scale-x-[1.03]` : `scale-x-[1.033] `}` : ``}>
                                            {line}
                                        </span>
                                    </React.Fragment>
                                );
                            } else if (parseInt(index) === 6) {
                                return <></>;
                            } else {
                                return (
                                    <React.Fragment key={index}>
                                        {index === 0 && typeof line === 'string' && (
                                            <span className={mode === "light" ? `${colors[theme]["accent"]["top"]} font-semibold` : `brightness-150`}>
                                                {`${verseNumber}. `}
                                            </span>
                                        )}
                                        <span>
                                            {line}
                                        </span>
                                    </React.Fragment>
                                );
                            }
                        } else {
                            const isTitle = parseInt(indexToStart) === 2;
                            return (
                                <React.Fragment key={index}>
                                    {index === 0 && typeof line === 'string' && (
                                        <span className={mode === "light" ? `${colors[theme]["accent"]["top"]} font-semibold` : `brightness-150`}>
                                            {`${verseNumber}. `}
                                        </span>
                                    )}
                                    <span className={isTitle ? `text-center w-full block py-1.5 md:py-2 transform italic font-semibold ${colors[theme]["surface"]["base"]} ${colors[theme]["text"]["on-deep"]} ${mode === `reading` ? `scale-x-[1.03]` : `scale-x-[1.033] `}` : ``}>
                                        {line}
                                    </span>
                                </React.Fragment>
                            );
                        }
                    })
            ) : (
                body.map((element, index) => (
                    <React.Fragment key={index}>
                        {index === 0 && typeof element === 'string' && (
                            <span className={mode === "light" ? hasBesmele ? `text-rose-600 font-semibold` : `${colors[theme]["accent"]["top"]} font-semibold` : `brightness-150`}>
                                {`${verseNumber}. `}
                            </span>
                        )}
                        {typeof element === 'string' ? (
                            <span>
                                {element}
                            </span>
                        ) : (
                            element
                        )}
                    </React.Fragment>
                ))
            )
        ) : (
            body.includes('\n') ? (
                body.split('\n').map((line, index, array) => {
                    const middleIndex = Math.floor(array.length / 2);
                    const isTitle = index === middleIndex;
                    return (
                        <React.Fragment key={index}>
                            {index === 0 && (
                                <span className={mode === "light" ? `${colors[theme]["accent"]["top"]} font-semibold ` : `brightness-150`}>
                                    {`${verseNumber}. `}
                                </span>
                            )}
                            <span className={isTitle ? `text-center w-full block py-1.5 md:py-2 transform italic font-semibold ${colors[theme]["surface"]["base"]} ${colors[theme]["text"]["on-deep"]} ${mode === `reading` ? `scale-x-[1.03]` : `scale-x-[1.033] `}` : ``}>
                                {line}
                            </span>
                        </React.Fragment>
                    );
                })
            ) : (
                <span className={`relative`}>
                    <span className={mode === "light" ? hasBesmele ? `text-rose-600 font-semibold relative` : `${colors[theme]["accent"]["top"]} font-semibold relative` : `relative brightness-150`}>
                        {`${verseNumber}. `}
                    </span>
                    <span>
                        {body}
                    </span>
                </span>
            )
        )
    );

    // A language in the ring is written in its own direction, and at the size Pages gives its
    // script when that differs from the book's: Persian is set larger than the others. A verse the
    // language has not translated yet comes in English and is written as English.
    const renderRingLanguage = (code, loaded) => {
        if (code === (lang || 'en')) {
            return renderVerseBody(text, direction);
        }
        if (!loaded) {
            return null;
        }
        const shownAs = loaded.untranslated ? 'en' : code;
        const codeDirection = languages[shownAs]?.dir || 'ltr';
        const script = readingScript(shownAs);
        const size = script === readingScript(lang)
            ? ''
            : { fa: 'rl rl-fa-main rl-as-fa', ta: 'rl rl-main rl-as-ta', latin: 'rl rl-main rl-as-latin' }[script];
        return (
            <div lang={shownAs} dir={codeDirection} className={size}>
                {renderVerseBody(lightGODwords(loaded.text, true, { gw: loaded.gw, lang: shownAs, direction: codeDirection }), codeDirection)}
            </div>
        );
    };

    const handleClick = () => {
        if (mode === "light") {
            setMode("idle");
            handleVerseClick(true, currentVerseKey);
        } else if (mode === "idle") {
            handleVerseClick(false, currentVerseKey);
            setMode("reading");
            grapFocus(suraNumber, verseNumber);
        } else if (mode === "reading") {
            if (hasAsterisk && path.current[currentVerseKey] === undefined) {
                setMode("light");
            } else {
                setMode("idle");
            };
        } else {
            console.error("Unknown state action");
        }
    };

    const totalVerseKeysCount = relatedVerses.size > 0 ? Array.from(relatedVerses.values()).reduce((total, verseKeys) => total + verseKeys.length, 0) : 0;
    const heightClass = totalVerseKeysCount <= 19 ? "h-52" : "h-96";

    return (
        <div className={`relative`}>
            <div className={`absolute w-full flex h-full justify-between px-2.5`}>
                <div className={`flex h-full w-full px-2 justify-start items-start ${bookmark ? `${colors[theme]["accent"]["top"]}` : `${colors[theme]["text"]["on-map"]}`}`}>
                    {bookmark ?
                        (<svg xmlns="http://www.w3.org/2000/svg" fill="currentColor" viewBox="0 0 24 24" strokeWidth={1.5} className={`w-8 h-8 transition-colors duration-500`} style={{ opacity: Math.abs(swipeDistance) / 120 }}>
                            <path fillRule="evenodd" d="M6 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3V6a3 3 0 0 0-3-3H6Zm1.5 1.5a.75.75 0 0 0-.75.75V16.5a.75.75 0 0 0 1.085.67L12 15.089l4.165 2.083a.75.75 0 0 0 1.085-.671V5.25a.75.75 0 0 0-.75-.75h-9Z" clipRule="evenodd" />
                        </svg>

                        ) :
                        (<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={`w-8 h-8 transition-colors duration-500`} style={{ opacity: Math.abs(swipeDistance) / 120 }}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 3.75V16.5L12 14.25 7.5 16.5V3.75m9 0H18A2.25 2.25 0 0 1 20.25 6v12A2.25 2.25 0 0 1 18 20.25H6A2.25 2.25 0 0 1 3.75 18V6A2.25 2.25 0 0 1 6 3.75h1.5m9 0h-9" />
                        </svg>
                        )}
                </div>
                <div className={`flex h-full w-full justify-end items-start px-2 ${Math.abs(swipeDistance) > 100 ? `${colors[theme]["accent"]["top"]}` : `${colors[theme]["text"]["on-deep"]}`}`}>
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={`w-8 h-8 transition-colors duration-300`} style={{ opacity: Math.abs(swipeDistance) / 140 }}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 0 0 2.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.424 48.424 0 0 0-1.123-.08m-5.801 0c-.065.21-.1.433-.1.664 0 .414.336.75.75.75h4.5a.75.75 0 0 0 .75-.75 2.25 2.25 0 0 0-.1-.664m-5.8 0A2.251 2.251 0 0 1 13.5 2.25H15c1.012 0 1.867.668 2.15 1.586m-5.8 0c-.376.023-.75.05-1.124.08C9.095 4.01 8.25 4.973 8.25 6.108V8.25m0 0H4.875c-.621 0-1.125.504-1.125 1.125v11.25c0 .621.504 1.125 1.125 1.125h9.75c.621 0 1.125-.504 1.125-1.125V9.375c0-.621-.504-1.125-1.125-1.125H8.25ZM6.75 12h.008v.008H6.75V12Zm0 3h.008v.008H6.75V15Zm0 3h.008v.008H6.75V18Z" />
                    </svg>

                </div>

            </div>
            <animated.div
                key={"verse:" + currentVerseKey}
                {...bindDrag()}
                onTouchEnd={() => {
                    setSwipeActive(false);
                    api.start({ x: 0 });
                }}
                onTouchCancel={() => {
                    setSwipeActive(false);
                    api.start({ x: 0 });
                }}
                style={{
                    transform: x.to(x => `translateX(${x}px)`),
                    touchAction: 'pan-y',
                }}
                className={`relative rounded-md flex mx-0.5 items-center overflow-hidden`}>
                {(pulse && mode !== "reading") && <div className={`absolute inset-0 animate-rotate ${colors[theme]["accent"]["conic"]} `}></div>}
                <div
                    ref={(el) => verseRefs.current[currentVerseKey] = el}
                    lang={lang}
                    dir={direction}
                    className={`${cn} relative`}>
                    <div onClick={() => handleClick()} className={`px-1 w-full`}>
                        {mode === "reading"
                            ? <LanguageRing
                                language={lang || 'en'}
                                loadLanguage={loadRingLanguage}
                                renderLanguage={renderRingLanguage}
                                accentClassName={colors[theme]["accent"]["top"]}
                                arrowClassName={`${colors[theme]["surface"]["encrypted"]} ${RING_ARROW_LIFT[theme] ?? 'brightness-[1.75]'}`}
                                arrowActiveClassName={RING_ARROW_ACCENT[theme] ?? colors[theme]["accent"]["fill"]}
                                nameClassName={RING_NAME_COLOR[theme] ?? colors[theme]["accent"]["top"]}
                                untranslatedNote={translationApplication?.ringUntranslated || 'not translated yet · showing Authorized English'}
                                onSwipeStateChange={setSwipeActive}>
                                {renderVerseBody(text, direction)}
                            </LanguageRing>
                            : renderVerseBody(text, direction)}
                    </div>
                    <div className={`w-full flex ${(mode === "reading" && bookmark) ? "p-0.5 mt-2 -mb-1" : "h-0"} `}>
                        <div className={`${(mode === "reading" && bookmark) ? " select-text ease-linear duration-300 " : "h-0 "} w-full transition-all  rounded ${colors[theme]["surface"]["encrypted"]} `} >
                            {/* The note and its two keys scroll together. The keys float at the two ends of the
                                first line, one line tall, so every line below them has the box's whole width;
                                the side the scroll bar comes on keeps a little room. */}
                            <div className={`${(mode === "reading" && bookmark) ? `vn pt-1 ${direction === "rtl" ? "pr-1 pl-2" : "pl-1 pr-2"} max-h-96 overflow-y-auto cursor-auto` : "h-0 "}`} dir={direction} >
                                {mode === "reading" && bookmark && (
                                    <button
                                        type="button"
                                        aria-label={translationApplication?.bookmark || 'Bookmarks'}
                                        disabled={typeof onShowBookmark !== 'function'}
                                        onClick={(event) => { event.stopPropagation(); onShowBookmark(currentVerseKey); }}
                                        className={`vn-key ${direction === "rtl" ? "float-right ml-1.5" : "float-left mr-1.5"}`}>
                                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true" className="w-8 h-7 opacity-50">
                                            <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 3.75V16.5L12 14.25 7.5 16.5V3.75m9 0H18A2.25 2.25 0 0 1 20.25 6v12A2.25 2.25 0 0 1 18 20.25H6A2.25 2.25 0 0 1 3.75 18V6A2.25 2.25 0 0 1 6 3.75h1.5m9 0h-9" />
                                        </svg>
                                    </button>
                                )}
                                {mode === "reading" && bookmark && typeof onEditBookmark === 'function' && (
                                    <button
                                        type="button"
                                        aria-label={translationApplication?.bookmark_edit || 'Edit the note'}
                                        onClick={(event) => { event.stopPropagation(); onEditBookmark(currentVerseKey); }}
                                        className={`vn-key ${direction === "rtl" ? "float-left mr-1.5" : "float-right ml-1.5"}`}>
                                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox={direction === "rtl" ? NOTE_PENCIL.viewBoxRtl : NOTE_PENCIL.viewBox} strokeWidth={NOTE_PENCIL.stroke} stroke="currentColor" aria-hidden="true" className="w-7 h-7 opacity-50">
                                            <path strokeLinecap="round" strokeLinejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L6.832 19.82a4.5 4.5 0 0 1-1.897 1.13l-2.685.8.8-2.685a4.5 4.5 0 0 1 1.13-1.897L16.863 4.487Zm0 0L19.5 7.125" />
                                        </svg>
                                    </button>
                                )}
                                <div className={`${(mode === "reading" && bookmark) ? `vn-text rn pb-1 text-start ${colors[theme]["text"]["on-map-soft"]} whitespace-pre-wrap` : "h-0 "}`}>
                                    {mode === "reading" && (bookmarkRich
                                        ? renderRich(bookmarkRich, (piece, key) => (supportsLookAhead() ? parseReferences(piece, `${currentVerseKey}-bookmarknote-${key}`) : piece), `${currentVerseKey}-bookmarknote`)
                                        : (supportsLookAhead() ? parseReferences(Bookmarks.format(typeof bookmark === 'object' ? bookmark === null ? '' : bookmark.value : bookmark), currentVerseKey + '-bookmarknote') : Bookmarks.format(typeof bookmark === 'object' ? bookmark === null ? '' : bookmark.value : bookmark)))}
                                </div>
                            </div>
                        </div>
                    </div>
                    <div className={`w-full flex flex-col flex-1  ${mode === "reading" ? "p-0.5 mt-2" : "h-0"} `}>
                        <div className={`${mode === "reading" ? " select-text ease-linear mb-2 duration-300" : "h-0 "} w-full transition-all  rounded ${colors[theme]["surface"]["encrypted"]} `} >
                            <p className={` pb-1 pt-2.5 px-2 text-start cursor-auto font-arabic text-3xl/relaxed md:text-4xl/relaxed lg:text-5xl/relaxed ${colors[theme]["text"]["on-deep"]}`} dir="rtl" >
                                {mode === "reading" && lightAllahwords(encryptedText)}
                            </p>
                        </div>
                        <div className={`${(mode === "reading" && relatedVerses.size > 0) ? "overflow-auto p-2 delay-75 duration-200 ease-in-out " + heightClass : " h-0"}  transition-all w-full rounded ${colors[theme]["surface"]["relation"]}`}>
                            {(mode === "reading" && relatedVerses.size > 0) && Array.from(relatedVerses.entries()).map(([themeKey, verseKeys]) => (
                                <div key={themeKey}>
                                    <h3 className={`text-lg text-wrap whitespace-pre ${colors[theme]["accent"]["on-deep"]}`}>{themeKey}</h3>
                                    <div>
                                        {verseKeys.map(verseKey => (
                                            <button
                                                className={` p-2 rounded my-1 mr-2  text-sky-500 ${(path.current && path.current[currentVerseKey] && path.current[currentVerseKey][verseKey]) ? `${colors[theme]["surface"]["relation"]} brightness-75` : `${colors[theme]["surface"]["bottom"]} shadow-lg`}`}
                                                key={`${currentVerseKey}|${themeKey}|${verseKey}`}
                                                onClick={() => onRelatedVerseClick(verseKey, 'map_' + currentVerseKey)}
                                            >
                                                {verseKey}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            </animated.div>
            {mode !== "reading" && <div
                onClick={() => handleEdgeClick('left')}
                className={`absolute left-0 top-0 h-full cursor-pointer w-0 sm:w-1/12`}
                {...bindHoverIntent('left')}
            />
            }
            {mode !== "reading" &&
                <div
                    onClick={() => handleEdgeClick('right')}
                    className={`absolute right-0 top-0 h-full cursor-pointer w-0 sm:w-1/12`}
                    {...bindHoverIntent('right')}
                />}
        </div>
    );
};

export default Verse;
