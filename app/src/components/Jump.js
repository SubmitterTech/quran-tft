import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import languages from '../utils/LanguageCatalog';
import { getRandom } from '../utils/Generator';
import { adjustReference, toRoman } from '../utils/Mapper';
import { isNative, which, triggerActionHaptic } from '../utils/Device';
import { ColorPicker, FontPicker, FontSizePicker } from '../utils/Theme';
import Bookmarks from '../utils/Bookmarks';
import LongPressable from '../hooks/LongPressable';
import { isTamil, splitTamilGraphemes, stripTamilArticle } from '../utils/Tamil';
import { toast } from 'react-hot-toast';
import { persistSet } from '../utils/Persist';

const languageDisabilityThreshold = 38;

const chronologicalOrder = [
    "96", "68", "73", "74", "1", "111", "81", "87", "92", "89", "93", "94", "103", "100", "108", "102", "107", "109", "105",
    "113", "114", "112", "53", "80", "97", "91", "85", "95", "106", "101", "75", "104", "77", "50", "90", "86", "54", "38",
    "7", "72", "36", "25", "35", "19", "20", "56", "26", "27", "28", "17", "10", "11", "12", "15", "6", "37", "31",
    "34", "39", "40", "41", "42", "43", "44", "45", "46", "51", "88", "18", "16", "71", "14", "21", "23", "32", "52",
    "67", "69", "70", "78", "79", "82", "84", "30", "29", "83", "2", "8", "3", "33", "60", "4", "99", "57", "47",
    "13", "55", "76", "65", "98", "59", "24", "22", "63", "58", "49", "66", "64", "61", "62", "48", "5", "9", "110"
];
const LOADING_LANGUAGE_OPTION_VALUE = '__jump-loading__';
const RANDOM_VERSE_REVEAL_DELAY_MS = 76;

// Tamil only. Single-line label that shortens with an ellipsis but stays centered; CSS
// `truncate` left-aligns overflowing text and leaves the spare width next to the dots.
function CenteredTruncatedLabel({ text, className }) {
    const boxRef = useRef(null);
    const measureRef = useRef(null);
    const fullText = String(text ?? '');
    const [shownText, setShownText] = useState(fullText);

    useLayoutEffect(() => {
        const box = boxRef.current;
        const measure = measureRef.current;
        if (!box || !measure) return undefined;

        const fits = (value) => {
            measure.textContent = value;
            return measure.getBoundingClientRect().width <= box.clientWidth;
        };

        const fit = () => {
            if (fits(fullText)) {
                setShownText(fullText);
                return;
            }
            // Cut between letters so Tamil vowel signs stay with their letter.
            const graphemes = splitTamilGraphemes(fullText);
            let low = 0;
            let high = graphemes.length;
            while (low < high) {
                const mid = Math.ceil((low + high) / 2);
                if (fits(`${graphemes.slice(0, mid).join('').trimEnd()}…`)) {
                    low = mid;
                } else {
                    high = mid - 1;
                }
            }
            setShownText(`${graphemes.slice(0, low).join('').trimEnd()}…`);
        };

        fit();
        let cancelled = false;
        document.fonts?.ready?.then(() => {
            if (!cancelled) fit();
        });
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
        observer?.observe(box);

        return () => {
            cancelled = true;
            observer?.disconnect();
        };
    }, [fullText]);

    return (
        <div
            ref={boxRef}
            className={`relative w-full overflow-hidden whitespace-nowrap text-center ${className}`}
            title={shownText !== fullText ? fullText : undefined}>
            {shownText}
            <span ref={measureRef} aria-hidden="true" className="invisible absolute left-0 top-0 whitespace-nowrap" />
        </div>
    );
}

// Jump menu button label. Tamil labels are long ("பின் இணைப்புகள்"), so they are fitted to
// one line; other languages keep the original label.
function JumpButtonLabel({ text, className, fitToWidth }) {
    if (!fitToWidth) {
        return <div className={`flex items-center justify-center ${className}`}>{text}</div>;
    }
    return <CenteredTruncatedLabel text={text} className={className} />;
}

function InlineExpandableTextareaTW({
    value,
    dir = "ltr",
    theme,
    colors,
    collapsedHeights = "h-11",
    expandedHeights = "h-64 md:h-72 lg:h-80",
    onSave,
    isOpen,            // boolean (optional). If provided, controls open state.
    onOpen,            // () => void (optional) called when focusing to open
    onClose,           // () => void (optional) called on commit/close
}) {
    const isControlled = typeof isOpen === "boolean";
    const [openU, setOpenU] = React.useState(false);
    const open = isControlled ? isOpen : openU;

    const [buf, setBuf] = React.useState(value ?? "");
    const taRef = React.useRef(null);

    // External bookmark updates should refresh the field only when the user is not editing.
    React.useEffect(() => {
        if (!open) {
            setBuf(value ?? "");
        }
    }, [value, open]);

    React.useEffect(() => {
        if (!open) return;
        const el = taRef.current;
        if (!el) return;

        if (document.activeElement !== el) {
            try { el.focus({ preventScroll: true }); } catch { }
        }
        const row = el.closest(".bookmark-entry") || el;
        setTimeout(() => {
            requestAnimationFrame(() => {
                row.scrollIntoView({ behavior: "smooth", block: "start" });
            });
        }, 190);
    }, [open]);

    const commit = React.useCallback(() => {
        onSave?.((buf ?? "").trim());
        if (isControlled) onClose?.();
        else setOpenU(false);
    }, [buf, onSave, isControlled, onClose]);

    return (
        <textarea
            ref={taRef}
            dir={dir}
            value={buf}
            onChange={(e) => setBuf(e.target.value)}
            onFocus={() => {
                if (!open) {
                    if (isControlled) onOpen?.();
                    else setOpenU(true);
                }
            }}
            onBlur={commit}
            rows={1}
            className={[
                "w-full rounded text-lg p-2.5 resize-none overflow-y-auto",
                colors[theme]["text"]["on-deep"], "bg-transparent/20",
                "focus:outline-none focus:ring-2 focus:ring-sky-500",
                "transition-[height] duration-150 ease-out",
                open ? expandedHeights : collapsedHeights,
                open ? (dir === "rtl" ? "text-right" : "text-left") : "text-center truncate overflow-hidden",
            ].join(" ")}
        />
    );
}

const Jump = React.memo(({
    onChangeLanguage,
    suraNames,
    onChangeFont,
    font,
    onChangeReadingSize,
    readingSizeOffset = 0,
    onChangeColor,
    colors,
    theme,
    translationApplication,
    currentPage,
    quran,
    onClose,
    onConfirm,
    onMagnify,
    direction,
    isMagnifyVisited,
    isDidYouMeanBuildBusy = false,
    autoHyphenationEnabled = true,
    onAutoHyphenationChange = null,
    showAutoHyphenationOption = true,
}) => {
    const [suraNumber, setSuraNumber] = useState("0");
    const [verseNumber, setVerseNumber] = useState("0");
    const [selectedPage, setSelectedPage] = useState(currentPage);
    const [showThemes, setShowThemes] = useState(false);
    const [showBookmarks, setShowBookmarks] = useState(false);
    const [lightOpen, setLightOpen] = useState(false);
    const isMobile = !!isNative();
    // A select has no showPicker() in iOS's WebKit, but focusing it from a tap opens its picker all
    // the same, so iOS keeps the sura button and its long press as they are everywhere else. Only an
    // engine that can do neither needs the select laid over the button, where the reader's own tap
    // opens it.
    const canShowSelectPicker = "showPicker" in HTMLSelectElement.prototype;
    const selectAboveButton = !canShowSelectPicker && which() !== 'ios';

    const [lang, setLang] = useState(localStorage.getItem("lang"));

    const [isSuraSettingsOpen, setSuraSettingsOpen] = useState(false);
    const [suraSettingsOpenningProgress, setSuraSettingsOpenningProgress] = useState(0);

    const [bmSettingsVisible, setBmSettingsVisible] = useState(false);
    const fileInputRef = useRef(null);
    const selectedImportFileRef = useRef(null);
    const [backupBusy, setBackupBusy] = useState(false);
    const [importDialog, setImportDialog] = useState({ open: false, stats: null });

    const [editingKey, setEditingKey] = useState(null);



    const [order, setOrder] = useState(() => {
        const saved = localStorage.getItem("qurantft-jump-so");
        return (saved !== null) ? saved : 'quran';
    });

    const suraSelectRef = useRef(null);
    const suraTapPendingRef = useRef(false);

    const [isShufflingSura, setIsShufflingSura] = useState(false);
    const [isShufflingVerse, setIsShufflingVerse] = useState(false);
    const languagePickerValue = isDidYouMeanBuildBusy ? LOADING_LANGUAGE_OPTION_VALUE : lang;
    // On Windows and Linux the browser draws the list of a select itself, with the options' colours
    // over the picker's see-through background; the options carry the menu colours of the theme so
    // the list stays readable.
    const languageOptionColors = `${colors[theme]["surface"]["base"]} ${colors[theme]["text"]["on-deep"]}`;
    const [platformVersionLabel, setPlatformVersionLabel] = useState('');
    const pendingRandomSelectionRef = useRef(null);
    const randomRevealTimeoutRef = useRef(null);

    const bookmarksContainerRef = useRef(null);
    const themePickerContainerRef = useRef(null);
    const bookmarkItemRefs = useRef({});
    const [bookmarksList, setBookmarksList] = useState([]);
    const [lastClickedBookmarkKey, setLastClickedBookmarkKey] = useState(null);
    const [isBookmarkHighlighted, setIsBookmarkHighlighted] = useState(false);

    const [bookmarkFilter, setBookmarkFilter] = useState('');
    const isImportSummaryOpenRef = useRef(!!importDialog.open);
    const canceledMessageRef = useRef(translationApplication?.backup_importCanceled || "Import canceled");

    const updateBookmark = useCallback((key, val) => {
        Bookmarks.set(key, val);
        updateBookmarksList();
    }, []);

    const updateBookmarksList = () => {
        const allBookmarks = Bookmarks.all();
        setBookmarksList(Object.entries(allBookmarks));
    };

    useEffect(() => {
        isImportSummaryOpenRef.current = !!importDialog.open;
    }, [importDialog.open]);

    useEffect(() => {
        canceledMessageRef.current = translationApplication?.backup_importCanceled || "Import canceled";
    }, [translationApplication]);

    useEffect(() => {
        return () => {
            if (isImportSummaryOpenRef.current) {
                toast.error(canceledMessageRef.current, { duration: 7000 });
            }
        };
    }, []);

    useEffect(() => {
        updateBookmarksList();

        const handleStorageEvent = (event) => {
            if (event.key === 'bookmarks') {
                updateBookmarksList();
            }
        };

        window.addEventListener('storage', handleStorageEvent);

        return () => {
            window.removeEventListener('storage', handleStorageEvent);
        };
    }, []);

    // Load last clicked bookmark on initial render
    useEffect(() => {
        const savedBookmarkKey = sessionStorage.getItem('qurantft-lcb');
        if (savedBookmarkKey) {
            setLastClickedBookmarkKey(savedBookmarkKey);
            setIsBookmarkHighlighted(true);
        }
    }, []);

    useEffect(() => {
        persistSet("qurantft-jump-so", order);
    }, [order]);

    useEffect(() => {
        let cancelled = false;

        const loadPlatformVersion = async () => {
            if (!isNative()) {
                return;
            }

            const platformId = which();
            if (platformId !== 'android' && platformId !== 'ios') {
                return;
            }

            try {
                const info = await CapacitorApp.getInfo();
                const version = String(info?.version || '').trim();
                const build = String(info?.build || '').trim();
                if (!version && !build) {
                    return;
                }

                const versionLabel = `${version || '-'}${build ? ` (${build})` : ''}`;
                if (!cancelled) {
                    setPlatformVersionLabel(versionLabel);
                }
            } catch (_error) {
                // Silently ignore version badge failures.
            }
        };

        void loadPlatformVersion();

        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        return () => {
            if (randomRevealTimeoutRef.current) {
                clearTimeout(randomRevealTimeoutRef.current);
            }
        };
    }, []);

    useEffect(() => {
        if (showBookmarks && bookmarksContainerRef.current && lastClickedBookmarkKey && bookmarkItemRefs.current[lastClickedBookmarkKey]) {
            bookmarkItemRefs.current[lastClickedBookmarkKey].scrollIntoView({
                behavior: 'smooth',
                block: 'center',
            });
            const highlightTimer = setTimeout(() => {
                setIsBookmarkHighlighted(false);
                setLastClickedBookmarkKey(null);
                sessionStorage.removeItem('qurantft-lcb');
            }, 3800);
            return () => clearTimeout(highlightTimer);
        }
    }, [lastClickedBookmarkKey, bookmarksContainerRef, showBookmarks]);

    useEffect(() => {
        if (!showBookmarks) {
            setBmSettingsVisible(false);
            setBookmarkFilter('');
        }
    }, [showBookmarks]);

    useEffect(() => {
        if (!showThemes) {
            return undefined;
        }

        const timerId = window.setTimeout(() => {
            const container = themePickerContainerRef.current;
            if (!container) return;
            const selectedThemeCard = container.querySelector('[data-selected-theme="true"]');
            if (!selectedThemeCard) return;
            selectedThemeCard.scrollIntoView({
                behavior: 'smooth',
                block: 'nearest',
                inline: 'nearest',
            });
        }, 220);

        return () => window.clearTimeout(timerId);
    }, [showThemes, theme]);

    const filteredBookmarks = Array.isArray(bookmarksList)
        ? bookmarksList.filter(
            ([, val]) =>
                typeof val === 'string' &&
                val.toLowerCase().includes(bookmarkFilter.trim().toLowerCase())
        )
        : [];

    // Compute suraNameMap using useMemo
    const suraNameMap = useMemo(() => {
        const themap = {};
        if (suraNames) {
            Object.entries(suraNames).forEach(([key, value]) => {
                if (key > 0) {
                    const vals = value.split('.').filter((e) => e.trim());
                    if (vals.length > 5) {
                        themap[key] = `${vals[1].trim()}.${vals[2]}. (${vals[3].trim()})`;
                    } else {
                        themap[key] = `${vals[1].trim()} (${vals[2].trim()})`;
                    }
                }
            });
        }
        return themap;
    }, [suraNames]);

    const calculateOriginalPage = (pageno) => {
        if (isNaN(pageno)) {
            return '?';
        } else {
            pageno = parseInt(pageno, 10);
            if (pageno <= 22) {
                return toRoman(pageno);
            }
            if (pageno === 1) {
                return toRoman(2);
            }
            if (pageno > 22) {
                return pageno - 22;
            }
            return '?';
        }

    };

    const extractKey = (text) => {
        const match = text.match(/\(([^)]+)\)/);
        let extracted = match ? match[1] : text;

        if (direction === 'rtl') {
            // For RTL, if the extracted text starts with Arabic "AL" (i.e. "ال"),
            // remove the first two characters.
            if (extracted.startsWith("ال")) {
                extracted = extracted.slice(2);
            }
        } else {
            // For non-RTL (LTR), if the extracted text has a "-" as the third character,
            // remove the first three characters.
            if (isTamil(lang)) {
                extracted = stripTamilArticle(extracted);
            } else if (extracted.length >= 3 && extracted[2] === '-') {
                extracted = extracted.slice(3);
            }
        }

        return extracted;
    };

    const getSortedEntries = () => {
        const entries = Object.entries(suraNameMap);
        if (order === 'alphabetical') {
            entries.sort((a, b) => extractKey(a[1]).localeCompare(extractKey(b[1]), lang));
        } else if (order === 'chronological' && chronologicalOrder.length > 0) {
            entries.sort(
                (a, b) => chronologicalOrder.indexOf(a[0]) - chronologicalOrder.indexOf(b[0])
            );
        }
        return entries;
    };

    const buildAlphabeticalDisplayText = (sura, sname) => {
        const match = sname.match(/\(([^)]+)\)/);
        if (match) {
            const parenContent = match[1];
            const remainingName = sname.replace(match[0], '').trim();
            return `${parenContent}\t-\t${remainingName}\t-\t${sura}\t`;
        }
        return `${sura}\t${sname}`;
    };

    const buildNormalDisplayText = (sura, sname) => {
        return direction === 'rtl'
            ? (isMobile ? `${sname}\t${sura}` : `${sura}\t${sname}`)
            : `${sura}\t${sname}`;
    };

    const buildChronologicalDisplayText = (sura, sname) => {
        const index = chronologicalOrder.indexOf(sura);
        const orderNo = index === -1 ? '?' : index + 1;
        // Format: "(order no). (sura name) (sura number)"
        return `${orderNo}. ${sname} ${sura}`;
    };

    // Compute other derived data using useMemo
    const { pageTitles, versesInSuras, pageForSuraVerse, surasInPagesMap } = useMemo(() => {
        const surasInPagesMap = {};
        const versesInSurasMap = {};
        const pageForSuraVerseMap = {};
        const newPageTitles = {};

        Object.entries(quran).forEach(([page, data]) => {
            surasInPagesMap[page] = Object.keys(data.sura);
            data.page.forEach((info) => {
                if (info.includes(':')) {
                    newPageTitles[page] = info.split('&');
                }
            });

            Object.entries(data.sura).forEach(([sura, suraData]) => {
                versesInSurasMap[sura] = versesInSurasMap[sura] || [];
                pageForSuraVerseMap[sura] = pageForSuraVerseMap[sura] || {};

                Object.keys(suraData.verses).forEach((verse) => {
                    if (!versesInSurasMap[sura].includes(verse)) {
                        const hasTitle = parseInt(verse) !== 1 ? suraData.titles[verse] ? suraData.titles[verse] : null : null;
                        versesInSurasMap[sura].push([verse, hasTitle]);
                    }
                    pageForSuraVerseMap[sura][verse] = page;
                });
            });
        });

        return {
            pageTitles: newPageTitles,
            versesInSuras: versesInSurasMap,
            pageForSuraVerse: pageForSuraVerseMap,
            surasInPagesMap,
        };
    }, [quran]);

    // Initialize suraNumber and verseNumber based on currentPage
    useEffect(() => {
        setSelectedPage(currentPage);

        if (surasInPagesMap[currentPage] && pageForSuraVerse) {
            const initialSura = surasInPagesMap[currentPage][0];
            setSuraNumber(initialSura);

            const versesForSura = pageForSuraVerse[initialSura];
            for (const [verseKey, pageValue] of Object.entries(versesForSura)) {
                if (parseInt(pageValue) === parseInt(currentPage)) {
                    setVerseNumber(verseKey);
                    break;
                }
            }
        }
    }, [currentPage, surasInPagesMap, pageForSuraVerse]);

    const shuffleSuraVerse = useCallback(() => {
        const randomVerse = getRandom();
        let verseIndex = randomVerse;
        let ns = 0;
        let nv = 0;
        for (const s of Object.keys(versesInSuras)) {
            if (verseIndex - versesInSuras[s].length <= 0) {
                ns = parseInt(s, 10);
                nv = verseIndex;
                break;
            } else {
                verseIndex -= versesInSuras[s].length;
            }
        }

        if (randomRevealTimeoutRef.current) {
            clearTimeout(randomRevealTimeoutRef.current);
            randomRevealTimeoutRef.current = null;
        }

        pendingRandomSelectionRef.current = {
            sura: ns.toString(),
            verse: nv.toString(),
            page: pageForSuraVerse[ns]?.[nv] || null,
        };
        setIsShufflingSura(true);
        setIsShufflingVerse(false);
        setSuraNumber('0');
        setVerseNumber('0');
        setLightOpen(false);
    }, [versesInSuras, pageForSuraVerse]);

    const handleRandomSuraAnimationEnd = useCallback((event) => {
        if (event.target !== event.currentTarget || !isShufflingSura) {
            return;
        }

        const pendingSelection = pendingRandomSelectionRef.current;
        setIsShufflingSura(false);

        if (!pendingSelection) {
            return;
        }

        setSuraNumber(pendingSelection.sura);
        void triggerActionHaptic();

        randomRevealTimeoutRef.current = setTimeout(() => {
            setIsShufflingVerse(true);
            randomRevealTimeoutRef.current = null;
        }, RANDOM_VERSE_REVEAL_DELAY_MS);
    }, [isShufflingSura]);

    const handleRandomVerseAnimationEnd = useCallback((event) => {
        if (event.target !== event.currentTarget || !isShufflingVerse) {
            return;
        }

        const pendingSelection = pendingRandomSelectionRef.current;
        setIsShufflingVerse(false);

        if (!pendingSelection) {
            return;
        }

        setVerseNumber(pendingSelection.verse);

        if (pendingSelection.page) {
            setSelectedPage(pendingSelection.page);
        }

        setLightOpen(true);
        pendingRandomSelectionRef.current = null;
        void triggerActionHaptic();
    }, [isShufflingVerse]);

    const handleSuraChange = useCallback((e) => {
        const newSuraNumber = e.target.value;
        setSuraNumber(newSuraNumber);
        setVerseNumber('0');
        setLightOpen(false);
        setSuraSettingsOpen(false);
        const firstVerseOfSura = versesInSuras[newSuraNumber][0][0];
        if (firstVerseOfSura && pageForSuraVerse[newSuraNumber][firstVerseOfSura]) {
            setSelectedPage(pageForSuraVerse[newSuraNumber][firstVerseOfSura]);
        }
    }, [versesInSuras, pageForSuraVerse]);

    const handleVerseChange = useCallback((e) => {
        setLightOpen(true);
        const newVerseNumber = e.target.value;
        setVerseNumber(newVerseNumber);

        if (pageForSuraVerse[suraNumber] && pageForSuraVerse[suraNumber][newVerseNumber]) {
            setSelectedPage(pageForSuraVerse[suraNumber][newVerseNumber]);
        }
    }, [suraNumber, pageForSuraVerse]);

    const handleSubmit = useCallback(() => {
        onConfirm(selectedPage, suraNumber, verseNumber ? verseNumber !== '0' ? verseNumber : '1' : '1');
        onClose();
    }, [onConfirm, onClose, selectedPage, suraNumber, verseNumber]);

    const handleMarkJump = useCallback(
        (key) => {
            const [sno, vno] = key.trim().split(':');
            if (pageForSuraVerse[sno] && pageForSuraVerse[sno][vno]) {
                onConfirm(pageForSuraVerse[sno][vno], sno, vno);
            }
            setLastClickedBookmarkKey(key);
            sessionStorage.setItem('qurantft-lcb', key);
            setShowBookmarks(false);
            onClose();
        },
        [pageForSuraVerse, onConfirm, onClose]
    );

    const goIntro = useCallback(() => {
        onConfirm('13');
        onClose();
    }, [onConfirm, onClose]);

    const goApps = useCallback(() => {
        onConfirm('396');
        onClose();
    }, [onConfirm, onClose]);

    const toggleThemeView = useCallback(() => {
        if (!showThemes) {
            setShowBookmarks(false);
        }
        setShowThemes((prev) => !prev);
    }, [showThemes]);

    const toggleBookmark = useCallback(() => {
        if (!showBookmarks) {
            setShowThemes(false);
            updateBookmarksList();
        }
        setShowBookmarks((prev) => !prev);
    }, [showBookmarks]);

    const clearBookmarkHighlight = useCallback(() => {
        setIsBookmarkHighlighted(false);
        setLastClickedBookmarkKey(null);
        sessionStorage.removeItem('qurantft-lcb');
    }, []);

    const handleBookmarkEditOpen = useCallback((key) => {
        setEditingKey(key);
        if (lastClickedBookmarkKey === key && isBookmarkHighlighted) {
            clearBookmarkHighlight();
        }
    }, [clearBookmarkHighlight, isBookmarkHighlighted, lastClickedBookmarkKey]);

    const handleAutoHyphenationChange = useCallback((nextValue) => {
        if (typeof onAutoHyphenationChange === 'function') {
            onAutoHyphenationChange(Boolean(nextValue));
        }
    }, [onAutoHyphenationChange]);

    const handleLanguageChange = useCallback((e) => {
        if (isDidYouMeanBuildBusy) {
            return;
        }

        setLang(e.target.value);
        onChangeLanguage(e.target.value);

        if (!isMagnifyVisited) {
            onClose();
        }
    }, [onChangeLanguage, onClose, isMagnifyVisited, isDidYouMeanBuildBusy]);

    const handleSuraSelectClick = () => {
        if (selectAboveButton) {
            setSuraSettingsOpen(false);
            setSuraSettingsOpenningProgress(0);
        } else if (canShowSelectPicker) {
            suraSelectRef.current?.showPicker();
        } else {
            suraTapPendingRef.current = true;
        }
    };

    // Without showPicker() the select is focused from the click that ends the tap, not from the tap
    // itself: iOS sends mouse events after the touch, and the first of them takes a focus given any
    // earlier away again before the picker can show.
    const handleSuraButtonClick = () => {
        if (!suraTapPendingRef.current) {
            return;
        }
        suraTapPendingRef.current = false;
        suraSelectRef.current?.focus();
    };

    const longPressCancelled = () => {
        const duration = 285;
        const startTime = Date.now();
        const initialProgress = suraSettingsOpenningProgress;

        const animate = () => {
            const elapsed = Date.now() - startTime;
            const progress = Math.max(initialProgress * (1 - elapsed / duration), 0);
            setSuraSettingsOpenningProgress(progress);
            if (elapsed < duration) {
                requestAnimationFrame(animate);
            } else {
                setSuraSettingsOpenningProgress(0);
                setSuraSettingsOpen(false);
            }
        };

        requestAnimationFrame(animate);
    };

    const handleTimerUpdate = (progress, elapsed) => {
        if (elapsed >= 285) {
            setSuraSettingsOpen((wasOpen) => {
                if (!wasOpen) {
                    void triggerActionHaptic();
                }
                return true;
            });
            setSuraSettingsOpenningProgress(progress);
        }
    };

    const onExportBookmarks = useCallback(async () => {
        try {
            setBackupBusy(true);
            await Bookmarks.exportToUserFile({
                shareTitle: translationApplication?.backup_shareTitle || 'Bookmarks backup',
                shareText: translationApplication?.backup_shareText || 'Save this backup as JSON',
                shareDialogTitle: translationApplication?.backup_shareDialogTitle || 'Share backup',
                fileBaseName: translationApplication?.backup_fileBaseName || 'bookmarks',
            });
            toast.success(translationApplication?.backup_exportDone || 'Exported the backup');
        } catch (e) {
            console.error(e);
            toast.error(translationApplication?.backup_exportFailed || 'Export failed', { duration: 7000 });
        } finally {
            setBackupBusy(false);
        }
    }, [translationApplication]);

    const pickBackupFile = useCallback(async () => {
        if (window.showOpenFilePicker) {
            try {
                const [handle] = await window.showOpenFilePicker({
                    multiple: false,
                    excludeAcceptAllOption: true,
                    types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }],
                });
                return await handle.getFile();
            } catch (err) {
                if (err?.name === 'AbortError') {
                    toast.error(canceledMessageRef.current, { duration: 7000 });
                } else {
                    toast.error(translationApplication?.backup_importFailed || 'Import failed', { duration: 7000 });
                    console.error(err);
                }
                return null;
            }
        }

        // Fallback: use the hidden input & a one-off change listener
        return new Promise((resolve) => {
            const input = fileInputRef.current;
            if (!input) return resolve(null);

            const onChange = (e) => {
                input.removeEventListener('change', onChange);
                const f = e.target.files?.[0] || null;
                e.target.value = ''; // allow choosing the same file again
                resolve(f);
            };

            input.addEventListener('change', onChange, { once: true });
            input.click();
        });
    }, [translationApplication]);

    const onClickImport = useCallback(async () => {
        if (backupBusy) return;

        const file = await pickBackupFile();
        if (!file) return; // cancel handled above for FS Access API; fallback: silent

        selectedImportFileRef.current = file;
        try {
            const preview = await Bookmarks.previewImportFile(file);
            if (!preview?.ok) {
                toast.error(preview?.error || translationApplication?.backup_invalidFile || 'Invalid backup file', { duration: 7000 });
                return;
            }
            setImportDialog({ open: true, stats: preview.stats });
        } catch (e) {
            console.error(e);
            toast.error(translationApplication?.backup_readError || 'Could not read the file', { duration: 7000 });
        }
    }, [backupBusy, pickBackupFile, translationApplication]);

    const confirmImport = useCallback(async () => {
        const file = selectedImportFileRef.current;
        if (!file) return;

        setBackupBusy(true);
        try {
            const res = await Bookmarks.importFromUserFile(file);
            if (!res?.ok) {
                toast.error(translationApplication?.backup_importFailed || 'Import failed', { duration: 7000 });
                return;
            }

            updateBookmarksList();
            setBmSettingsVisible(false)
            toast.success(translationApplication?.backup_importDone || 'Import completed', { duration: 7000 });

        } catch (err) {
            console.error(err);
            toast.error(translationApplication?.backup_importFailed || 'Import failed', { duration: 7000 });
        } finally {
            setImportDialog({ open: false, stats: null });
            selectedImportFileRef.current = null;
            setBackupBusy(false);
        }
    }, [translationApplication, setBmSettingsVisible]);

    // --- Cancel dialog ---
    const cancelImportDialog = useCallback(() => {
        setImportDialog({ open: false, stats: null });
        toast.error(canceledMessageRef.current, { duration: 7000 });
        selectedImportFileRef.current = null;
    }, []);

    return (
        <div className={`w-screen h-full fixed left-0 top-0 inset-0 z-50 outline-none focus:outline-none `} id="jump-screen">
            {/* jump-layout (index.css) places the panel above the language picker. */}
            <div className={` w-full h-full backdrop-blur-xl jump-layout `}>
                <div
                    onClick={onClose}
                    className={`absolute inset-0`}>
                </div>
                <div className={`jump-safe-top`}></div>
                {platformVersionLabel && (
                    <div
                        className={`fixed top-1 z-20 text-[10px] md:text-xs tracking-wide ${theme === 'leaf' ? colors[theme]["text"]["on-deep-soft"] : `${colors[theme]["text"]["bottom"]} opacity-60`}`}
                        style={{ paddingTop: 'var(--app-safe-top)', right: 'calc(var(--app-safe-right) + 0.5rem)' }}
                    >
                        {platformVersionLabel}
                    </div>
                )}
                <div className={`w-full md:w-2/3 lg:w-1/2 2xl:w-1/3 relative jump-picker justify-self-center mb-12 md:mb-16 flex justify-center `}
                    style={{ paddingBottom: 'var(--app-safe-bottom)' }}>
                    <div className="relative w-full m-2">
                        <select
                            id="languagepicker"
                            name="langpick"
                            onChange={handleLanguageChange}
                            value={languagePickerValue}
                            disabled={isDidYouMeanBuildBusy}
                            className={`w-full text-center rounded px-4 py-2 border border-neutral-400/40 text-lg brightness-80 bg-neutral-500/30 ${colors[theme]["text"]["bottom"]} focus:outline-none focus:ring-2 focus:border-sky-500 focus:ring-sky-500 transition-opacity duration-150 ${isDidYouMeanBuildBusy ? 'opacity-70 cursor-not-allowed' : ''}`}>
                            {isDidYouMeanBuildBusy && (
                                <option value={LOADING_LANGUAGE_OPTION_VALUE} className={languageOptionColors}>
                                    {translationApplication?.loading || 'Loading...'}
                                </option>
                            )}
                            {Object.keys(languages).map((key) => {
                                if (key && languages[key]["comp"] >= languageDisabilityThreshold) {
                                    return (
                                        <option dir={languages[key]["dir"]} key={key} value={key} className={languageOptionColors}>
                                            {languages[key]["name"]}
                                        </option>
                                    );
                                }
                                return null;
                            })}
                        </select>
                    </div>
                </div>
                {/* The panel stays in the middle of the screen and moves aside only as far as it must to keep to the
                    safe area, so on iPhone Duo's outer display it stands beside the camera island while the wider
                    inner display leaves it centred. 50vw - 50% is the room on either side of the centred panel. Its
                    transform also holds the overlays fixed inside it to the panel. */}
                <div className={` w-full md:w-2/3 lg:w-1/2 2xl:w-1/3 px-2 flex flex-col jump-panel justify-self-center `}
                    style={{
                        maxWidth: 'calc(100% - var(--app-safe-left) - var(--app-safe-right))',
                        transform: 'translateX(max(calc(var(--app-safe-left) - (50vw - 50%)), min(0px, calc(50vw - 50% - var(--app-safe-right)))))',
                    }}>
                    <div className={`shadow-[rgba(125,211,252,0.4)_0px_2px_10px_10px] flex flex-col items-center justify-center ${colors[theme]["surface"]["base"]} rounded  w-full `}>
                        {/* The theme view takes the height of the search and bookmarks row while it is open. */}
                        <div className={`w-full pt-2 ${showThemes ? 'hidden' : ''}`}>
                            <div className={`w-full flex space-x-2 px-2`}>
                                {showBookmarks ?
                                    (
                                        <div className={`w-3/4 flex pl-0.5 space-x-2`}>
                                            <div className={`flex w-full items-center justify-center space-x-2 pl-1 pr-2 ${colors[theme]["text"]["on-deep-soft"]}`}>
                                                <input
                                                    type="text"
                                                    dir={direction}
                                                    value={bookmarkFilter}
                                                    disabled={bmSettingsVisible}
                                                    onChange={e => setBookmarkFilter(e.target.value)}
                                                    placeholder={translationApplication.search + `...`}
                                                    className={`w-full p-2.5 transition-opacity ease-linear duration-150 ${bmSettingsVisible ? " opacity-0" : ` opacity-100`} rounded ${colors[theme]["surface"]["base"]} ${colors[theme]["text"]["on-deep"]} ring-1 ${colors[theme]["theme-mode"] === 'light' ? `ring-black/20` : `ring-white/20`} focus:outline-none focus:ring-2 ${colors[theme]["effect"]["focus-ring"]} ${colors[theme]["effect"]["focus-text"]}`}
                                                />

                                            </div>

                                            <div className={`flex flex-col items-center justify-center px-3.5 `}>
                                                <button
                                                    className={`flex items-center justify-center transition-all duration-300 ease-linear ${bmSettingsVisible ? " -rotate-180 brightness-100 opacity-100" : ` rotate-0 brightness-50 opacity-70`} ${bmSettingsVisible ? colors[theme]["accent"]["on-deep"] : colors[theme]["text"]["on-deep-soft"]}`}
                                                    onClick={() => setBmSettingsVisible(!bmSettingsVisible)}
                                                >
                                                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={`w-11 h-11 `}>
                                                        <path strokeLinecap="round" strokeLinejoin="round" d="M10.343 3.94c.09-.542.56-.94 1.11-.94h1.093c.55 0 1.02.398 1.11.94l.149.894c.07.424.384.764.78.93.398.164.855.142 1.205-.108l.737-.527a1.125 1.125 0 0 1 1.45.12l.773.774c.39.389.44 1.002.12 1.45l-.527.737c-.25.35-.272.806-.107 1.204.165.397.505.71.93.78l.893.15c.543.09.94.559.94 1.109v1.094c0 .55-.397 1.02-.94 1.11l-.894.149c-.424.07-.764.383-.929.78-.165.398-.143.854.107 1.204l.527.738c.32.447.269 1.06-.12 1.45l-.774.773a1.125 1.125 0 0 1-1.449.12l-.738-.527c-.35-.25-.806-.272-1.203-.107-.398.165-.71.505-.781.929l-.149.894c-.09.542-.56.94-1.11.94h-1.094c-.55 0-1.019-.398-1.11-.94l-.148-.894c-.071-.424-.384-.764-.781-.93-.398-.164-.854-.142-1.204.108l-.738.527c-.447.32-1.06.269-1.45-.12l-.773-.774a1.125 1.125 0 0 1-.12-1.45l.527-.737c.25-.35.272-.806.108-1.204-.165-.397-.506-.71-.93-.78l-.894-.15c-.542-.09-.94-.56-.94-1.109v-1.094c0-.55.398-1.02.94-1.11l.894-.149c.424-.07.765-.383.93-.78.165-.398.143-.854-.108-1.204l-.526-.738a1.125 1.125 0 0 1 .12-1.45l.773-.773a1.125 1.125 0 0 1 1.45-.12l.737.527c.35.25.807.272 1.204.107.397-.165.71-.505.78-.929l.15-.894Z" />
                                                        <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
                                                    </svg>

                                                </button>

                                            </div>

                                        </div>
                                    ) : (
                                        <div
                                            onClick={onMagnify}
                                            dir={direction}
                                            className={`w-3/4 flex justify-center ${colors[theme]["text"]["top"]} rounded p-2 ${colors[theme]["surface"]["top"]} cursor-pointer`}>
                                            <button className={`flex justify-center`} >
                                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={`w-14 h-14`}>
                                                    <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
                                                </svg>
                                            </button>
                                            <div className={`flex items-center ml-3 font-semibold ${colors[theme]["accent"]["top"]} text-xl`}>
                                                {translationApplication.search}<span className={`${colors[theme]["text"]["top"]}`}>{"..."}</span>
                                            </div>
                                        </div>
                                    )}
                                <button
                                    onClick={toggleBookmark}
                                    className={`flex flex-col w-1/3 items-center justify-between pt-2 rounded ${colors[theme]["text"]["top"]} ${colors[theme]["surface"]["top"]}`}>
                                    <div className={`flex justify-center`}>
                                        {showBookmarks ? (
                                            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className={`w-11 h-11`}>
                                                <path fillRule="evenodd" d="M6 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3V6a3 3 0 0 0-3-3H6Zm1.5 1.5a.75.75 0 0 0-.75.75V16.5a.75.75 0 0 0 1.085.67L12 15.089l4.165 2.083a.75.75 0 0 0 1.085-.671V5.25a.75.75 0 0 0-.75-.75h-9Z" clipRule="evenodd" />
                                            </svg>
                                        ) : (
                                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={`w-11 h-11`}>
                                                <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 3.75V16.5L12 14.25 7.5 16.5V3.75m9 0H18A2.25 2.25 0 0 1 20.25 6v12A2.25 2.25 0 0 1 18 20.25H6A2.25 2.25 0 0 1 3.75 18V6A2.25 2.25 0 0 1 6 3.75h1.5m9 0h-9" />
                                            </svg>

                                        )}
                                    </div>
                                    <div className={`flex ${colors[theme]["text"]["bottom"]} text-sm items-center justify-center pb-2`}>
                                        {translationApplication?.bookmark}
                                    </div>
                                </button>
                            </div>
                        </div>
                        <div className={`w-full`}>
                            {showBookmarks ?
                                (
                                    <div
                                        ref={bookmarksContainerRef}
                                        className={`md:h-80 lg:h-96 h-72 m-2 px-1 py-1 text-base rounded ${colors[theme]["surface"]["relation"]} overscroll-contain overflow-y-auto overflow-x-hidden`}>
                                        {filteredBookmarks.map(([key, val]) => (
                                            <div key={key}
                                                ref={(el) => (bookmarkItemRefs.current[key] = el)}
                                                className={`bookmark-entry flex py-1 space-x-1 mb-1.5 border-b ${lastClickedBookmarkKey === key && isBookmarkHighlighted
                                                    ? `${colors[theme]["accent"]["border"]} animate-pulse`
                                                    : `${colors[theme]["border"]["soft"]}`}`}>
                                                <div className={`w-full ${colors[theme]["text"]["on-deep-soft"]} flex items-center justify-center`}>
                                                    <InlineExpandableTextareaTW
                                                        value={Bookmarks.format(val)}
                                                        dir={direction}
                                                        theme={theme}
                                                        colors={colors}
                                                        collapsedHeights="h-11"
                                                        expandedHeights="h-64 md:h-72 lg:h-80"
                                                        isOpen={editingKey === key}
                                                        onOpen={() => handleBookmarkEditOpen(key)}
                                                        onClose={() => setEditingKey(null)}
                                                        onSave={(text) => updateBookmark(key, text)}
                                                    />
                                                </div>
                                                <div
                                                    onClick={() => handleMarkJump(key)}
                                                    className={`w-24 self-start text-lg rounded px-2 ${colors[theme]["surface"]["bottom"]} py-2 shadow-lg text-sky-500 flex items-center justify-center`}>
                                                    {key}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                ) : showThemes ? (
                                    <div className={`m-2`}>
                                        <div className={`flex items-center h-full w-full space-x-2 `}>
                                            <div className={`flex flex-col justify-center ${colors[theme]["surface"]["middle"]} rounded h-full w-full pl-2 py-2`}>
                                                <div ref={themePickerContainerRef} className="max-h-[177px] md:max-h-[208px] overflow-y-auto overscroll-contain pr-2">
                                                    <ColorPicker
                                                        theme={theme}
                                                        colors={colors}
                                                        onChangeColor={onChangeColor} />
                                                </div>
                                            </div>
                                            <div className={`flex flex-col ${colors[theme]["surface"]["middle"]} rounded h-48 md:h-[216px] w-1/6 p-2`}>
                                                <div className="h-full flex flex-col justify-end md:pt-2">
                                                    <FontPicker
                                                        theme={theme}
                                                        colors={colors}
                                                        font={font}
                                                        compact={true}
                                                        onChangeFont={onChangeFont} />
                                                </div>
                                            </div>
                                        </div>
                                        <div className="w-full mt-2 h-16">
                                            <FontSizePicker
                                                theme={theme}
                                                colors={colors}
                                                lang={lang}
                                                font={font}
                                                offset={readingSizeOffset}
                                                onChange={onChangeReadingSize} />
                                        </div>
                                        {showAutoHyphenationOption && (
                                            <div className={`w-full flex items-center mt-2 rounded ${colors[theme]["surface"]["middle"]} px-2 py-1 h-16`}>
                                                <label
                                                    dir={direction}
                                                    className={`flex w-full items-center justify-between md:justify-end cursor-pointer md:space-x-3 space-x-1`}>
                                                    <span className={`${autoHyphenationEnabled ? colors[theme]["text"]["top"] : `${colors[theme]["text"]["bottom"]} brightness-75`}`}>
                                                        <span className="text-lg md:text-xl lg:text-2xl">
                                                            {translationApplication?.autoHyphenation || 'Auto Hyphenation'}
                                                        </span>
                                                    </span>

                                                    <div>
                                                        <label className='flex cursor-pointer select-none items-center'>
                                                            <div className='relative'>
                                                                <input
                                                                    type='checkbox'
                                                                    checked={autoHyphenationEnabled}
                                                                    onChange={(e) => handleAutoHyphenationChange(e.target.checked)}
                                                                    className='sr-only'
                                                                />
                                                                <div className={`box block h-8 w-14 rounded-full ${autoHyphenationEnabled ? colors[theme]["surface"]["top"] : colors[theme]["surface"]["base"]}`}></div>
                                                                <div className={`absolute left-1 top-1 flex h-6 w-6 items-center justify-center rounded-full ${autoHyphenationEnabled ? colors[theme]["accent"]["fill"] : colors[theme]["surface"]["bottom"]} transition ${autoHyphenationEnabled ? 'translate-x-full' : ''}`}></div>
                                                            </div>
                                                        </label>
                                                    </div>
                                                </label>
                                            </div>
                                        )}
                                    </div>
                                ) :
                                    (
                                        <div>
                                            <div className={` w-full flex space-x-2 mt-2`}>
                                                <div className={`relative w-full flex justify-end`}>
                                                    {selectAboveButton &&
                                                        <div
                                                            style={{ opacity: ((suraSettingsOpenningProgress * 1.0 / 5) + 0.05) }}
                                                            className={`z-40 w-1/3 absolute left-0 h-14 flex items-center justify-center ${colors[theme]["text"]["on-deep-soft"]}`}>
                                                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={`w-full h-full`}>
                                                                <path strokeLinecap="round" strokeLinejoin="round" d="M10.343 3.94c.09-.542.56-.94 1.11-.94h1.093c.55 0 1.02.398 1.11.94l.149.894c.07.424.384.764.78.93.398.164.855.142 1.205-.108l.737-.527a1.125 1.125 0 0 1 1.45.12l.773.774c.39.389.44 1.002.12 1.45l-.527.737c-.25.35-.272.806-.107 1.204.165.397.505.71.93.78l.893.15c.543.09.94.559.94 1.109v1.094c0 .55-.397 1.02-.94 1.11l-.894.149c-.424.07-.764.383-.929.78-.165.398-.143.854.107 1.204l.527.738c.32.447.269 1.06-.12 1.45l-.774.773a1.125 1.125 0 0 1-1.449.12l-.738-.527c-.35-.25-.806-.272-1.203-.107-.398.165-.71.505-.781.929l-.149.894c-.09.542-.56.94-1.11.94h-1.094c-.55 0-1.019-.398-1.11-.94l-.148-.894c-.071-.424-.384-.764-.781-.93-.398-.164-.854-.142-1.204.108l-.738.527c-.447.32-1.06.269-1.45-.12l-.773-.774a1.125 1.125 0 0 1-.12-1.45l.527-.737c.25-.35.272-.806.108-1.204-.165-.397-.506-.71-.93-.78l-.894-.15c-.542-.09-.94-.56-.94-1.109v-1.094c0-.55.398-1.02.94-1.11l.894-.149c.424-.07.765-.383.93-.78.165-.398.143-.854-.108-1.204l-.526-.738a1.125 1.125 0 0 1 .12-1.45l.773-.773a1.125 1.125 0 0 1 1.45-.12l.737.527c.35.25.807.272 1.204.107.397-.165.71-.505.78-.929l.15-.894Z" />
                                                                <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
                                                            </svg>
                                                        </div>
                                                    }
                                                    <div
                                                        style={isShufflingSura ? { animation: 'animate-scale 0.2s ease-in-out' } : {}}
                                                        onAnimationEnd={handleRandomSuraAnimationEnd}
                                                        onClick={handleSuraButtonClick}
                                                        className={`z-40 ${selectAboveButton ? `w-full absolute flex justify-end` : `w-2/3 absolute`} h-14 `}>
                                                        <LongPressable
                                                            onTap={() => { handleSuraSelectClick() }}
                                                            onLongPress={() => { suraTapPendingRef.current = false; setSuraSettingsOpenningProgress(1) }}
                                                            onTimerUpdate={handleTimerUpdate}
                                                            onCancel={longPressCancelled}>
                                                            <div className={`${selectAboveButton ? `w-2/3 absolute right-0 top-0` : `w-full`} h-full flex justify-center cursor-pointer text-center shadow-md rounded ${colors[theme]["text"]["top"]} ${colors[theme]["surface"]["middle"]} ${parseInt(suraNumber) !== 0 ? `text-3xl pt-2.5` : `text-2xl pt-3.5`}`}>
                                                                {parseInt(suraNumber) !== 0 ? suraNumber : translationApplication?.sura}
                                                            </div>
                                                            {parseInt(suraNumber) !== 0 && <div className={`text-xs absolute bottom-0.5 right-1 ${colors[theme]["text"]["bottom"]} brightness-75 z-50`}>{translationApplication?.sura}</div>}

                                                        </LongPressable>
                                                    </div>
                                                    <select
                                                        ref={suraSelectRef}
                                                        id="sura"
                                                        name="sura"
                                                        dir={isMobile ? `ltr` : direction}
                                                        onChange={handleSuraChange}
                                                        value={suraNumber}
                                                        className={`${selectAboveButton ? `z-50 ` : `z-30`} w-2/3 inset-0 opacity-0 text-3xl p-3 rounded ${colors[theme]["text"]["top"]} ${colors[theme]["surface"]["middle"]} focus:ring-2 focus:outline-none focus:ring-sky-500  `}>
                                                        <option key="0" value="0" disabled>
                                                            {(() => {
                                                                if (order === 'alphabetical') {
                                                                    return translationApplication?.sura + ` (${translationApplication?.tsoa})`;
                                                                } else if (order === 'chronological') {
                                                                    return translationApplication?.sura + ` (${translationApplication?.tsoc})`;
                                                                } else {
                                                                    return translationApplication?.sura;
                                                                }
                                                            })()}
                                                        </option>
                                                        {getSortedEntries().map(([sura, sname]) => {
                                                            const displayText =
                                                                order === "alphabetical"
                                                                    ? buildAlphabeticalDisplayText(sura, sname)
                                                                    : order === "chronological"
                                                                        ? buildChronologicalDisplayText(sura, sname)
                                                                        : buildNormalDisplayText(sura, sname);
                                                            return (
                                                                <option key={sura} value={sura}>
                                                                    {displayText}
                                                                </option>
                                                            );
                                                        })}
                                                    </select>
                                                </div>
                                                <div className={`relative w-1/3 flex items-center justify-center cursor-pointer ${colors[theme]["text"]["on-deep"]}`} onClick={shuffleSuraVerse} >
                                                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={`w-11 h-11 p-0.5`}>
                                                        <path strokeLinecap="round" strokeLinejoin="round" d="M3 7.5 7.5 3m0 0L12 7.5M7.5 3v13.5m13.5 0L16.5 21m0 0L12 16.5m4.5 4.5V7.5" />
                                                    </svg>
                                                </div>
                                                <div className={`relative w-full flex justify-start`}>
                                                    <div
                                                        style={isShufflingVerse ? { animation: 'animate-scale 0.2s ease-in-out' } : {}}
                                                        onAnimationEnd={handleRandomVerseAnimationEnd}
                                                        className={` w-2/3 h-14 absolute shadow-md rounded ${colors[theme]["text"]["top"]} ${colors[theme]["surface"]["middle"]}`}
                                                        onClick={() => document.getElementById('verse').click()}>
                                                        <div className={`w-full h-full flex justify-center cursor-pointer text-center ${parseInt(suraNumber) !== 0 ? `text-3xl pt-2.5` : `text-2xl pt-3.5`}`}>
                                                            {parseInt(verseNumber) !== 0 ? verseNumber : translationApplication?.verse}
                                                        </div>
                                                        {parseInt(verseNumber) !== 0 && <div className={`text-xs absolute bottom-0.5 left-1 ${colors[theme]["text"]["bottom"]} brightness-75`}>{translationApplication?.verse}</div>}
                                                    </div>
                                                    <select
                                                        id="verse"
                                                        name="verse"
                                                        dir={isMobile ? `ltr` : direction}
                                                        onChange={handleVerseChange}
                                                        value={verseNumber}
                                                        className={` inset-0 opacity-0 text-3xl w-3/4 p-3 rounded ${colors[theme]["text"]["top"]} ${colors[theme]["surface"]["middle"]} focus:ring-2 focus:outline-none focus:ring-sky-500`}>
                                                        <option key="0" value="0" disabled>{translationApplication?.verse}</option>
                                                        {suraNumber && versesInSuras[suraNumber] && versesInSuras[suraNumber].map(([verse, iftitle]) => {
                                                            const line = direction === 'rtl' ? (isMobile ? ((iftitle ? iftitle + `\t` : ``) + verse) : (verse + (iftitle ? `\t` + iftitle : ``))) : (verse + (iftitle ? `\t` + iftitle : ``));
                                                            return (
                                                                <option key={verse} value={verse}>{line}</option>
                                                            )
                                                        })}
                                                    </select>
                                                </div>
                                            </div>
                                            <div className={`w-full p-2 ${colors[theme]["text"]["on-deep"]} flex-1 `}>
                                                <div
                                                    dir={direction}
                                                    className={`w-full p-1`}>
                                                    <div className={`flex w-full ${colors?.[theme]?.["text"]?.["on-deep"] || ''} mb-1 text-sm justify-center items-center opacity-50`}>
                                                        {translationApplication?.page ?? ''} {selectedPage != null ? calculateOriginalPage(selectedPage) : ''}
                                                    </div>
                                                    {Array.isArray(pageTitles?.[selectedPage]) &&
                                                        pageTitles?.[selectedPage] && pageTitles[selectedPage].map((title, index) => {
                                                            // Use a regex to match the three groups: name, Latin pronunciation, and page info
                                                            const titleRegex = /^(.*?)\s+\((.*?)\)\s+(.*)$/;
                                                            const match = title.match(titleRegex);

                                                            // If the title matches the expected format, render the groups
                                                            if (match) {
                                                                const pageNum = parseInt(match[3]?.split(':')?.[0] ?? '', 10);
                                                                const suraNum = parseInt(suraNumber ?? '', 10);

                                                                const isMatchSelectedSura =
                                                                    Array.isArray(pageTitles[selectedPage]) &&
                                                                    pageTitles[selectedPage].length > 1 &&
                                                                    !isNaN(pageNum) &&
                                                                    !isNaN(suraNum) &&
                                                                    pageNum === suraNum;
                                                                return (
                                                                    <div key={index} className="flex justify-between w-full mt-1">
                                                                        <div className="w-full flex justify-between mr-0.5">
                                                                            <span className={`${direction === 'rtl' ? "text-right" : "text-left"} font-bold justify-self-center text-sky-500`}>{match[1]}</span>
                                                                            <span className={`${direction === 'rtl' ? 'text-left' : 'text-right'} text-nowrap ${isMatchSelectedSura ? (colors?.[theme]?.["accent"]?.["top"] || '') : ''}`}>{`(${match[2]})`}</span>
                                                                        </div>
                                                                        <span className={`${direction === 'rtl' ? "text-left" : "text-right"} w-5/12 text-nowrap`}>{adjustReference(match[3])}</span>
                                                                    </div>
                                                                );
                                                            } else {
                                                                // If the title doesn't match the expected format, split and render
                                                                const lastSpaceIndex = title.lastIndexOf(" ");
                                                                const namePart = title.substring(0, lastSpaceIndex);
                                                                const pageInfoPart = title.substring(lastSpaceIndex + 1);

                                                                const pageNum2 = parseInt(pageInfoPart.split(':')[0] ?? '', 10);
                                                                const suraNum2 = parseInt(suraNumber ?? '', 10);

                                                                const isSingleMatchSelectedSura =
                                                                    Array.isArray(pageTitles[selectedPage]) &&
                                                                    pageTitles[selectedPage].length > 1 &&
                                                                    !isNaN(pageNum2) &&
                                                                    !isNaN(suraNum2) &&
                                                                    pageNum2 === suraNum2;

                                                                return (
                                                                    <div key={index} className="flex justify-between w-full">
                                                                        <span className={`${direction === 'rtl' ? 'text-right' : 'text-left'} flex-1 font-bold ${isSingleMatchSelectedSura ? (colors?.[theme]?.["accent"]?.["top"] || '') : 'text-sky-500'}`}>{namePart}</span>
                                                                        <span className={`${direction === 'rtl' ? "text-left" : "text-right"} flex-1`}>{adjustReference(pageInfoPart)}</span>
                                                                    </div>
                                                                );
                                                            }
                                                        })
                                                    }
                                                </div>
                                            </div>
                                        </div>
                                    )
                            }
                        </div>
                        {!showBookmarks &&
                            <div className={`flex w-full justify-between ${isTamil(lang) ? 'items-stretch' : 'items-center'} ${colors[theme]["text"]["on-deep"]} space-x-2 px-2 pb-2 `}>
                                <button
                                    onClick={handleSubmit}
                                    className={`flex flex-col w-full ${isTamil(lang) ? 'min-w-0' : ''} items-center justify-between pt-1 rounded  transition-all delay-150 duration-700 ease-in-out ${lightOpen ? "bg-sky-500" : colors[theme]["surface"]["top"]}`}>
                                    <div className={`flex justify-center transition-all delay-150 duration-700 ${lightOpen ? "text-neutral-50" : colors[theme]["text"]["top"]}`} >
                                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={`w-12 h-12 transition-all delay-150 duration-600 ease-in-out ${lightOpen ? "opacity-0" : "opacity-100"}`}>
                                            <path strokeLinecap="round" strokeLinejoin="round" d="M12 6.042A8.967 8.967 0 0 0 6 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 0 1 6 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 0 1 6-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0 0 18 18a8.967 8.967 0 0 0-6 2.292m0-14.25v14.25" />
                                        </svg>
                                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className={`w-12 h-12 absolute transition-all ease-in-out duration-400 ${lightOpen ? "opacity-100" : "opacity-0"}`}>
                                            <path d="M11.25 4.533A9.707 9.707 0 0 0 6 3a9.735 9.735 0 0 0-3.25.555.75.75 0 0 0-.5.707v14.25a.75.75 0 0 0 1 .707A8.237 8.237 0 0 1 6 18.75c1.995 0 3.823.707 5.25 1.886V4.533ZM12.75 20.636A8.214 8.214 0 0 1 18 18.75c.966 0 1.89.166 2.75.47a.75.75 0 0 0 1-.708V4.262a.75.75 0 0 0-.5-.707A9.735 9.735 0 0 0 18 3a9.707 9.707 0 0 0-5.25 1.533v16.103Z" />
                                        </svg>
                                    </div>
                                    <JumpButtonLabel
                                        fitToWidth={isTamil(lang)}
                                        text={translationApplication?.open}
                                        className={`text-sm pb-1 transition-all delay-100 duration-700 ${lightOpen ? "text-neutral-50" : colors[theme]["text"]["bottom"]}`} />
                                </button>
                                <button
                                    onClick={goIntro}
                                    className={`flex flex-col w-full ${isTamil(lang) ? 'min-w-0' : ''} items-center justify-between pt-2 rounded  ${colors[theme]["surface"]["top"]}`}>
                                    <div className={`flex justify-center ${colors[theme]["text"]["top"]}`}>
                                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className={`w-12 h-12`}>
                                            <path fillRule="evenodd" d="M7.5 3.75A1.5 1.5 0 006 5.25v13.5a1.5 1.5 0 001.5 1.5h6a1.5 1.5 0 001.5-1.5V15a.75.75 0 011.5 0v3.75a3 3 0 01-3 3h-6a3 3 0 01-3-3V5.25a3 3 0 013-3h6a3 3 0 013 3V9A.75.75 0 0115 9V5.25a1.5 1.5 0 00-1.5-1.5h-6zm5.03 4.72a.75.75 0 010 1.06l-1.72 1.72h10.94a.75.75 0 010 1.5H10.81l1.72 1.72a.75.75 0 11-1.06 1.06l-3-3a.75.75 0 010-1.06l3-3a.75.75 0 011.06 0z" clipRule="evenodd" />
                                        </svg>
                                    </div>
                                    <JumpButtonLabel
                                        fitToWidth={isTamil(lang)}
                                        text={translationApplication?.intro}
                                        className={`${colors[theme]["text"]["bottom"]} text-xs pb-1`} />
                                </button>
                                <button
                                    onClick={goApps}
                                    className={`flex flex-col w-full ${isTamil(lang) ? 'min-w-0' : ''} items-center justify-between pt-2 rounded  ${colors[theme]["surface"]["top"]}`}>
                                    <div className={`flex justify-center ${colors[theme]["text"]["top"]}`} >
                                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className={`w-12 h-12`}>
                                            <path fillRule="evenodd" d="M7.5 3.75A1.5 1.5 0 006 5.25v13.5a1.5 1.5 0 001.5 1.5h6a1.5 1.5 0 001.5-1.5V15a.75.75 0 011.5 0v3.75a3 3 0 01-3 3h-6a3 3 0 01-3-3V5.25a3 3 0 013-3h6a3 3 0 013 3V9A.75.75 0 0115 9V5.25a1.5 1.5 0 00-1.5-1.5h-6zm10.72 4.72a.75.75 0 011.06 0l3 3a.75.75 0 010 1.06l-3 3a.75.75 0 11-1.06-1.06l1.72-1.72H9a.75.75 0 010-1.5h10.94l-1.72-1.72a.75.75 0 010-1.06z" clipRule="evenodd" />
                                        </svg>
                                    </div>
                                    <JumpButtonLabel
                                        fitToWidth={isTamil(lang)}
                                        text={translationApplication?.appendices}
                                        className={`${colors[theme]["text"]["bottom"]} text-xs pb-1`} />
                                </button>
                                <button
                                    onClick={toggleThemeView}
                                    className={`flex flex-col w-full ${isTamil(lang) ? 'min-w-0' : ''} items-center justify-between pt-1 rounded  ${colors[theme]["surface"]["top"]}`}>
                                    <div className={`flex justify-center ${colors[theme]["text"]["top"]}`} >
                                        {showThemes ?
                                            (<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className={`w-12 h-12`}>
                                                <path fillRule="evenodd" d="M2.25 4.125c0-1.036.84-1.875 1.875-1.875h5.25c1.036 0 1.875.84 1.875 1.875V17.25a4.5 4.5 0 1 1-9 0V4.125Zm4.5 14.25a1.125 1.125 0 1 0 0-2.25 1.125 1.125 0 0 0 0 2.25Z" clipRule="evenodd" />
                                                <path d="M10.719 21.75h9.156c1.036 0 1.875-.84 1.875-1.875v-5.25c0-1.036-.84-1.875-1.875-1.875h-.14l-8.742 8.743c-.09.089-.18.175-.274.257ZM12.738 17.625l6.474-6.474a1.875 1.875 0 0 0 0-2.651L15.5 4.787a1.875 1.875 0 0 0-2.651 0l-.1.099V17.25c0 .126-.003.251-.01.375Z" />
                                            </svg>
                                            ) :
                                            (<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={`w-12 h-12`}>
                                                <path strokeLinecap="round" strokeLinejoin="round" d="M4.098 19.902a3.75 3.75 0 0 0 5.304 0l6.401-6.402M6.75 21A3.75 3.75 0 0 1 3 17.25V4.125C3 3.504 3.504 3 4.125 3h5.25c.621 0 1.125.504 1.125 1.125v4.072M6.75 21a3.75 3.75 0 0 0 3.75-3.75V8.197M6.75 21h13.125c.621 0 1.125-.504 1.125-1.125v-5.25c0-.621-.504-1.125-1.125-1.125h-4.072M10.5 8.197l2.88-2.88c.438-.439 1.15-.439 1.59 0l3.712 3.713c.44.44.44 1.152 0 1.59l-2.879 2.88M6.75 17.25h.008v.008H6.75v-.008Z" />
                                            </svg>
                                            )}
                                    </div>
                                    <JumpButtonLabel
                                        fitToWidth={isTamil(lang)}
                                        text={translationApplication?.theme}
                                        className={`${colors[theme]["text"]["bottom"]} text-sm pb-1`} />
                                </button>
                            </div>
                        }
                        {isSuraSettingsOpen &&
                            <div className={`fixed top-2 bottom-2 left-4 right-4 z-20`}>
                                <div
                                    style={{ opacity: suraSettingsOpenningProgress }}
                                    className={`h-full w-full relative flex`}>

                                    <div
                                        onClick={() => { setSuraSettingsOpen(false); setSuraSettingsOpenningProgress(0); }}
                                        className={`absolute -left-0.5 -top-0.5 -bottom-0.5 -right-0.5 ${colors[theme]["surface"]["base"]} `}>
                                    </div>

                                    <div className={`w-full`}>
                                        <div
                                            onClick={() => { setSuraSettingsOpen(false); setSuraSettingsOpenningProgress(0); }}
                                            className={`absolute top-0 left-1/4 -translate-x-1/2 flex items-center  justify-center transition-all duration-300 ease-linear ${suraSettingsOpenningProgress < 0.57 ? " " : " rotate-180 "} ${suraSettingsOpenningProgress >= 0.57 ? colors[theme]["accent"]["on-deep"] : colors[theme]["text"]["on-deep-soft"]}`}>
                                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={`w-20 h-20`}>
                                                <path strokeLinecap="round" strokeLinejoin="round" d="M10.343 3.94c.09-.542.56-.94 1.11-.94h1.093c.55 0 1.02.398 1.11.94l.149.894c.07.424.384.764.78.93.398.164.855.142 1.205-.108l.737-.527a1.125 1.125 0 0 1 1.45.12l.773.774c.39.389.44 1.002.12 1.45l-.527.737c-.25.35-.272.806-.107 1.204.165.397.505.71.93.78l.893.15c.543.09.94.559.94 1.109v1.094c0 .55-.397 1.02-.94 1.11l-.894.149c-.424.07-.764.383-.929.78-.165.398-.143.854.107 1.204l.527.738c.32.447.269 1.06-.12 1.45l-.774.773a1.125 1.125 0 0 1-1.449.12l-.738-.527c-.35-.25-.806-.272-1.203-.107-.398.165-.71.505-.781.929l-.149.894c-.09.542-.56.94-1.11.94h-1.094c-.55 0-1.019-.398-1.11-.94l-.148-.894c-.071-.424-.384-.764-.781-.93-.398-.164-.854-.142-1.204.108l-.738.527c-.447.32-1.06.269-1.45-.12l-.773-.774a1.125 1.125 0 0 1-.12-1.45l.527-.737c.25-.35.272-.806.108-1.204-.165-.397-.506-.71-.93-.78l-.894-.15c-.542-.09-.94-.56-.94-1.109v-1.094c0-.55.398-1.02.94-1.11l.894-.149c.424-.07.765-.383.93-.78.165-.398.143-.854-.108-1.204l-.526-.738a1.125 1.125 0 0 1 .12-1.45l.773-.773a1.125 1.125 0 0 1 1.45-.12l.737.527c.35.25.807.272 1.204.107.397-.165.71-.505.78-.929l.15-.894Z" />
                                                <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
                                            </svg>
                                        </div>
                                    </div>

                                    <div className={`w-full h-full z-30`}>

                                        {suraSettingsOpenningProgress === 1 &&
                                            <div
                                                className={`${colors[theme]["surface"]["top"]} shadow-lg rounded p-1.5 md:p-2 h-full w-full flex justify-center flex-col`}
                                                style={{ animation: 'animate-scale 0.19s ease-in-out' }}>
                                                <div className={`p-3 text-xl md:text-2xl font-semibold text-center mb-3 ${colors[theme]["text"]["middle"]} text-nowrap`}>
                                                    {translationApplication?.thesuraorder}
                                                </div>
                                                <div className={`rounded w-full flex flex-col p-1.5 ${colors[theme]["surface"]["base"]}`}>
                                                    <div className={`flex flex-col text-base md:text-xl space-y-1`}>
                                                        <label dir={direction} className={`flex items-center justify-between md:justify-end pt-3.5 px-1 pb-2 cursor-pointer  ${direction === 'rtl' ? `` : `md:space-x-3 space-x-1`}`}>
                                                            <span className={`${order === 'quran' ? colors[theme]["text"]["on-deep"] : `${colors[theme]["text"]["on-deep-soft"]} brightness-75`}`}>{translationApplication?.quran}</span>

                                                            <div>
                                                                <label className='flex cursor-pointer select-none items-center'>
                                                                    <div className='relative'>
                                                                        <input
                                                                            type='checkbox'
                                                                            checked={order === 'quran'}
                                                                            onChange={() => { setOrder('quran') }}
                                                                            className='sr-only'
                                                                        />
                                                                        <div className={`box block h-8 w-14 rounded-full ${order === 'quran' ? colors[theme]["surface"]["top"] : colors[theme]["surface"]["bottom"]}`}></div>
                                                                        <div className={`absolute left-1 top-1 flex h-6 w-6 items-center justify-center rounded-full ${order === 'quran' ? colors[theme]["accent"]["fill"] : colors[theme]["surface"]["middle"]} transition ${order === 'quran' ? 'translate-x-full' : ''}`}></div>
                                                                    </div>
                                                                </label>
                                                            </div>
                                                        </label>
                                                        <div className={`border-b ${colors[theme]["border"]["soft"]} mt-2`} ></div>
                                                        <label dir={direction} className={`flex items-center justify-between md:justify-end pt-3.5 px-1 pb-2 cursor-pointer  ${direction === 'rtl' ? `` : `md:space-x-3 space-x-1`}`}>
                                                            <span className={`${order === 'chronological' ? colors[theme]["text"]["on-deep"] : `${colors[theme]["text"]["on-deep-soft"]} brightness-75`}`}>{translationApplication?.tsoc}</span>
                                                            <div>
                                                                <label className='flex cursor-pointer select-none items-center'>
                                                                    <div className='relative'>
                                                                        <input
                                                                            type='checkbox'
                                                                            checked={order === 'chronological'}
                                                                            onChange={() => { setOrder('chronological') }}
                                                                            className='sr-only'
                                                                        />
                                                                        <div className={`box block h-8 w-14 rounded-full ${order === 'chronological' ? colors[theme]["surface"]["top"] : colors[theme]["surface"]["bottom"]}`}></div>
                                                                        <div className={`absolute left-1 top-1 flex h-6 w-6 items-center justify-center rounded-full ${order === 'chronological' ? colors[theme]["accent"]["fill"] : colors[theme]["surface"]["middle"]} transition ${order === 'chronological' ? 'translate-x-full' : ''}`}></div>
                                                                    </div>
                                                                </label>
                                                            </div>
                                                        </label>
                                                        <div className={`border-b ${colors[theme]["border"]["soft"]} mt-2`} ></div>
                                                        <label dir={direction} className={`flex items-center justify-between md:justify-end pt-3.5 px-1 pb-2 cursor-pointer  ${direction === 'rtl' ? `` : `md:space-x-3 space-x-1`}`}>
                                                            <span className={`${order === 'alphabetical' ? colors[theme]["text"]["on-deep"] : `${colors[theme]["text"]["on-deep-soft"]} brightness-75`}`}>{translationApplication?.tsoa}</span>
                                                            <div>
                                                                <label className='flex cursor-pointer select-none items-center'>
                                                                    <div className='relative'>
                                                                        <input
                                                                            type='checkbox'
                                                                            checked={order === 'alphabetical'}
                                                                            onChange={() => { setOrder('alphabetical') }}
                                                                            className='sr-only'
                                                                        />
                                                                        <div className={`box block h-8 w-14 rounded-full ${order === 'alphabetical' ? colors[theme]["surface"]["top"] : colors[theme]["surface"]["bottom"]}`}></div>
                                                                        <div className={`absolute left-1 top-1 flex h-6 w-6 items-center justify-center rounded-full ${order === 'alphabetical' ? colors[theme]["accent"]["fill"] : colors[theme]["surface"]["middle"]} transition ${order === 'alphabetical' ? 'translate-x-full' : ''}`}></div>
                                                                    </div>
                                                                </label>
                                                            </div>
                                                        </label>
                                                    </div>
                                                </div>
                                            </div>
                                        }
                                    </div>
                                </div>
                            </div>
                        }
                        {bmSettingsVisible &&
                            <div className={`fixed bottom-2 left-3 right-3 z-10 md:h-80 lg:h-96 h-72`}>
                                <div className={`h-full w-full relative flex ${colors[theme]["surface"]["base"]}`}>
                                    <div className={`w-full h-full z-30`}>
                                        <div className={`p-2 h-full w-full flex flex-col`}>
                                            <div
                                                dir={direction}
                                                className={`text-center font-semibold mb-2 ${colors[theme]["text"]["on-deep"]}`}>
                                                {translationApplication?.options || 'Options'}
                                            </div>
                                            <div className={`flex flex-col w-full h-full justify-center items-center space-y-12 md:space-y-14 lg:space-y-16`}>
                                                <div className={`flex w-full justify-center items-center space-x-8 md:space-x-10 lg:space-x-12`}>
                                                    {bookmarksList?.length > 0 &&
                                                        <button
                                                            disabled={backupBusy}
                                                            onClick={onExportBookmarks}
                                                            className={`flex flex-col items-center justify-between rounded w-1/4 px-3 py-2 ${colors[theme]["text"]["top"]} ${colors[theme]["surface"]["top"]} disabled:opacity-60`}>
                                                            <div className={`flex items-center justify-center`}>
                                                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={`w-11 h-11`}>
                                                                    <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5" />
                                                                </svg>
                                                            </div>
                                                            <div
                                                                dir={direction}
                                                                className={`text-sm mt-1 ${colors[theme]["text"]["bottom"]} text-nowrap`}>
                                                                {translationApplication?.export || 'Export'}
                                                            </div>
                                                        </button>}
                                                    <button
                                                        disabled={backupBusy}
                                                        onClick={onClickImport}
                                                        className={`flex flex-col items-center justify-between rounded w-1/4 px-3 py-2 ${colors[theme]["text"]["top"]} ${colors[theme]["surface"]["top"]} disabled:opacity-60`}>
                                                        <div className={`flex items-center justify-center`}>
                                                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={`w-11 h-11`}>
                                                                <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" />
                                                            </svg>
                                                        </div>
                                                        <div
                                                            dir={direction}
                                                            className={`text-sm mt-1 ${colors[theme]["text"]["bottom"]} text-nowrap`}>
                                                            {translationApplication?.import || 'Import'}
                                                        </div>
                                                    </button>
                                                </div>
                                                <div
                                                    dir={direction}
                                                    className={`flex items-center justify-center text-xs text-justify opacity-60 mt-14 ${colors[theme]["text"]["on-deep-soft"]}`}>
                                                    {
                                                        bookmarksList?.length > 0
                                                            ? (translationApplication?.backup_hint || 'Export your notes on one platform and import on another.')
                                                            : (translationApplication?.backup_hint2 || 'Import your notes from another platform.')
                                                    }
                                                </div>
                                            </div>
                                            <input
                                                type="file"
                                                accept="application/json"
                                                hidden
                                                ref={fileInputRef}
                                            />
                                        </div>
                                    </div>
                                </div>
                            </div>
                        }
                        {importDialog.open && (
                            <div className={`absolute inset-0 z-40 flex items-center justify-center`}>
                                <div
                                    onClick={cancelImportDialog}
                                    className={`absolute inset-0 backdrop-blur-lg left-2 right-2 rounded`} />
                                <div
                                    className={`${colors[theme]["surface"]["base"]} rounded shadow-lg ${colors[theme]["text"]["on-deep"]} border ${colors[theme]["border"]["strong"]} w-11/12 z-50`}
                                    style={{ animation: 'animate-scale 0.2s ease-in-out' }}>
                                    <div className={`p-2 flex flex-col w-full h-full space-y-2`}>

                                        <div className={`w-full p-1 rounded ${colors[theme]["surface"]["verse-detail"]} flex flex-col space-y-2`}>
                                            <div
                                                dir={direction}
                                                className={`p-3 text-lg md:text-xl w-full text-center font-semibold`}>
                                                {translationApplication?.summary || 'Summary'}
                                            </div>

                                            <div className={`grid grid-cols-2 gap-2 p-1 rounded ${colors[theme]["accent"]["on-deep"]} mb-3 ${colors[theme]["surface"]["relation"]}`}>
                                                {parseInt(importDialog.stats?.added) !== 0 &&
                                                    <div
                                                        dir={direction}
                                                        className={`rounded px-2 py-1 `}>
                                                        ♦ {(translationApplication?.backup_added || 'Will add')} : {importDialog.stats?.added ?? 0}
                                                    </div>}
                                                {parseInt(importDialog.stats?.updatedNewer) !== 0 &&
                                                    <div
                                                        dir={direction}
                                                        className={`rounded px-2 py-1 `}>
                                                        ♦ {(translationApplication?.backup_updated || 'Will update')} : {importDialog.stats?.updatedNewer ?? 0}
                                                    </div>}
                                                {parseInt(importDialog.stats?.skippedOlder) !== 0 &&
                                                    <div
                                                        dir={direction}
                                                        className={`rounded px-2 py-1 `}>
                                                        ♦ {(translationApplication?.backup_keepolder || 'Keep older')} : {importDialog.stats?.skippedOlder ?? 0}
                                                    </div>}
                                                {parseInt(importDialog.stats?.unchanged) !== 0 &&
                                                    <div
                                                        dir={direction}
                                                        className={`rounded px-2 py-1 `}>
                                                        ♦ {(translationApplication?.backup_unchanged || 'Unchanged')} : {importDialog.stats?.unchanged ?? 0}
                                                    </div>}
                                            </div>
                                        </div>

                                        <div className="flex justify-between space-x-2">
                                            <button
                                                disabled={backupBusy}
                                                onClick={() => confirmImport('smart')}
                                                className={`flex flex-col w-full max-w-24 items-center justify-between pt-2 rounded  ${colors[theme]["surface"]["top"]}`}>
                                                <div className={`flex justify-center`}>
                                                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-12 h-12">
                                                        <path strokeLinecap="round" strokeLinejoin="round" d="m20.25 7.5-.625 10.632a2.25 2.25 0 0 1-2.247 2.118H6.622a2.25 2.25 0 0 1-2.247-2.118L3.75 7.5m8.25 3v6.75m0 0-3-3m3 3 3-3M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125Z" />
                                                    </svg>

                                                </div>
                                                <div
                                                    dir={direction}
                                                    className={`flex ${colors[theme]["text"]["bottom"]} text-xs items-center justify-center pb-1`}>
                                                    {translationApplication?.continue || 'Continue'}
                                                </div>
                                            </button>

                                            <button
                                                disabled={backupBusy}
                                                onClick={cancelImportDialog}
                                                className={`flex flex-col w-full max-w-24 items-center justify-between pt-1 rounded  ${colors[theme]["surface"]["top"]}`}>
                                                <div className={`flex justify-center`}>
                                                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-12 h-12">
                                                        <path strokeLinecap="round" strokeLinejoin="round" d="m20.25 7.5-.625 10.632a2.25 2.25 0 0 1-2.247 2.118H6.622a2.25 2.25 0 0 1-2.247-2.118L3.75 7.5m6 4.125 2.25 2.25m0 0 2.25 2.25M12 13.875l2.25-2.25M12 13.875l-2.25 2.25M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125Z" />
                                                    </svg>
                                                </div>
                                                <div
                                                    dir={direction}
                                                    className={`flex ${colors[theme]["text"]["bottom"]} text-xs items-center justify-center pb-1`}>
                                                    {translationApplication?.cancel || 'Cancel'}
                                                </div>
                                            </button>

                                        </div>
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
});

export default Jump;
