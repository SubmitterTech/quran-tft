import { cloneElement, isValidElement, useState, useEffect, useCallback, useRef, useMemo, useDeferredValue, useTransition } from 'react';
import { mapAppendices, mapQuran } from '../utils/Mapper';
import { isNative, triggerActionHaptic } from '../utils/Device';
import { ensureDidYouMeanCacheReady, loadDidYouMeanCachedIndex, loadHyphenCachedIndex } from '../utils/Generator';
import languages from '../utils/LanguageCatalog';
import {
    applyCachedHyphenationToText,
    buildHyphenBreakMapFromSerializedIndex,
    buildHyphenProtectedTokenSetFromSerializedIndex,
    hyphenateReactNode,
    isHyphenCacheLanguage,
} from '../utils/Hyphenation';
import { isTamil, foldTamilViramas, expandToTamilGraphemes } from '../utils/Tamil';
import { persistSet, persistRemove } from '../utils/Persist';
import ScreenMotion, { useCursorOnVisit } from '../utils/ScreenMotion';
import { useIslandAside } from '../hooks/IslandClearance';


// Word-boundary check: a character is a boundary (not part of a word) if it's
// NOT a letter or digit. Covers whitespace, punctuation, brackets, etc.
// Uses charCodeAt for iPhone 7 safety (no regex lookbehind).
const isWordChar = (ch) => {
    if (!ch) return false;
    const c = ch.charCodeAt(0);
    if (c >= 0x30 && c <= 0x39) return true;  // 0-9
    if (ch.toUpperCase() !== ch.toLowerCase()) return true; // Case-paired letters
    if (c >= 0x0621 && c <= 0x064A) return true; // Arabic letters
    if (c >= 0x066E && c <= 0x06D3) return true; // Arabic extended
    if (c >= 0x05D0 && c <= 0x05EA) return true; // Hebrew letters
    if (c >= 0x4E00 && c <= 0x9FFF) return true; // CJK
    if (c >= 0x0900 && c <= 0x0DFF) return true; // Devanagari, Bengali, etc.
    if (c >= 0x0E00 && c <= 0x0E7F) return true; // Thai
    return false;
};
// Exact-match: find "phrase" in haystack, treating any whitespace run in keyword
// as matching any whitespace/punctuation run in haystack.
// Boundaries: string edge or any non-word character (punctuation, whitespace, etc.)
const exactIndexOf = (hay, phrase, startFrom) => {
    const phraseWords = phrase.split(/\s+/).filter(Boolean);
    if (phraseWords.length === 0) return -1;

    let pos = startFrom || 0;
    while (pos <= hay.length - 1) {
        const idx = hay.indexOf(phraseWords[0], pos);
        if (idx === -1) return -1;

        // Left boundary: must be start-of-string or non-word character
        if (idx > 0 && isWordChar(hay[idx - 1])) { pos = idx + 1; continue; }

        // Walk through remaining words, allowing non-word gaps
        let cursor = idx + phraseWords[0].length;
        let ok = true;
        for (let w = 1; w < phraseWords.length; w++) {
            // Must have at least one non-word char between words
            if (cursor >= hay.length || isWordChar(hay[cursor])) { ok = false; break; }
            while (cursor < hay.length && !isWordChar(hay[cursor])) cursor++;
            // Next word must start here
            if (hay.indexOf(phraseWords[w], cursor) !== cursor) { ok = false; break; }
            cursor += phraseWords[w].length;
        }
        if (!ok) { pos = idx + 1; continue; }

        // Right boundary: must be end-of-string or non-word character
        if (cursor < hay.length && isWordChar(hay[cursor])) { pos = idx + 1; continue; }

        return idx; // match found
    }
    return -1;
};

const splitQuerySegments = (text) => {
    const segments = [];
    if (!text) return segments;

    let current = '';
    let mode = null;

    for (const ch of String(text)) {
        const nextMode = isWordChar(ch) ? 'word' : 'sep';
        if (mode === null || mode === nextMode) {
            current += ch;
            mode = nextMode;
        } else {
            segments.push({ type: mode, value: current });
            current = ch;
            mode = nextMode;
        }
    }

    if (current) {
        segments.push({ type: mode, value: current });
    }
    return segments;
};

// Highlighted text is rendered as a list of strings and <span> parts, so every element
// part needs a key. Keys are assigned once on the final list: parts come from several
// highlight passes, where offsets alone could repeat.
const withHighlightKeys = (parts) => parts.map((part, index) => (
    isValidElement(part) && part.key == null
        ? cloneElement(part, { key: `highlight-${index}` })
        : part
));

const collapseSearchWordChars = (text) => {
    let collapsed = '';
    for (const ch of String(text ?? '')) {
        if (isWordChar(ch)) {
            collapsed += ch;
        }
    }
    return collapsed;
};

const extractParentheticalSegments = (text) => {
    const segments = [];
    const pattern = /\(([^()]+)\)/g;
    let match;

    while ((match = pattern.exec(String(text ?? ''))) !== null) {
        segments.push({
            raw: match[0],
            inner: match[1],
        });
    }

    return segments;
};

const extractSuraTitleSegments = (text) => {
    const segments = [];
    const lines = String(text ?? '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);

    const titleLine = lines.find((line) => /\d/.test(line) && line.includes(':'));
    if (titleLine) {
        const colonIndex = titleLine.lastIndexOf(':');
        const mainTitle = titleLine.slice(colonIndex + 1).trim();
        if (mainTitle) {
            segments.push(mainTitle);
        }
    }

    extractParentheticalSegments(text).forEach((segment) => {
        const inner = segment.inner.trim();
        if (inner) {
            segments.push(inner);
        }
    });

    return Array.from(new Set(segments));
};

const buildSuraTitleAutoExpandCandidates = (segment, foldFn) => {
    const candidates = new Set();
    const rawSegment = String(segment ?? '').trim();
    if (!rawSegment) return candidates;

    const foldedSegment = collapseSearchWordChars(foldFn(rawSegment));
    if (foldedSegment) {
        candidates.add(foldedSegment);
    }

    const hyphenIndex = rawSegment.indexOf('-');
    if (hyphenIndex !== -1) {
        const suffixSegment = rawSegment.slice(hyphenIndex + 1).trim();
        const foldedSuffix = collapseSearchWordChars(foldFn(suffixSegment));
        if (foldedSuffix) {
            candidates.add(foldedSuffix);
        }
    }

    return candidates;
};

const hasLocalizedDigit = (value, localizedDigits = []) => {
    if (value == null) return false;
    const text = String(value);
    if (/\d/.test(text)) return true;
    for (const ch of text) {
        if (localizedDigits.includes(ch)) return true;
    }
    return false;
};

const isSingleLocalizedDigit = (value, localizedDigits = []) => {
    const text = String(value ?? '');
    return text.length === 1 && hasLocalizedDigit(text, localizedDigits);
};

const foldRtlScript = (value) => {
    if (value == null) return value;
    return String(value)
        // Remove kashida and ZW chars for stable matching.
        .replace(/[\u0640\u200c\u200d]/g, '')
        // Remove Arabic diacritics.
        .replace(/[\u064b-\u065f\u0670\u06d6-\u06ed]/g, '')
        // Normalize Arabic/Persian letter variants.
        .replace(/[أإآٱ]/g, 'ا')
        .replace(/ؤ/g, 'و')
        .replace(/[ئى]/g, 'ی')
        .replace(/[ي]/g, 'ی')
        .replace(/[ك]/g, 'ک')
        .replace(/[ةۀ]/g, 'ه');
};

const commonPrefixLength = (a, b) => {
    const max = Math.min(a?.length || 0, b?.length || 0);
    let i = 0;
    while (i < max && a[i] === b[i]) i++;
    return i;
};

const buildTrigramMap = (text) => {
    const map = new Map();
    if (!text) return map;
    if (text.length < 3) {
        map.set(text, 1);
        return map;
    }
    for (let i = 0; i <= text.length - 3; i++) {
        const gram = text.slice(i, i + 3);
        map.set(gram, (map.get(gram) || 0) + 1);
    }
    return map;
};

const trigramSimilarity = (a, b) => {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const ga = buildTrigramMap(a);
    const gb = buildTrigramMap(b);
    let intersection = 0;
    let totalA = 0;
    let totalB = 0;

    ga.forEach((count, gram) => {
        totalA += count;
        const other = gb.get(gram) || 0;
        intersection += Math.min(count, other);
    });
    gb.forEach((count) => {
        totalB += count;
    });

    if (totalA + totalB === 0) return 0;
    return (2 * intersection) / (totalA + totalB);
};

const bagDistance = (a, b) => {
    const counts = new Map();
    for (const ch of a) counts.set(ch, (counts.get(ch) || 0) + 1);
    for (const ch of b) counts.set(ch, (counts.get(ch) || 0) - 1);
    let gap = 0;
    for (const value of counts.values()) gap += Math.abs(value);
    return gap;
};

const isSingleAdjacentTransposition = (a, b) => {
    if (!a || !b || a.length !== b.length) return false;
    let first = -1;
    let second = -1;

    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) {
            if (first === -1) {
                first = i;
            } else if (second === -1) {
                second = i;
            } else {
                return false;
            }
        }
    }

    if (first === -1 || second === -1 || second !== first + 1) return false;
    return a[first] === b[second] && a[second] === b[first];
};

const boundedDamerauLevenshtein = (a, b, maxDistance = 2) => {
    if (a === b) return 0;
    if (!a || !b) return Math.max(a?.length || 0, b?.length || 0);

    const alen = a.length;
    const blen = b.length;
    if (Math.abs(alen - blen) > maxDistance) return Infinity;

    let prevPrev = null;
    let prev = new Array(blen + 1);
    for (let j = 0; j <= blen; j++) prev[j] = j;

    for (let i = 1; i <= alen; i++) {
        const curr = new Array(blen + 1).fill(Infinity);
        curr[0] = i;

        const start = Math.max(1, i - maxDistance - 1);
        const end = Math.min(blen, i + maxDistance + 1);

        let rowMin = curr[0];

        for (let j = start; j <= end; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            const insertCost = (curr[j - 1] ?? Infinity) + 1;
            const deleteCost = (prev[j] ?? Infinity) + 1;
            const replaceCost = (prev[j - 1] ?? Infinity) + cost;
            let best = Math.min(insertCost, deleteCost, replaceCost);

            if (
                prevPrev
                && i > 1
                && j > 1
                && a[i - 1] === b[j - 2]
                && a[i - 2] === b[j - 1]
            ) {
                best = Math.min(best, (prevPrev[j - 2] ?? Infinity) + 1);
            }

            curr[j] = best;
            if (best < rowMin) rowMin = best;
        }

        if (rowMin > maxDistance) return Infinity;
        prevPrev = prev;
        prev = curr;
    }

    return prev[blen] <= maxDistance ? prev[blen] : Infinity;
};

const SUGGESTION_INDEX_CACHE_VERSION = 'dym-runtime-v3';
const SUGGESTION_INDEX_CACHE_LIMIT = 8;
const SEARCH_DEBOUNCE_MS = 90;
const DID_YOU_MEAN_IDLE_TIMEOUT_MS = 180;
const suggestionIndexCache = new Map();

const makeSuggestionIndexCacheKey = (lang) => (
    `${SUGGESTION_INDEX_CACHE_VERSION}|${(lang || 'en').toLowerCase()}`
);

const getCachedSuggestionIndex = (key) => {
    if (!suggestionIndexCache.has(key)) return null;
    const cached = suggestionIndexCache.get(key);
    suggestionIndexCache.delete(key);
    suggestionIndexCache.set(key, cached);
    return cached;
};

const setCachedSuggestionIndex = (key, value) => {
    if (!key || !value) return;
    if (suggestionIndexCache.has(key)) {
        suggestionIndexCache.delete(key);
    }
    suggestionIndexCache.set(key, value);
    while (suggestionIndexCache.size > SUGGESTION_INDEX_CACHE_LIMIT) {
        const oldest = suggestionIndexCache.keys().next().value;
        suggestionIndexCache.delete(oldest);
    }
};

const scheduleDidYouMeanTask = (callback) => {
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
        return {
            type: 'idle',
            id: window.requestIdleCallback(callback, { timeout: DID_YOU_MEAN_IDLE_TIMEOUT_MS }),
        };
    }
    return {
        type: 'timeout',
        id: window.setTimeout(callback, 0),
    };
};

const cancelDidYouMeanTask = (taskRef) => {
    const task = taskRef.current;
    if (!task) return;
    if (task.type === 'idle' && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(task.id);
    } else {
        window.clearTimeout(task.id);
    }
    taskRef.current = null;
};

const deserializeSuggestionIndex = (payload) => {
    if (!payload) return null;
    return {
        frequency: new Map(payload.frequency || []),
        byLength: new Map((payload.byLength || []).map(([len, tokens]) => [Number(len), tokens || []])),
        surfaceForms: new Map((payload.surfaceForms || []).map(([token, variants]) => [token, new Map(variants || [])])),
        searchableTexts: Array.isArray(payload.searchableTexts) ? payload.searchableTexts : [],
        bigramFrequency: new Map(payload.bigramFrequency || []),
        trigramFrequency: new Map(payload.trigramFrequency || []),
    };
};

const createEmptySuggestionIndex = () => ({
    frequency: new Map(),
    byLength: new Map(),
    surfaceForms: new Map(),
    searchableTexts: [],
    bigramFrequency: new Map(),
    trigramFrequency: new Map(),
});

const loadCachedSuggestionIndex = async (lang) => {
    const preferredLang = (lang || 'en').toLowerCase();
    const cached = await loadDidYouMeanCachedIndex(preferredLang);
    if (!cached || !cached.index) return null;

    const parsed = deserializeSuggestionIndex(cached.index);
    if (!parsed || parsed.frequency.size === 0) return null;

    return {
        index: parsed,
        indexLang: (cached.lang || preferredLang).toLowerCase(),
    };
};

const Magnify = ({
    colors,
    theme,
    translationApplication,
    quran,
    map,
    appendices,
    introduction,
    onClose,
    onConfirm,
    direction,
    multiSelect,
    setMultiSelect,
    selectedVerseList,
    setSelectedVerseList,
    autoHyphenationEnabled = true,
}) => {
    const lang = localStorage.getItem("lang");
    const normalizedLang = String(lang || '').toLowerCase();
    const langCfg = useMemo(() => (languages && languages[lang] ? languages[lang] : null), [lang]);
    const isRtlLanguage = !!(langCfg && langCfg.dir === 'rtl');
    const langDigits = useMemo(() => (
        langCfg && langCfg.nums ? langCfg.nums.split(/\s+/).filter(Boolean) : []
    ), [langCfg]);

    const [searchTerm, setSearchTerm] = useState(localStorage.getItem("qurantft-magnify-st") || "");
    const deferredSearchTerm = useDeferredValue(searchTerm);
    const [, startTransition] = useTransition();
    const [exactMatch, setExactMatch] = useState(() => {
        const saved = localStorage.getItem("exact");
        return saved !== null ? JSON.parse(saved) : false;
    });
    const [caseSensitive, setCaseSensitive] = useState(() => {
        const saved = localStorage.getItem("case");
        return (saved !== null && direction !== 'rtl') ? JSON.parse(saved) : false;
    });
    const [normalize, setNormalize] = useState(() => {
        const saved = localStorage.getItem("norm");
        return (saved !== null && direction !== 'rtl') ? JSON.parse(saved) : direction !== 'rtl';
    });
    const [optionsVisible, setOptionsVisible] = useState(false);
    const selectedVerseSet = new Set(selectedVerseList);

    const [titlesVisible, setTitlesVisible] = useState(isNative() ? false : true);
    const [versesVisible, setVersesVisible] = useState(true);
    const [notesVisible, setNotesVisible] = useState(isNative() ? false : true);
    const [appendicesVisible, setAppendicesVisible] = useState(isNative() ? false : true);

    const [searchResultTitles, setSearchResultTitles] = useState([]);
    const [searchResultVerses, setSearchResultVerses] = useState([]);
    const [searchResultNotes, setSearchResultNotes] = useState([]);
    const [searchResultAppendices, setSearchResultAppendices] = useState([]);
    const [hitCounts, setHitCounts] = useState([]);
    const [didYouMeanSuggestions, setDidYouMeanSuggestions] = useState([]);

    const [loadedTitles, setLoadedTitles] = useState([]);
    const [loadedVerses, setLoadedVerses] = useState([]);
    const [loadedNotes, setLoadedNotes] = useState([]);
    const [loadedMap, setLoadedMap] = useState([]);
    const [loadedAppendices, setLoadedAppendices] = useState([]);
    const [hyphenBreakMap, setHyphenBreakMap] = useState(() => new Map());
    const [hyphenProtectedTokens, setHyphenProtectedTokens] = useState(() => new Set());
    const [hyphenLanguage, setHyphenLanguage] = useState(normalizedLang || 'en');
    const hyphenClassName = autoHyphenationEnabled ? 'hyphens-auto' : 'hyphens-none';


    const batchSize = 19;
    const suggestionLimit = 5;
    const observerTitles = useRef();
    const observerVerses = useRef();
    const observerNotes = useRef();
    const observerAppendices = useRef();

    const inputRef = useRef(null);
    const islandRootRef = useRef(null);
    useIslandAside(islandRootRef);

    const [openTheme, setOpenTheme] = useState(null);
    const [openSubTheme, setOpenSubTheme] = useState({});



    const lastSelection = useRef(localStorage.getItem("qurantft-magnify-ls") || "");
    const hasConsumedLastSelection = useRef(false);
    const saveLastSelection = useRef(false);
    const [notify, setNotify] = useState(null);
    const loadingElementsTimer = useRef(null);
    const searchTimerRef = useRef(null);
    const didYouMeanTaskRef = useRef(null);
    const latestSearchRequestRef = useRef(0);
    const suggestionIndexRef = useRef({
        frequency: new Map(),
        byLength: new Map(),
        surfaceForms: new Map(),
        searchableTexts: [],
        bigramFrequency: new Map(),
        trigramFrequency: new Map(),
    });
    const suggestionIndexLangRef = useRef((lang || 'en').toLowerCase());

    const titlesReferences = useRef({});
    const versesReferences = useRef({});
    const notesReferences = useRef({});
    const appendicesReferences = useRef({});
    const singleReferences = useRef({});

    const handleMultiSelectToggle = useCallback(() => {
        void triggerActionHaptic();
        setMultiSelect((previous) => !previous);
    }, [setMultiSelect]);

    // Both are pure transforms of the content, so they belong in the render pass. As effects they
    // left the first render searching through empty maps.
    const quranmap = useMemo(() => mapQuran(quran), [quran]);

    const appsmap = useMemo(
        () => mapAppendices(appendices, translationApplication),
        [appendices, translationApplication],
    );

    useEffect(() => {
        let isCancelled = false;

        const loadHyphenCache = async () => {
            if (!autoHyphenationEnabled || !isHyphenCacheLanguage(normalizedLang)) {
                setHyphenBreakMap(new Map());
                setHyphenProtectedTokens(new Set());
                setHyphenLanguage(normalizedLang || 'en');
                return;
            }

            try {
                const cached = await loadHyphenCachedIndex(normalizedLang);
                if (isCancelled) return;

                setHyphenLanguage(String(cached?.lang || normalizedLang || 'en').toLowerCase());
                setHyphenBreakMap(buildHyphenBreakMapFromSerializedIndex(cached?.index));
                setHyphenProtectedTokens(buildHyphenProtectedTokenSetFromSerializedIndex(cached?.index));
            } catch (_error) {
                if (isCancelled) return;
                setHyphenLanguage(normalizedLang || 'en');
                setHyphenBreakMap(new Map());
                setHyphenProtectedTokens(new Set());
            }
        };

        loadHyphenCache();

        return () => {
            isCancelled = true;
        };
    }, [normalizedLang, autoHyphenationEnabled]);

    const applyHyphenation = useCallback((value) => {
        if (typeof value !== 'string') {
            return value;
        }

        if (!autoHyphenationEnabled) {
            return value;
        }

        return applyCachedHyphenationToText(value, hyphenLanguage, hyphenBreakMap, hyphenProtectedTokens);
    }, [hyphenLanguage, hyphenBreakMap, hyphenProtectedTokens, autoHyphenationEnabled]);

    const applyHyphenationToNode = useCallback((node) => {
        if (!autoHyphenationEnabled) {
            return node;
        }

        return hyphenateReactNode(node, applyHyphenation);
    }, [autoHyphenationEnabled, applyHyphenation]);

    const handleThemeClick = (index) => {
        setOpenTheme(openTheme === index ? null : index);

        if (openTheme !== index) {
            setTimeout(() => {
                document.getElementById(`theme-container-${index}`).scrollIntoView({
                    behavior: 'smooth',
                    block: 'start'
                });
            }, 76);
        }
    }

    const handleSubThemeClick = (parentIndex, subIndex) => {
        setOpenSubTheme(prevState => ({
            ...prevState,
            [parentIndex]: {
                ...prevState[parentIndex],
                [subIndex]: !prevState[parentIndex]?.[subIndex],
            }
        }));
    };

    // The box takes the cursor at every opening, also the one that only turns the screen round
    // while it was still leaving: never taken down, it would come back without the cursor and
    // the keyboard. Not when the reader comes back to a result they had picked.
    useCursorOnVisit(inputRef, () => lastSelection.current === "");

    useEffect(() => {
        if (searchTerm !== "") {
            persistSet("qurantft-magnify-st", searchTerm)
        }
    }, [searchTerm]);

    useEffect(() => {
        persistSet("case", JSON.stringify(caseSensitive));
    }, [caseSensitive]);

    useEffect(() => {
        persistSet("norm", JSON.stringify(normalize));
    }, [normalize]);

    useEffect(() => {
        persistSet("exact", JSON.stringify(exactMatch));
    }, [exactMatch]);

    const cancelScheduledSearch = useCallback(() => {
        if (searchTimerRef.current != null) {
            window.clearTimeout(searchTimerRef.current);
            searchTimerRef.current = null;
        }
    }, []);

    const cancelScheduledDidYouMean = useCallback(() => {
        cancelDidYouMeanTask(didYouMeanTaskRef);
    }, []);

    const normalizeText = (text) => {
        return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    };

    const normalizeApostropheLikeMarks = (text) => {
        return String(text ?? '').replace(/['’‘`´ʼʹʽˈꞌ＇]/g, '');
    };

    const removePunctuations = (text) => {
        return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    };

    const searchFold = useCallback((text) => {
        let t = text;
        if (isRtlLanguage) {
            t = foldRtlScript(t);
        }
        if ((lang === "tr" || lang === "az") && (normalize || !caseSensitive)) {
            t = t.replace(/[İIıi]/g, "i");
        }
        if (normalize) {
            t = normalizeApostropheLikeMarks(t);
            t = t.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            if (isTamil(lang)) {
                t = foldTamilViramas(t);
            }
        }
        if (!caseSensitive) {
            t = t.toLocaleUpperCase(lang);
        }
        return t;
    }, [lang, normalize, caseSensitive, isRtlLanguage]);

    const buildSuraTitleSearchText = useCallback((titleText, titleNumber) => {
        const foldedTitleText = searchFold(titleText);
        if (String(titleNumber) !== '1') return foldedTitleText;

        const aliasSet = new Set();
        extractParentheticalSegments(titleText).forEach((segment) => {
            const collapsedAlias = collapseSearchWordChars(searchFold(segment.inner));
            if (collapsedAlias) {
                aliasSet.add(collapsedAlias);
            }
        });

        if (aliasSet.size === 0) return foldedTitleText;
        return `${foldedTitleText} ${Array.from(aliasSet).join(' ')}`.trim();
    }, [searchFold]);

    const collapsedSearchTextKeywords = useMemo(() => {
        const processedTerm = searchFold(searchTerm);
        const keywords = new Set();
        const orParts = processedTerm.split('|').map((term) => term.trim()).filter(Boolean);

        orParts.forEach((part) => {
            const tokens = part.split(/\s+/).filter((token) => token.trim() !== '');
            const textTokens = tokens.filter((token) => !hasLocalizedDigit(token, langDigits));
            const candidateTerms = exactMatch ? [textTokens.join(' ')] : textTokens;

            candidateTerms.forEach((term) => {
                const collapsedKeyword = collapseSearchWordChars(term);
                if (collapsedKeyword) {
                    keywords.add(collapsedKeyword);
                }
            });
        });

        return Array.from(keywords);
    }, [searchFold, searchTerm, exactMatch, langDigits]);

    const getSuraTitleAliasHighlightKeywords = useCallback((titleText, titleNumber) => {
        if (String(titleNumber) !== '1' || collapsedSearchTextKeywords.length === 0) return [];

        const aliasKeywords = new Set();
        extractParentheticalSegments(titleText).forEach((segment) => {
            const collapsedAlias = collapseSearchWordChars(searchFold(segment.inner));
            if (
                collapsedAlias
                && collapsedSearchTextKeywords.some((keyword) => collapsedAlias.includes(keyword))
            ) {
                aliasKeywords.add(segment.inner);
            }
        });

        return Array.from(aliasKeywords);
    }, [collapsedSearchTextKeywords, searchFold]);

    const shouldAutoExpandSuraTitle = useCallback((titleText, titleNumber) => {
        if (String(titleNumber) !== '1' || collapsedSearchTextKeywords.length === 0) return false;

        return extractSuraTitleSegments(titleText).some((segment) => {
            const candidates = buildSuraTitleAutoExpandCandidates(segment, searchFold);
            return Array.from(candidates).some((candidate) => collapsedSearchTextKeywords.includes(candidate));
        });
    }, [collapsedSearchTextKeywords, searchFold]);

    useEffect(() => {
        let cancelled = false;
        suggestionIndexRef.current = createEmptySuggestionIndex();
        suggestionIndexLangRef.current = (lang || 'en').toLowerCase();

        const loadIndex = async () => {
            const normalizedLang = (lang || 'en').toLowerCase();
            const runtimeCacheKey = makeSuggestionIndexCacheKey(normalizedLang);
            const cached = getCachedSuggestionIndex(runtimeCacheKey);
            if (cached) {
                suggestionIndexRef.current = cached.index;
                suggestionIndexLangRef.current = cached.indexLang || normalizedLang;
                return;
            }

            const loaded = await loadCachedSuggestionIndex(normalizedLang);
            if (!loaded) {
                void ensureDidYouMeanCacheReady({ allLanguages: true });
                return;
            }

            if (cancelled || !loaded.index) return;
            suggestionIndexRef.current = loaded.index;
            suggestionIndexLangRef.current = loaded.indexLang || normalizedLang;
            setCachedSuggestionIndex(runtimeCacheKey, loaded);
        };

        void loadIndex();

        const onDidYouMeanReady = () => {
            void loadIndex();
        };
        if (typeof window !== 'undefined') {
            window.addEventListener('didyoumean:ready', onDidYouMeanReady);
        }

        return () => {
            cancelled = true;
            if (typeof window !== 'undefined') {
                window.removeEventListener('didyoumean:ready', onDidYouMeanReady);
            }
        };
    }, [lang]);

    const buildDidYouMean = useCallback((rawTerm) => {
        const term = String(rawTerm || '');
        if (term.trim().length < 2) return [];

        const { frequency, byLength, surfaceForms, searchableTexts, bigramFrequency, trigramFrequency } = suggestionIndexRef.current;
        if (!frequency || frequency.size === 0 || !searchableTexts || searchableTexts.length === 0) return [];

        const digitSet = new Set(langDigits);
        const suggestionFoldLang = suggestionIndexLangRef.current || (lang || 'en');
        const suggestionLangCfg = languages && languages[suggestionFoldLang] ? languages[suggestionFoldLang] : null;
        const suggestionIsRtl = !!(suggestionLangCfg && suggestionLangCfg.dir === 'rtl');
        const foldForSuggestions = (text) => {
            let t = String(text || '');
            if (suggestionIsRtl) {
                t = foldRtlScript(t);
            }
            if (suggestionFoldLang === 'tr' || suggestionFoldLang === 'az') {
                t = t.replace(/[İIıi]/g, 'i');
            }
            t = normalizeApostropheLikeMarks(t);
            t = t.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            if (isTamil(suggestionFoldLang)) {
                t = foldTamilViramas(t);
            }
            t = t.toLocaleUpperCase(suggestionFoldLang);
            return t;
        };

        const hasAnyDigitLocal = (s) => {
            if (s == null) return false;
            if (/\d/.test(s)) return true;
            for (const ch of String(s)) if (digitSet.has(ch)) return true;
            return false;
        };

        const locale = lang || undefined;
        const isTurkicLang = suggestionFoldLang === 'tr' || suggestionFoldLang === 'az';
        const shapeSurfaceToken = (surfaceToken, originalToken) => {
            if (caseSensitive) return surfaceToken;
            const lower = surfaceToken.toLocaleLowerCase(locale);
            const upperSurface = lower.toLocaleUpperCase(locale);
            const upper = originalToken.toLocaleUpperCase(locale);
            const originalLower = originalToken.toLocaleLowerCase(locale);
            if (originalToken === upper) return upperSurface;
            if (
                originalToken.length > 1
                && originalToken[0] === upper[0]
                && originalToken.slice(1) === originalLower.slice(1)
            ) {
                return lower[0].toLocaleUpperCase(locale) + lower.slice(1);
            }
            return lower;
        };

        const scoreSurfaceVariant = (foldedToken, originalToken, surface, count) => {
            let score = count;
            if (isTurkicLang) {
                const trCharCount = (surface.match(/[çğıöşüÇĞİÖŞÜı]/g) || []).length;
                if (trCharCount > 0) score += trCharCount * 0.32;
                if (foldedToken.includes('I') && /[ıİ]/.test(surface)) score += 0.48;
                if (/^[A-Za-z]+$/.test(surface)) score -= 0.18;
                if (/[çğıöşüÇĞİÖŞÜı]/.test(originalToken) && /[çğıöşüÇĞİÖŞÜı]/.test(surface)) {
                    score += 0.24;
                }
            }
            const originalLower = originalToken.toLocaleLowerCase(locale);
            const surfaceLower = surface.toLocaleLowerCase(locale);
            if (surfaceLower === originalLower) score += 0.28;
            if (surface.length === originalToken.length) score += 0.12;
            return score;
        };

        const getDisplayTokenVariants = (foldedToken, originalToken, limit = 3) => {
            const variants = surfaceForms && surfaceForms.get(foldedToken);
            const ranked = [];
            if (variants && variants.size > 0) {
                variants.forEach((count, surface) => {
                    ranked.push({
                        token: surface,
                        score: scoreSurfaceVariant(foldedToken, originalToken, surface, count),
                    });
                });
                ranked.sort((a, b) => b.score - a.score);
            }

            // Always keep a fallback shape, even if no surface form was indexed.
            ranked.push({ token: foldedToken, score: -Infinity });

            const selected = [];
            const seen = new Set();
            for (const item of ranked) {
                const shaped = shapeSurfaceToken(item.token, originalToken);
                if (!shaped || shaped.trim().length < 2) continue;
                const dedupeKey = foldForSuggestions(shaped);
                if (seen.has(dedupeKey)) continue;
                seen.add(dedupeKey);
                selected.push(shaped);
                if (selected.length >= limit) break;
            }
            return selected;
        };

        const resolveDisplayToken = (foldedToken, originalToken) => (
            getDisplayTokenVariants(foldedToken, originalToken, 1)[0] || shapeSurfaceToken(foldedToken, originalToken)
        );

        const extractTextTokens = (text) => {
            return splitQuerySegments(text)
                .filter((segment) => segment.type === 'word' && !hasAnyDigitLocal(segment.value))
                .map((segment) => segment.value);
        };

        const buildTailTrimVariants = (token) => {
            const variants = [token];
            if (!token || token.length < 5) return variants;

            const maxTrim = token.length >= 9 ? 3 : 2;
            for (let trim = 1; trim <= maxTrim; trim++) {
                const next = token.slice(0, token.length - trim);
                if (next.length < 4) break;
                variants.push(next);
            }
            return variants;
        };

        const getContextMetrics = (textTokens) => {
            if (textTokens.length === 0) {
                return { contextScore: 0, hasAdjacentEvidence: false };
            }
            if (textTokens.length === 1) {
                return {
                    contextScore: Math.log1p(frequency.get(textTokens[0]) || 0),
                    hasAdjacentEvidence: false
                };
            }

            let contextScore = 0;
            let hasAdjacentEvidence = false;

            for (let i = 0; i < textTokens.length - 1; i++) {
                const key = `${textTokens[i]} ${textTokens[i + 1]}`;
                const count = bigramFrequency.get(key) || 0;
                if (count > 0) hasAdjacentEvidence = true;
                contextScore += Math.log1p(count) * 1.25;
            }

            for (let i = 0; i < textTokens.length - 2; i++) {
                const key = `${textTokens[i]} ${textTokens[i + 1]} ${textTokens[i + 2]}`;
                const count = trigramFrequency.get(key) || 0;
                if (count > 0) hasAdjacentEvidence = true;
                contextScore += Math.log1p(count) * 1.75;
            }

            return { contextScore, hasAdjacentEvidence };
        };

        const getSuggestionEvidence = (phrase) => {
            if (!phrase || phrase.trim().length < 2) {
                return {
                    hasHit: false,
                    hasRelaxedHit: false,
                    keywordHitCount: 0,
                    relaxedKeywordHitCount: 0,
                    phraseHitCount: 0,
                    contextScore: 0,
                    hasAdjacentEvidence: false,
                    tokenCount: 0,
                };
            }

            const processedPhrase = foldForSuggestions(phrase);
            const orTerms = processedPhrase.split('|').map((part) => part.trim()).filter(Boolean);
            if (orTerms.length === 0) {
                return {
                    hasHit: false,
                    hasRelaxedHit: false,
                    keywordHitCount: 0,
                    relaxedKeywordHitCount: 0,
                    phraseHitCount: 0,
                    contextScore: 0,
                    hasAdjacentEvidence: false,
                    tokenCount: 0,
                };
            }

            const best = {
                keywordHitCount: 0,
                relaxedKeywordHitCount: 0,
                phraseHitCount: 0,
                contextScore: 0,
                hasAdjacentEvidence: false,
                tokenCount: 0,
            };

            for (const part of orTerms) {
                const textTokens = extractTextTokens(part);
                if (textTokens.length === 0) continue;

                const keywords = exactMatch ? [textTokens.join(' ')] : textTokens;
                const relaxedTokenVariants = textTokens.map((token) => buildTailTrimVariants(token));
                let keywordHitCount = 0;
                let relaxedKeywordHitCount = 0;
                let phraseHitCount = 0;

                for (const hay of searchableTexts) {
                    const keywordMatch = keywords.every((keyword) => (
                        exactMatch ? exactIndexOf(hay, keyword, 0) !== -1 : hay.includes(keyword)
                    ));
                    if (keywordMatch) keywordHitCount++;
                    const relaxedKeywordMatch = relaxedTokenVariants.every((variants) => (
                        variants.some((variant) => hay.includes(variant))
                    ));
                    if (relaxedKeywordMatch) relaxedKeywordHitCount++;
                    if (exactIndexOf(hay, part, 0) !== -1) phraseHitCount++;
                }

                const { contextScore, hasAdjacentEvidence } = getContextMetrics(textTokens);
                const unigramScore = textTokens.reduce((sum, token) => sum + Math.log1p(frequency.get(token) || 0), 0);
                const combinedContextScore = contextScore + (unigramScore * 0.35);

                const better =
                    keywordHitCount > best.keywordHitCount
                    || (keywordHitCount === best.keywordHitCount && phraseHitCount > best.phraseHitCount)
                    || (keywordHitCount === best.keywordHitCount
                        && phraseHitCount === best.phraseHitCount
                        && relaxedKeywordHitCount > best.relaxedKeywordHitCount)
                    || (keywordHitCount === best.keywordHitCount
                        && phraseHitCount === best.phraseHitCount
                        && relaxedKeywordHitCount === best.relaxedKeywordHitCount
                        && combinedContextScore > best.contextScore);

                if (better) {
                    best.keywordHitCount = keywordHitCount;
                    best.relaxedKeywordHitCount = relaxedKeywordHitCount;
                    best.phraseHitCount = phraseHitCount;
                    best.contextScore = combinedContextScore;
                    best.hasAdjacentEvidence = hasAdjacentEvidence;
                    best.tokenCount = textTokens.length;
                }
            }

            return {
                hasHit: exactMatch ? best.phraseHitCount > 0 : best.keywordHitCount > 0,
                hasRelaxedHit: exactMatch ? best.phraseHitCount > 0 : best.relaxedKeywordHitCount > 0,
                keywordHitCount: best.keywordHitCount,
                relaxedKeywordHitCount: best.relaxedKeywordHitCount,
                phraseHitCount: best.phraseHitCount,
                contextScore: best.contextScore,
                hasAdjacentEvidence: best.hasAdjacentEvidence,
                tokenCount: best.tokenCount,
            };
        };

        const getCandidates = (foldedToken) => {
            if (!foldedToken || foldedToken.length < 2) return [];
            const maxDistance = foldedToken.length >= 7 ? 3 : (foldedToken.length >= 5 ? 2 : 1);
            const minLen = Math.max(2, foldedToken.length - maxDistance);
            const maxLen = foldedToken.length + maxDistance;
            const results = [];

            for (let len = minLen; len <= maxLen; len++) {
                const bucket = byLength.get(len);
                if (!bucket || bucket.length === 0) continue;

                for (const candidate of bucket) {
                    const distance = boundedDamerauLevenshtein(foldedToken, candidate, maxDistance);
                    if (distance === Infinity) continue;
                    const freq = frequency.get(candidate) || 0;
                    const transposition = isSingleAdjacentTransposition(foldedToken, candidate);
                    const characterGap = bagDistance(foldedToken, candidate);
                    const prefixLen = commonPrefixLength(foldedToken, candidate);
                    const triScore = trigramSimilarity(foldedToken, candidate);
                    const containsBonus = (candidate.startsWith(foldedToken) || foldedToken.startsWith(candidate)) ? 180 : 0;
                    results.push({
                        word: candidate,
                        distance,
                        score: (distance * 900)
                            + (characterGap * 120)
                            - Math.min(freq * 1.15, 950)
                            - Math.round(triScore * 640)
                            - Math.min(prefixLen * 90, 540)
                            - (transposition ? 380 : 0)
                            - containsBonus,
                    });
                }
            }

            const candidateMap = new Map();
            results.forEach((item) => {
                const previous = candidateMap.get(item.word);
                if (!previous || item.score < previous.score) {
                    candidateMap.set(item.word, item);
                }
            });

            if (candidateMap.size < 10) {
                const relaxedDistance = maxDistance + 1;
                const relaxedMinLen = Math.max(2, foldedToken.length - relaxedDistance);
                const relaxedMaxLen = foldedToken.length + relaxedDistance + 2;
                const strongPrefix = foldedToken.slice(0, Math.min(4, foldedToken.length));
                const weakPrefix = foldedToken.slice(0, Math.min(3, foldedToken.length));

                for (let len = relaxedMinLen; len <= relaxedMaxLen; len++) {
                    const bucket = byLength.get(len);
                    if (!bucket || bucket.length === 0) continue;

                    for (const candidate of bucket) {
                        if (candidateMap.has(candidate)) continue;
                        if (
                            !candidate.startsWith(strongPrefix)
                            && !candidate.startsWith(weakPrefix)
                            && commonPrefixLength(foldedToken, candidate) < 3
                        ) {
                            continue;
                        }

                        const distance = boundedDamerauLevenshtein(foldedToken, candidate, relaxedDistance);
                        if (distance === Infinity) continue;

                        const freq = frequency.get(candidate) || 0;
                        const transposition = isSingleAdjacentTransposition(foldedToken, candidate);
                        const characterGap = bagDistance(foldedToken, candidate);
                        const prefixLen = commonPrefixLength(foldedToken, candidate);
                        const triScore = trigramSimilarity(foldedToken, candidate);
                        const containsBonus = (candidate.startsWith(foldedToken) || foldedToken.startsWith(candidate)) ? 220 : 0;
                        candidateMap.set(candidate, {
                            word: candidate,
                            distance,
                            score: (distance * 920)
                                + (characterGap * 130)
                                - Math.min(freq * 1.2, 980)
                                - Math.round(triScore * 680)
                                - Math.min(prefixLen * 110, 660)
                                - (transposition ? 360 : 0)
                                - containsBonus,
                        });
                    }
                }
            }

            if (candidateMap.size < 14) {
                const broadDistance = maxDistance + 2;
                const broadMinLen = Math.max(2, foldedToken.length - broadDistance);
                const broadMaxLen = foldedToken.length + broadDistance + 3;

                for (let len = broadMinLen; len <= broadMaxLen; len++) {
                    const bucket = byLength.get(len);
                    if (!bucket || bucket.length === 0) continue;

                    for (const candidate of bucket) {
                        if (candidateMap.has(candidate)) continue;

                        const prefixLen = commonPrefixLength(foldedToken, candidate);
                        const triScore = trigramSimilarity(foldedToken, candidate);
                        if (prefixLen < 2 && triScore < 0.34) continue;

                        const distance = boundedDamerauLevenshtein(foldedToken, candidate, broadDistance);
                        if (distance === Infinity) continue;

                        const freq = frequency.get(candidate) || 0;
                        const transposition = isSingleAdjacentTransposition(foldedToken, candidate);
                        const characterGap = bagDistance(foldedToken, candidate);
                        const containsBonus = (candidate.startsWith(foldedToken) || foldedToken.startsWith(candidate)) ? 240 : 0;
                        candidateMap.set(candidate, {
                            word: candidate,
                            distance,
                            score: (distance * 980)
                                + (characterGap * 145)
                                - Math.min(freq * 1.25, 1080)
                                - Math.round(triScore * 760)
                                - Math.min(prefixLen * 120, 720)
                                - (transposition ? 340 : 0)
                                - containsBonus,
                        });
                    }
                }
            }

            const ranked = Array.from(candidateMap.values());
            ranked.sort((a, b) => {
                if (a.score !== b.score) return a.score - b.score;
                if (a.distance !== b.distance) return a.distance - b.distance;
                return Math.abs(a.word.length - foldedToken.length) - Math.abs(b.word.length - foldedToken.length);
            });

            return ranked.slice(0, 14);
        };

        const segments = splitQuerySegments(term);
        const misspelled = [];

        segments.forEach((segment, index) => {
            if (segment.type !== 'word') return;
            if (hasAnyDigitLocal(segment.value)) return;

            const folded = foldForSuggestions(segment.value);
            if (!folded || folded.length < 2) return;
            if (frequency.has(folded)) return;

            const candidates = getCandidates(folded);
            if (candidates.length > 0) {
                misspelled.push({
                    index,
                    original: segment.value,
                    candidates
                });
            }
        });

        if (misspelled.length === 0) return [];

        const rankedSuggestions = new Map();
        const composeSuggestionPhrase = (replacements) => {
            return segments.map((seg, idx) => (
                Object.prototype.hasOwnProperty.call(replacements, idx)
                    ? replacements[idx]
                    : seg.value
            )).join('');
        };

        const pushSuggestion = (replacements, score) => {
            const phrase = composeSuggestionPhrase(replacements);

            if (!phrase || phrase.trim().length < 2) return;
            if (foldForSuggestions(phrase) === foldForSuggestions(term)) return;

            const previous = rankedSuggestions.get(phrase);
            if (previous == null || score < previous) {
                rankedSuggestions.set(phrase, score);
            }
        };

        misspelled.forEach((item) => {
            item.candidates.forEach((candidate) => {
                const displayVariants = getDisplayTokenVariants(candidate.word, item.original, 3);
                displayVariants.forEach((displayVariant, variantIndex) => {
                    pushSuggestion(
                        { [item.index]: displayVariant },
                        candidate.score + ((misspelled.length - 1) * 240) + (variantIndex * 34)
                    );
                });
            });
        });

        if (misspelled.length > 1) {
            const replacements = {};
            let totalScore = 0;
            misspelled.forEach((item) => {
                const best = item.candidates[0];
                replacements[item.index] = resolveDisplayToken(best.word, item.original);
                totalScore += best.score;
            });
            pushSuggestion(replacements, totalScore);

            // Beam-search combinations of alternative candidates.
            let beams = [{ replacements: {}, score: 0 }];
            const beamWidth = 40;
            misspelled.forEach((item) => {
                const topAlternatives = item.candidates.slice(0, 6);
                if (topAlternatives.length === 0) return;

                const next = [];
                beams.forEach((beam) => {
                    topAlternatives.forEach((candidate, candidateIndex) => {
                        next.push({
                            replacements: {
                                ...beam.replacements,
                                [item.index]: resolveDisplayToken(candidate.word, item.original),
                            },
                            score: beam.score + candidate.score + (candidateIndex * 45),
                        });
                    });
                });

                next.sort((a, b) => a.score - b.score);
                beams = next.slice(0, beamWidth);
            });

            beams.forEach((beam) => {
                pushSuggestion(beam.replacements, beam.score);
            });
        }

        const rankedWithEvidence = Array.from(rankedSuggestions.entries())
            .map(([phrase, baseScore]) => ({
                phrase,
                baseScore,
                evidence: getSuggestionEvidence(phrase)
            }));
        const passesExactConstraint = (item) => (!exactMatch || item.evidence.phraseHitCount > 0);

        const strictComparator = (a, b) => {
            if (b.evidence.phraseHitCount !== a.evidence.phraseHitCount) {
                return b.evidence.phraseHitCount - a.evidence.phraseHitCount;
            }
            if (b.evidence.keywordHitCount !== a.evidence.keywordHitCount) {
                return b.evidence.keywordHitCount - a.evidence.keywordHitCount;
            }
            if (b.evidence.contextScore !== a.evidence.contextScore) {
                return b.evidence.contextScore - a.evidence.contextScore;
            }
            return a.baseScore - b.baseScore;
        };

        const strictCandidates = rankedWithEvidence
            .filter(passesExactConstraint)
            .filter((item) => item.evidence.hasHit)
            .filter((item) => (
                item.evidence.tokenCount <= 1
                || item.evidence.phraseHitCount > 0
                || item.evidence.hasAdjacentEvidence
            ))
            .sort(strictComparator);

        const selected = [];
        const seen = new Set();
        const appendCandidates = (candidates) => {
            for (const item of candidates) {
                if (seen.has(item.phrase)) continue;
                selected.push(item.phrase);
                seen.add(item.phrase);
                if (selected.length >= suggestionLimit) break;
            }
        };

        appendCandidates(strictCandidates);
        if (selected.length >= suggestionLimit) return selected;

        const mediumCandidates = rankedWithEvidence
            .filter((item) => !seen.has(item.phrase))
            .filter(passesExactConstraint)
            .filter((item) => item.evidence.hasHit)
            .sort(strictComparator);

        appendCandidates(mediumCandidates);
        if (selected.length >= suggestionLimit) return selected;

        const relaxedCandidates = rankedWithEvidence
            .filter((item) => !seen.has(item.phrase))
            .filter(passesExactConstraint)
            .filter((item) => item.evidence.hasHit && item.evidence.hasRelaxedHit)
            .sort((a, b) => {
                if (b.evidence.relaxedKeywordHitCount !== a.evidence.relaxedKeywordHitCount) {
                    return b.evidence.relaxedKeywordHitCount - a.evidence.relaxedKeywordHitCount;
                }
                if (b.evidence.phraseHitCount !== a.evidence.phraseHitCount) {
                    return b.evidence.phraseHitCount - a.evidence.phraseHitCount;
                }
                if (b.evidence.contextScore !== a.evidence.contextScore) {
                    return b.evidence.contextScore - a.evidence.contextScore;
                }
                return a.baseScore - b.baseScore;
            });

        appendCandidates(relaxedCandidates);

        if (selected.length >= suggestionLimit) return selected;

        const tailTrimFallbacks = [];
        misspelled.forEach((item) => {
            const trimmedVariants = buildTailTrimVariants(item.original).slice(1);
            trimmedVariants.forEach((variant, idx) => {
                const phrase = composeSuggestionPhrase({
                    [item.index]: shapeSurfaceToken(variant, item.original),
                });
                if (!phrase || phrase.trim().length < 2 || seen.has(phrase)) return;
                if (foldForSuggestions(phrase) === foldForSuggestions(term)) return;

                tailTrimFallbacks.push({
                    phrase,
                    baseScore: 12000 + (idx * 500),
                    evidence: getSuggestionEvidence(phrase),
                });
            });
        });

        tailTrimFallbacks.sort((a, b) => {
            if (b.evidence.relaxedKeywordHitCount !== a.evidence.relaxedKeywordHitCount) {
                return b.evidence.relaxedKeywordHitCount - a.evidence.relaxedKeywordHitCount;
            }
            if (b.evidence.keywordHitCount !== a.evidence.keywordHitCount) {
                return b.evidence.keywordHitCount - a.evidence.keywordHitCount;
            }
            if (b.evidence.contextScore !== a.evidence.contextScore) {
                return b.evidence.contextScore - a.evidence.contextScore;
            }
            return a.baseScore - b.baseScore;
        });

        appendCandidates(tailTrimFallbacks
            .filter(passesExactConstraint)
            .filter((item) => item.evidence.hasHit && item.evidence.hasRelaxedHit));
        if (selected.length >= suggestionLimit) return selected;

        // Final fallback: token-level base suggestions with guaranteed hits.
        const tokenBaseFallbacks = [];
        misspelled.forEach((item) => {
            item.candidates.slice(0, 14).forEach((candidate, idx) => {
                const displayVariants = getDisplayTokenVariants(candidate.word, item.original, 4);
                displayVariants.forEach((phrase, variantIndex) => {
                    if (!phrase || phrase.trim().length < 2 || seen.has(phrase)) return;
                    if (foldForSuggestions(phrase) === foldForSuggestions(term)) return;
                    tokenBaseFallbacks.push({
                        phrase,
                        baseScore: candidate.score + (idx * 35) + (variantIndex * 22),
                        evidence: getSuggestionEvidence(phrase),
                    });
                });
            });
        });

        tokenBaseFallbacks.sort((a, b) => {
            if (b.evidence.keywordHitCount !== a.evidence.keywordHitCount) {
                return b.evidence.keywordHitCount - a.evidence.keywordHitCount;
            }
            if (b.evidence.phraseHitCount !== a.evidence.phraseHitCount) {
                return b.evidence.phraseHitCount - a.evidence.phraseHitCount;
            }
            if (b.evidence.contextScore !== a.evidence.contextScore) {
                return b.evidence.contextScore - a.evidence.contextScore;
            }
            return a.baseScore - b.baseScore;
        });

        appendCandidates(tokenBaseFallbacks
            .filter(passesExactConstraint)
            .filter((item) => item.evidence.hasHit));
        return selected;
    }, [lang, langDigits, caseSensitive, exactMatch, suggestionLimit]);

    const performSearch = useCallback((term) => {
        if (!term) return false;

        // ---- lang-aware digit set & helpers (scoped to this call) ----
        const langCfg = languages && languages[lang] ? languages[lang] : null;
        const isRTL = !!(langCfg && langCfg.dir === 'rtl');
        const langDigits = (langCfg && langCfg.nums ? langCfg.nums.split(/\s+/).filter(Boolean) : []);
        const digitSet = new Set(langDigits); // e.g., ["۰","۱",...,"۹"] for fa

        function hasAnyDigitLocal(s) {
            if (s == null) return false;
            if (/\d/.test(s)) return true;                // ASCII
            for (const ch of String(s)) if (digitSet.has(ch)) return true;
            return false;
        }

        function isSingleDigitLocal(s) {
            const str = String(s ?? '');
            if (str.length !== 1) return false;
            return /\d/.test(str) || digitSet.has(str);
        }

        // Normalize digits + ONLY RTL numeric separators inside numeric tokens.
        function normalizeNumericTokenForLang(token) {
            if (!isRTL) return token; // only enhance for RTL langs as requested
            if (!token) return token;
            let out = '';
            for (const ch of token) {
                if (digitSet.has(ch)) { out += String(langDigits.indexOf(ch)); continue; } // map FA/AR digits -> ASCII
                // map common RTL list/separator glyphs so formulas like "۲:،۳:" work
                if (ch === '،') { out += ','; continue; }   // Arabic comma
                if (ch === '؛') { out += ';'; continue; }   // Arabic semicolon
                if (ch === '：' || ch === '﹕') { out += ':'; continue; } // fullwidth/small colon (rare, but harmless)
                if (ch === '−' || ch === '–' || ch === '—' || ch === '‐' || ch === '﹣' || ch === '－') { out += '-'; continue; } // dashes → '-'
                out += ch;
            }
            return out;
        }

        // original early-exit, but recognize single localized digit too
        if (term.length < 2 && !isSingleDigitLocal(term)) {
            startTransition(() => {
                setHitCounts([]);
                setSearchResultTitles([]);
                setSearchResultVerses([]);
                setSearchResultNotes([]);
                setSearchResultAppendices([]);
                setDidYouMeanSuggestions([]);
            });
            return false;
        }

        // ---- original pre-processing (unchanged) ----
        let processedTerm = searchFold(term);

        // Split the search term by '|' to get OR terms (unchanged)
        const orTerms = processedTerm.split('|').map(t => t.trim()).filter(t => t !== '');

        // Keep internal commas so "۲:،۳:" stays "2:,3:" (parseNumericRefs will split later).
        const keywordGroups = orTerms.map(term => {
            const tokens = term.split(/\s+/).filter(t => t.trim() !== '');
            const numericParts = [];
            const textParts = [];

            tokens.forEach(token => {
                if (hasAnyDigitLocal(token)) {
                    numericParts.push(normalizeNumericTokenForLang(token));
                } else {
                    textParts.push(token);
                }
            });

            // In exact mode: text words stay as one phrase, numeric tokens separate
            // In normal mode: all tokens are individual keywords
            const result = [];
            if (exactMatch && textParts.length > 0) {
                result.push(textParts.join(' '));
            } else {
                result.push(...textParts);
            }
            result.push(...numericParts);
            return result.filter(k => k.trim() !== '');
        });

        // Helper: does haystack contain all keywords? (exact-match aware)
        function hayContains(hay, keywords) {
            return keywords.every(k => {
                if (exactMatch && !hasAnyDigitLocal(k)) {
                    return exactIndexOf(hay, k, 0) !== -1;
                }
                return hay.includes(k);
            });
        }

        const titleResults = [];
        const verseResults = [];
        const notesResults = [];
        const appendicesResults = [];

        /**
         * Turn a formula string like
         *   "2:1-2, 5, 9, 12-15, 3:7"
         *   "2:,3:"         // 2: and 3: => full Sura 2 & 3
         *   ":12"           // all suras' verse 12
         *   "2:5-3"         // invalid range => verse 5 only
         * into a map:
         *   { 2: [{1,2},{5,5},{9,9},{12,15}], 3:[{7,7}], '*':[{12,12}] }
         */
        function parseNumericRefs(formula) {
            const tokens = formula
                .split(/[,\s;]+/)      // split on comma, whitespace or semicolon
                .filter(Boolean);

            const refs = {};
            let currentSura = null;

            tokens.forEach(tok => {
                if (tok.includes(':')) {
                    // sura:verses or sura:
                    let [sRaw, vRaw = ''] = tok.split(':');
                    currentSura = sRaw === '' ? '*' : Number(sRaw);
                    if (!refs[currentSura]) refs[currentSura] = [];

                    if (!vRaw) {
                        // e.g. "2:" or "3:" => full sura
                        refs[currentSura].push({ start: 1, end: Infinity });
                    } else {
                        pushRanges(refs[currentSura], vRaw);
                    }
                } else {
                    // plain number or plain range; belongs to last seen sura
                    if (currentSura == null) return;   // no context => skip
                    pushRanges(refs[currentSura], tok);
                }
            });

            return refs;
        }

        function pushRanges(arr, part) {
            const [a, b] = part.split('-').map(Number);
            if (isNaN(a)) return;
            if (!isNaN(b) && b >= a) {
                arr.push({ start: a, end: b });
            } else {
                arr.push({ start: a, end: a });
            }
        }

        function matchesNumeric(refs, suraNumber, verseNumber) {
            const s = Number(suraNumber), v = Number(verseNumber);
            if (refs['*'] && refs['*'].some(r => v >= r.start && v <= r.end)) return true;
            if (refs[s] && refs[s].some(r => v >= r.start && v <= r.end)) return true;
            return false;
        }

        // ---- original scanning (unchanged, except digit test) ----
        for (const page in quran) {
            const suras = quran[page].sura;
            for (const suraNumber in suras) {
                const verses = suras[suraNumber].verses;
                for (const verseNumber in verses) {
                    const verseText = verses[verseNumber];
                    const hay = searchFold(verseText);

                    if (keywordGroups.some(keywords => {
                        // 1) any pure-text match?
                        if (hayContains(hay, keywords)) return true;

                        // 2) numeric-formula match?
                        const numericTokens = keywords.filter(k => hasAnyDigitLocal(k));
                        if (numericTokens.length === 0) return false;

                        const formula = numericTokens.join(',');
                        const refs = parseNumericRefs(formula);
                        return matchesNumeric(refs, suraNumber, verseNumber);
                    })) {
                        verseResults.push({ suraNumber, verseNumber, verseText });
                    }
                }

                const titles = suras[suraNumber].titles;
                for (const titleNumber in titles) {
                    const titleText = titles[titleNumber];
                    const processedTitleText = buildSuraTitleSearchText(titleText, titleNumber);

                    if (keywordGroups.some(keywords => hayContains(processedTitleText, keywords))) {
                        titleResults.push({ suraNumber, titleNumber, titleText });
                    }
                }

                const notes = quran[page].notes?.data;
                if (notes && notes.length > 0) {
                    Object.values(notes).forEach((note) => {
                        let processedNote = searchFold(note);

                        if (keywordGroups.some(keywords => hayContains(processedNote, keywords))) {
                            const match = String(note).match(/\*+\d+:\d+/g);
                            if (match && match.length > 0) {
                                let cleanedRef = match[0].replace(/^\*+/, '');
                                if (match[1] && match[1] === '*9:127') cleanedRef = match[1].replace(/^\*+/, '');
                                const ref = cleanedRef.split(':');
                                const suraNumberRef = ref[0];
                                const verseNumberRef = ref[1];

                                if (!notesResults.some(result =>
                                    result.suraNumber === suraNumberRef &&
                                    result.verseNumber === verseNumberRef &&
                                    result.note.replace(/^\*+/, '') === String(note).replace(/^\*+/, '')
                                )) {
                                    notesResults.push({ suraNumber: suraNumberRef, verseNumber: verseNumberRef, note });
                                }
                            }
                        }
                    });
                }
            }
        }

        for (const section in introduction) {
            const introContent = (introduction[section].page !== 1 && introduction[section].page !== 22) ? introduction[section] : null;
            if (introContent) {
                let page = 0;
                Object.entries(introContent).forEach(([type, content]) => {
                    page = type === "page" ? content : page;
                    Object.entries(content).forEach(([order, value]) => {
                        const appx = '0';
                        const introText = value.toString();
                        const key = page + "-" + type + "-" + order;
                        let processedIntroText = searchFold(introText);

                        if (keywordGroups.some(keywords => hayContains(processedIntroText, keywords))) {
                            appendicesResults.push({ appx, key, introText });
                        }
                    });
                });
            }
        }

        for (const appx in appsmap) {
            const appxContent = appsmap[appx].content;
            Object.values(appxContent)
                .filter(element => (element.type === "text" || element.type === "title" || (element.type === "table" && element.content.ref && element.content.ref.trim() !== "")))
                .forEach(element => {
                    const appendixText = element.type === 'table' ? element.content.ref.toString() : element.content.toString();
                    const key = element.type + "-" + element.key + "-" + element.order;
                    let processedAppendixText = searchFold(appendixText);

                    if (keywordGroups.some(keywords => hayContains(processedAppendixText, keywords))) {
                        appendicesResults.push({ appx, key, appendixText });
                    }
                });
        }

        // ---- hit count per keyword (verses only, text keywords only) ----
        const verseTexts = verseResults.map(r => searchFold(r.verseText));
        const counts = keywordGroups.map(keywords => {
            // Filter out numeric keywords — no hit count for formulas like "2:5"
            const textKeywords = keywords.filter(k => !hasAnyDigitLocal(k));
            return textKeywords.map(k => {
                let total = 0;
                for (const hay of verseTexts) {
                    if (exactMatch) {
                        let pos = 0;
                        while ((pos = exactIndexOf(hay, k, pos)) !== -1) {
                            total++;
                            const words = k.split(/\s+/).filter(Boolean);
                            let cursor = pos;
                            for (let w = 0; w < words.length; w++) {
                                if (w > 0) { while (cursor < hay.length && !isWordChar(hay[cursor])) cursor++; }
                                cursor += words[w].length;
                            }
                            pos = cursor;
                        }
                    } else {
                        let idx = 0;
                        while ((idx = hay.indexOf(k, idx)) !== -1) { total++; idx += k.length || 1; }
                    }
                }
                return total;
            });
        });
        const hasResults = !(
            titleResults.length === 0
            && verseResults.length === 0
            && notesResults.length === 0
            && appendicesResults.length === 0
        );

        startTransition(() => {
            setHitCounts(counts);
            setSearchResultTitles(titleResults);
            setSearchResultVerses(verseResults);
            setSearchResultNotes(notesResults);
            setSearchResultAppendices(appendicesResults);
            if (hasResults) {
                setDidYouMeanSuggestions([]);
            }
        });

        return hasResults;
    }, [quran, introduction, appsmap, lang, exactMatch, searchFold, startTransition, buildSuraTitleSearchText]);


    const performSearchSingleLetter = useCallback((term) => {
        setDidYouMeanSuggestions([]);
        const capitalizedTerm = term.toLocaleUpperCase(lang);
        if (capitalizedTerm.length === 1 && map[capitalizedTerm]) {
            setLoadedMap(map[capitalizedTerm]);
        }
    }, [map, lang]);

    useEffect(() => {
        const trimmedTerm = String(deferredSearchTerm || '').trim();
        latestSearchRequestRef.current += 1;
        const requestId = latestSearchRequestRef.current;

        cancelScheduledSearch();
        cancelScheduledDidYouMean();
        startTransition(() => {
            setDidYouMeanSuggestions([]);
        });

        if (!trimmedTerm) {
            startTransition(() => {
                setHitCounts([]);
            });
            return () => {
                cancelScheduledSearch();
                cancelScheduledDidYouMean();
            };
        }

        searchTimerRef.current = window.setTimeout(() => {
            if (latestSearchRequestRef.current !== requestId) return;

            if (trimmedTerm.length > 1 || isSingleLocalizedDigit(trimmedTerm, langDigits)) {
                const hasResults = performSearch(trimmedTerm);
                if (!hasResults && latestSearchRequestRef.current === requestId) {
                    didYouMeanTaskRef.current = scheduleDidYouMeanTask(() => {
                        if (latestSearchRequestRef.current !== requestId) return;
                        const suggestions = buildDidYouMean(trimmedTerm);
                        if (latestSearchRequestRef.current !== requestId) return;
                        startTransition(() => {
                            setDidYouMeanSuggestions(suggestions);
                        });
                        didYouMeanTaskRef.current = null;
                    });
                }
                return;
            }

            if (trimmedTerm.length === 1 && !isSingleLocalizedDigit(trimmedTerm, langDigits)) {
                performSearchSingleLetter(trimmedTerm);
            }
        }, SEARCH_DEBOUNCE_MS);

        return () => {
            cancelScheduledSearch();
            cancelScheduledDidYouMean();
        };
    }, [
        deferredSearchTerm,
        langDigits,
        performSearch,
        performSearchSingleLetter,
        buildDidYouMean,
        cancelScheduledDidYouMean,
        cancelScheduledSearch,
        startTransition,
    ]);

    const highlightText = useCallback((originalText, keyword) => {
        if (!keyword || keyword.trim() === '') return [originalText];

        const origChars = [...originalText];
        let searchStr = "";
        const posMap = [];

        for (let i = 0; i < origChars.length; i++) {
            let ch = origChars[i];
            if (isRtlLanguage) {
                ch = foldRtlScript(ch);
            }
            if ((lang === "tr" || lang === "az") && (normalize || !caseSensitive)) {
                ch = ch.replace(/[İIıi]/g, "i");
            }
            if (normalize) {
                ch = normalizeApostropheLikeMarks(ch);
                ch = ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
                if (isTamil(lang)) {
                    ch = foldTamilViramas(ch);
                }
            }
            if (!caseSensitive) {
                ch = ch.toLocaleUpperCase(lang);
            }
            for (let j = 0; j < ch.length; j++) {
                searchStr += ch[j];
                posMap.push(i);
            }
        }

        let processedKeyword = keyword;
        if (isRtlLanguage) {
            processedKeyword = foldRtlScript(processedKeyword);
        }
        if ((lang === "tr" || lang === "az") && (normalize || !caseSensitive)) {
            processedKeyword = processedKeyword.replace(/[İIıi]/g, "i");
        }
        if (normalize) {
            processedKeyword = normalizeApostropheLikeMarks(processedKeyword);
            processedKeyword = normalizeText(processedKeyword);
            if (isTamil(lang)) {
                processedKeyword = foldTamilViramas(processedKeyword);
            }
        }
        if (!processedKeyword || processedKeyword.trim() === '') return [originalText];
        processedKeyword = !caseSensitive ? processedKeyword.toLocaleUpperCase(lang) : processedKeyword;

        const parts = [];
        let lastOrigEnd = 0;

        if (exactMatch) {
            // Boundary-aware exact matching (no regex, iPhone 7 safe)
            // No regex escaping needed — exactIndexOf uses indexOf, not regex
            let pos = 0;
            while (true) {
                const idx = exactIndexOf(searchStr, processedKeyword, pos);
                if (idx === -1) break;
                // Walk to find actual match end (whitespace-flexible)
                const phraseWords = processedKeyword.split(/\s+/).filter(Boolean);
                let cursor = idx;
                for (let w = 0; w < phraseWords.length; w++) {
                    if (w > 0) { while (cursor < searchStr.length && !isWordChar(searchStr[cursor])) cursor++; }
                    cursor += phraseWords[w].length;
                }
                let origStart = posMap[idx];
                let origEnd = posMap[cursor - 1] + 1;
                if (isTamil(lang)) {
                    [origStart, origEnd] = expandToTamilGraphemes(origChars, origStart, origEnd);
                    origStart = Math.max(origStart, lastOrigEnd);
                }
                const matchText = origChars.slice(origStart, origEnd).join("");

                if (origStart > lastOrigEnd) {
                    parts.push(origChars.slice(lastOrigEnd, origStart).join(""));
                }
                parts.push(<span className={`font-bold ${colors[theme]["accent"]["top"]}`}>{matchText}</span>);
                lastOrigEnd = origEnd;
                pos = cursor;
            }
        } else {
            const escapedKeyword = removePunctuations(processedKeyword);
            if (!escapedKeyword || escapedKeyword.trim() === '') return [originalText];
            const regex = new RegExp(escapedKeyword, caseSensitive ? 'g' : 'gi');
            let match;

            while ((match = regex.exec(searchStr)) !== null) {
                if (match[0].length === 0) { regex.lastIndex++; continue; }
                let origStart = posMap[match.index];
                let origEnd = posMap[match.index + match[0].length - 1] + 1;
                if (isTamil(lang)) {
                    [origStart, origEnd] = expandToTamilGraphemes(origChars, origStart, origEnd);
                    origStart = Math.max(origStart, lastOrigEnd);
                }
                const matchText = origChars.slice(origStart, origEnd).join("");

                if (origStart > lastOrigEnd) {
                    parts.push(origChars.slice(lastOrigEnd, origStart).join(""));
                }
                parts.push(<span className={`font-bold ${colors[theme]["accent"]["top"]}`}>{matchText}</span>);
                lastOrigEnd = origEnd;
            }
        }

        if (lastOrigEnd < origChars.length) {
            parts.push(origChars.slice(lastOrigEnd).join(""));
        }

        return parts.length > 0 ? parts : [originalText];
    }, [caseSensitive, normalize, lang, colors, theme, exactMatch, isRtlLanguage]);

    const highlightExactKeywords = useCallback((originalText, keywords = []) => {
        if (originalText == null) return [''];
        if (!Array.isArray(keywords) || keywords.length === 0) return [originalText];

        const origChars = [...originalText];
        let searchStr = "";
        const posMap = [];

        for (let i = 0; i < origChars.length; i++) {
            let ch = origChars[i];
            if (isRtlLanguage) {
                ch = foldRtlScript(ch);
            }
            if ((lang === "tr" || lang === "az") && (normalize || !caseSensitive)) {
                ch = ch.replace(/[İIıi]/g, "i");
            }
            if (normalize) {
                ch = normalizeApostropheLikeMarks(ch);
                ch = ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
                if (isTamil(lang)) {
                    ch = foldTamilViramas(ch);
                }
            }
            if (!caseSensitive) {
                ch = ch.toLocaleUpperCase(lang);
            }
            for (let j = 0; j < ch.length; j++) {
                searchStr += ch[j];
                posMap.push(i);
            }
        }

        const ranges = [];

        keywords.forEach((keyword) => {
            let processedKeyword = keyword;
            if (!processedKeyword || processedKeyword.trim() === '') return;

            if (isRtlLanguage) {
                processedKeyword = foldRtlScript(processedKeyword);
            }
            if ((lang === "tr" || lang === "az") && (normalize || !caseSensitive)) {
                processedKeyword = processedKeyword.replace(/[İIıi]/g, "i");
            }
            if (normalize) {
                processedKeyword = normalizeApostropheLikeMarks(processedKeyword);
                processedKeyword = normalizeText(processedKeyword);
                if (isTamil(lang)) {
                    processedKeyword = foldTamilViramas(processedKeyword);
                }
            }
            if (!processedKeyword || processedKeyword.trim() === '') return;
            processedKeyword = !caseSensitive ? processedKeyword.toLocaleUpperCase(lang) : processedKeyword;

            // Collect all exact matches for this keyword as source-index ranges.
            let pos = 0;
            while (true) {
                const idx = exactIndexOf(searchStr, processedKeyword, pos);
                if (idx === -1) break;

                const phraseWords = processedKeyword.split(/\s+/).filter(Boolean);
                let cursor = idx;
                for (let w = 0; w < phraseWords.length; w++) {
                    if (w > 0) { while (cursor < searchStr.length && !isWordChar(searchStr[cursor])) cursor++; }
                    cursor += phraseWords[w].length;
                }

                let origStart = posMap[idx];
                let origEnd = posMap[cursor - 1] + 1;
                if (isTamil(lang)) {
                    [origStart, origEnd] = expandToTamilGraphemes(origChars, origStart, origEnd);
                }
                if (origEnd > origStart) {
                    ranges.push([origStart, origEnd]);
                }
                pos = cursor;
            }
        });

        if (ranges.length === 0) return [originalText];

        ranges.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));

        const mergedRanges = [];
        ranges.forEach((range) => {
            if (mergedRanges.length === 0) {
                mergedRanges.push(range);
                return;
            }
            const last = mergedRanges[mergedRanges.length - 1];
            if (range[0] <= last[1]) {
                last[1] = Math.max(last[1], range[1]);
            } else {
                mergedRanges.push(range);
            }
        });

        const parts = [];
        let lastOrigEnd = 0;
        mergedRanges.forEach(([start, end]) => {
            if (start > lastOrigEnd) {
                parts.push(origChars.slice(lastOrigEnd, start).join(""));
            }
            const matchText = origChars.slice(start, end).join("");
            parts.push(<span className={`font-bold ${colors[theme]["accent"]["on-light"]}`}>{matchText}</span>);
            lastOrigEnd = end;
        });

        if (lastOrigEnd < origChars.length) {
            parts.push(origChars.slice(lastOrigEnd).join(""));
        }

        return parts.length > 0 ? parts : [originalText];
    }, [caseSensitive, normalize, lang, colors, theme, isRtlLanguage]);

    const lightWords = useCallback((text, extraKeywords = []) => {
        let processedTerm = searchFold(searchTerm);
        let keywords;
        if (exactMatch) {
            // Keep text words as one phrase per OR-group, but preserve numeric refs
            // as standalone exact-match highlights
            const orParts = processedTerm.split('|').map(t => t.trim()).filter(t => t !== '');
            keywords = [];
            orParts.forEach(part => {
                const tokens = part.split(/\s+/).filter(t => t.trim() !== '');
                const textTokens = tokens.filter(t => !hasLocalizedDigit(t, langDigits));
                const numericTokens = tokens.filter(t => hasLocalizedDigit(t, langDigits));
                if (textTokens.length > 0) keywords.push(textTokens.join(' '));
                keywords.push(...numericTokens);
            });
            keywords.push(...extraKeywords.filter((keyword) => String(keyword ?? '').trim() !== ''));
            if (keywords.length === 0) return [text];
            return withHighlightKeys(highlightExactKeywords(text, keywords));
        } else {
            keywords = processedTerm.split(' ').filter(keyword => (keyword.trim() !== '' && keyword.trim() !== '|' && keyword.trim().length > 0));
        }
        keywords.push(...extraKeywords.filter((keyword) => String(keyword ?? '').trim() !== ''));
        let highlightedText = [text];

        keywords.forEach((keyword) => {
            highlightedText = highlightedText.flatMap(part => typeof part === 'string' ? highlightText(part, keyword) : part);
        });

        return withHighlightKeys(highlightedText);
    }, [searchTerm, highlightText, highlightExactKeywords, exactMatch, searchFold, langDigits]);

    const renderResultText = useCallback((text) => (
        applyHyphenationToNode(lightWords(text))
    ), [lightWords, applyHyphenationToNode]);

    const renderTitleResultText = useCallback((result) => (
        applyHyphenationToNode(
            lightWords(
                result.titleText,
                getSuraTitleAliasHighlightKeywords(result.titleText, result.titleNumber)
            )
        )
    ), [lightWords, applyHyphenationToNode, getSuraTitleAliasHighlightKeywords]);

    useEffect(() => {
        if (searchResultTitles.some((result) => shouldAutoExpandSuraTitle(result.titleText, result.titleNumber))) {
            setTitlesVisible(true);
        }
    }, [searchResultTitles, shouldAutoExpandSuraTitle]);

    const lastTitleElementRef = useCallback(node => {
        if (observerTitles.current) observerTitles.current.disconnect();
        observerTitles.current = new IntersectionObserver(entries => {
            if (entries[0].isIntersecting && loadedTitles.length < searchResultTitles.length) {
                setLoadedTitles(prevLoaded => [
                    ...prevLoaded,
                    ...searchResultTitles.slice(prevLoaded.length, prevLoaded.length + batchSize)
                ]);
            }
        });
        if (node) observerTitles.current.observe(node);
    }, [searchResultTitles, loadedTitles]);

    const lastVerseElementRef = useCallback(node => {
        if (observerVerses.current) observerVerses.current.disconnect();
        observerVerses.current = new IntersectionObserver(entries => {
            if (entries[0].isIntersecting && loadedVerses.length < searchResultVerses.length) {
                setLoadedVerses(prevLoaded => [
                    ...prevLoaded,
                    ...searchResultVerses.slice(prevLoaded.length, prevLoaded.length + batchSize)
                ]);
            }
        });
        if (node) observerVerses.current.observe(node);
    }, [searchResultVerses, loadedVerses]);

    const lastNoteElementRef = useCallback(node => {
        if (observerNotes.current) observerNotes.current.disconnect();
        observerNotes.current = new IntersectionObserver(entries => {
            if (entries[0].isIntersecting && loadedNotes.length < searchResultNotes.length) {
                setLoadedNotes(prevLoaded => [
                    ...prevLoaded,
                    ...searchResultNotes.slice(prevLoaded.length, prevLoaded.length + batchSize)
                ]);
            }
        });
        if (node) observerNotes.current.observe(node);
    }, [searchResultNotes, loadedNotes]);

    const lastAppendixElementRef = useCallback(node => {
        if (observerAppendices.current) observerAppendices.current.disconnect();
        observerAppendices.current = new IntersectionObserver(entries => {
            if (entries[0].isIntersecting && loadedAppendices.length < searchResultAppendices.length) {
                setLoadedAppendices(prevLoaded => [
                    ...prevLoaded,
                    ...searchResultAppendices.slice(prevLoaded.length, prevLoaded.length + batchSize)
                ]);
            }
        });
        if (node) observerAppendices.current.observe(node);
    }, [searchResultAppendices, loadedAppendices]);

    useEffect(() => {
        if (!multiSelect) {
            setSelectedVerseList([]);
        }
    }, [multiSelect, setSelectedVerseList]);

    useEffect(() => {
        const titleLoad = searchResultTitles.slice(0, batchSize);
        const verseLoad = searchResultVerses.slice(0, batchSize);
        const notesLoad = searchResultNotes.slice(0, batchSize);
        const appendicesLoad = searchResultAppendices.slice(0, batchSize);

        setLoadedTitles(titleLoad);
        setLoadedVerses(verseLoad);
        setLoadedNotes(notesLoad);
        setLoadedAppendices(appendicesLoad);

        if (lastSelection.current && lastSelection.current !== "") {
            const [typeofselection, key] = lastSelection.current.split('_');
            if (loadingElementsTimer.current) return;

            let setLoadedData, searchResultData, initialLoad, references, extractor;
            switch (typeofselection) {
                case "title":
                    setLoadedData = setLoadedTitles;
                    searchResultData = searchResultTitles;
                    initialLoad = titleLoad;
                    references = titlesReferences;
                    extractor = (item) => `${item.suraNumber}:${item.titleNumber}`;
                    setTitlesVisible(true);
                    setVersesVisible(false);
                    setNotesVisible(false);
                    setAppendicesVisible(false);
                    break;
                case "verse":
                    setLoadedData = setLoadedVerses;
                    searchResultData = searchResultVerses;
                    initialLoad = verseLoad;
                    references = versesReferences;
                    extractor = (item) => `${item.suraNumber}:${item.verseNumber}`;
                    setTitlesVisible(false);
                    setVersesVisible(true);
                    setNotesVisible(false);
                    setAppendicesVisible(false);
                    break;
                case "footnote":
                    setLoadedData = setLoadedNotes;
                    searchResultData = searchResultNotes;
                    initialLoad = notesLoad;
                    references = notesReferences;
                    extractor = (item) => `${item.suraNumber}:${item.verseNumber}`;
                    setTitlesVisible(false);
                    setVersesVisible(false);
                    setNotesVisible(true);
                    setAppendicesVisible(false);
                    break;
                case "appendix":
                    setLoadedData = setLoadedAppendices;
                    searchResultData = searchResultAppendices;
                    initialLoad = appendicesLoad;
                    references = appendicesReferences;
                    extractor = (item) => item.appx === 0 ? `intro:${item.key}` : `appx:${item.appx}-${item.key}`;
                    setTitlesVisible(false);
                    setVersesVisible(false);
                    setNotesVisible(false);
                    setAppendicesVisible(true);
                    break;
                default:
                    try {
                        const data = JSON.parse(typeofselection);

                        if (data && typeof data === 'object') {
                            const sskey = Object.keys(data)[0];
                            setOpenTheme(sskey);
                            setOpenSubTheme(data);
                        } else {
                            setOpenTheme(data);
                        }
                    } catch (e) {
                        lastSelection.current = "";
                        hasConsumedLastSelection.current = true;
                        break;
                    }

                    if (loadingElementsTimer.current === null) {
                        loadingElementsTimer.current = setTimeout(() => {
                            setTimeout(() => {
                                const ref = singleReferences.current[key];
                                if (ref) {
                                    ref.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                    setNotify(`single_${key}`);
                                    setTimeout(() => setNotify(null), 5350);
                                }
                            }, 190);
                            lastSelection.current = "";
                            hasConsumedLastSelection.current = true;
                            loadingElementsTimer.current = null;
                        }, 19);
                    }
                    break;
            }

            if (!hasConsumedLastSelection.current && searchTerm?.length > 1 && searchResultData?.length > 0) {
                loadingElementsTimer.current = setTimeout(() => {
                    const isLoaded = initialLoad.some((item) => extractor(item) === key);

                    if (!isLoaded) {
                        let newLoad = initialLoad;

                        while (!newLoad.some((item) => extractor(item) === key) && newLoad.length < searchResultData.length) {
                            newLoad = [
                                ...newLoad,
                                ...searchResultData.slice(newLoad.length, newLoad.length + batchSize)
                            ];
                            setLoadedData(newLoad);
                        }
                    }

                    setTimeout(() => {
                        if (references.current[key]) {
                            references.current[key].scrollIntoView({ behavior: 'smooth', block: 'center' });
                            setNotify(typeofselection + `_` + key);
                            setTimeout(() => {
                                setNotify(null);
                            }, 5350);
                        }
                    }, 266);

                    lastSelection.current = "";
                    hasConsumedLastSelection.current = true;
                    loadingElementsTimer.current = null;
                }, 19);
            }
        }

    }, [searchResultTitles, searchResultVerses, searchResultNotes, searchResultAppendices, searchTerm]);

    useEffect(() => {
        return () => {
            if (hasConsumedLastSelection.current && !saveLastSelection.current) {
                persistRemove("qurantft-magnify-ls");
            }
        }
    }, []);

    const handleSelectAll = useCallback(() => {
        if (multiSelect && selectedVerseList.length === 0) {
            let list = [];
            searchResultVerses.forEach((item) => {
                const key = `${item.suraNumber}:${item.verseNumber}`;
                list.push(key);
            });
            setSelectedVerseList(list);
        }
    }, [multiSelect, selectedVerseList, setSelectedVerseList, searchResultVerses]);

    const handleClose = useCallback(() => {
        if (lastSelection.current && lastSelection.current !== "") {
            saveLastSelection.current = true;
            persistSet("qurantft-magnify-ls", lastSelection.current);
        }
        onClose && onClose();
    }, [onClose]);

    const handleConfirm = useCallback((key, typeofselection = null) => {
        return () => {
            if (multiSelect) {
                if (typeofselection && typeofselection === 'verse') {
                    setSelectedVerseList((prevList) => {
                        if (prevList.includes(key)) {
                            return prevList.filter((verse) => verse !== key);
                        } else {
                            return [...prevList, key];
                        }
                    });
                }
            } else {
                if (onConfirm) {
                    lastSelection.current = typeofselection + '_' + key;
                    saveLastSelection.current = true;
                    onConfirm(key);
                    handleClose();
                }
            }
        };
    }, [multiSelect, onConfirm, handleClose, setSelectedVerseList]);

    const renderref = (ref, tree = null, from = null) => {
        if (ref) {
            const verseResults = [];
            ref.split(";").forEach(refPart => {
                const [sura, verses] = refPart.split(":").map(part => part.trim());
                if (verses) {
                    if (verses.includes(',')) {
                        verses.split(",").forEach(verse => {
                            if (verse.includes("-")) {
                                // Range of verses
                                const [start, end] = verse.split("-").map(Number);
                                for (let i = start; i <= end; i++) {
                                    const verseText = quranmap[sura]?.[`${i}`];
                                    if (verseText) {
                                        verseResults.push({ suraNumber: sura, verseNumber: i, text: verseText });
                                    }
                                }
                            } else {
                                // Single verse
                                const verseText = quranmap[sura]?.[verse.trim()];
                                if (verseText) {
                                    verseResults.push({ suraNumber: sura, verseNumber: verse.trim(), text: verseText });
                                }
                            }
                        });
                    } else {
                        if (verses.includes("-")) {
                            // Range of verses
                            const [start, end] = verses.split("-").map(Number);
                            for (let i = start; i <= end; i++) {
                                const verseText = quranmap[sura]?.[`${i}`];
                                if (verseText) {
                                    verseResults.push({ suraNumber: sura, verseNumber: `${i}`, text: verseText });
                                }
                            }
                        } else {
                            const verseText = quranmap[sura]?.[verses.trim()];
                            if (verseText) {
                                verseResults.push({ suraNumber: sura, verseNumber: verses.trim(), text: verseText });
                            }
                        }
                    }
                }
            });

            if (tree && typeof tree === 'object') {
                const passontree = {};
                passontree[from] = tree[from];
                tree = passontree;
            }

            return verseResults.map(({ suraNumber, verseNumber, text }, index) => {
                const thekey = `${suraNumber}:${verseNumber}`;
                const pulsate = notify === `single_${thekey}` ? `animate-pulse` : ``;
                return (
                    <div
                        key={index}
                        ref={(node) => { singleReferences.current[thekey] = node; }}
                        className={`rounded p-2  ${colors[theme]["surface"]["top"]} ${pulsate}`}
                        onClick={handleConfirm(`${suraNumber}:${verseNumber}`, JSON.stringify(tree))}>
                        <span className={`text-sky-500 ${direction === 'rtl' ? "ml-1" : "mr-1"}`}>{suraNumber}:{verseNumber}</span>{text}
                    </div>
                )
            });
        }
        return null;
    };

    const showDidYouMeanInline = didYouMeanSuggestions.length > 0 && searchTerm.trim().length > 1;
    const didYouMeanLabel = translationApplication?.didYouMean || "Did you mean";
    const isSearchableQuery = searchTerm.trim().length > 1 || isSingleLocalizedDigit(searchTerm.trim(), langDigits);

    return (
        // As tall as the window is at this moment (h-full), as the menu is, and not as tall as it can
        // ever be (h-screen): in a phone's browser that is taller by the browser's own bar while that
        // bar shows, and the end of every list would lie under the bar at the bottom of the book.
        <div data-screen-veil className={`find w-screen h-full fixed z-[120] left-0 top-0 backdrop-blur-2xl`} id="jump-screen">
            <div
                ref={islandRootRef}
                data-screen-body
                className={`app-safe-x fixed flex flex-col items-center justify-start faster inset-0 outline-none focus:outline-none overflow-auto `}
            >
                <div className={`island-aside w-full flex p-1.5 sticky top-0 backdrop-blur-2xl z-20`} style={{ paddingTop: 'calc((var(--app-safe-top) * 0.76) + 0.3rem)', '--island-aside-base': '0.375rem' }}>
                    <div className={`relative w-full flex rounded  space-x-2`}>
                        <div className={`relative w-full`}>
                            <input
                                type="text"
                                dir={direction}
                                ref={inputRef}
                                id="searchBar"
                                placeholder={translationApplication.search + "..."}
                                value={searchTerm}
                                onChange={(e) => setSearchTerm(e.target.value)}
                                onFocus={() => { setOptionsVisible(false) }}
                                className={`fd fd-input w-full px-2 rounded ${colors[theme]["surface"]["base"]} ${colors[theme]["text"]["on-deep"]} ${colors[theme]["text"]["on-deep-placeholder"]} ring-1 ${colors[theme]["theme-mode"] === 'light' ? `ring-black/10` : `ring-white/10`} focus:outline-none focus:ring-2 ${colors[theme]["effect"]["focus-ring"]}`}
                            />
                            {hitCounts.length > 0 && searchTerm.length > 1 && (
                                <span
                                    className={`absolute top-0 ${direction === 'rtl' ? 'left-1' : 'right-1'} fd fd-ref pointer-events-none ${colors[theme]["accent"]["top"]} max-w-[97%] overflow-hidden whitespace-nowrap text-ellipsis`}
                                >
                                    {hitCounts.map((group, gi) => (
                                        <span key={gi}>
                                            {gi > 0 && ' | '}
                                            {group.map((count, ci) => (
                                                <span key={ci}>
                                                    {ci > 0 && ' '}
                                                    {count > 0 && count % 19 === 0
                                                        ? <span dir="ltr">{count} (<span className="text-nowrap">19 x {count / 19}</span>)</span>
                                                        : count}
                                                </span>
                                            ))}
                                        </span>
                                    ))}
                                </span>
                            )}
                            {/* The suggestions come out of the box that is being typed in and go back into it. */}
                            <ScreenMotion open={showDidYouMeanInline} origin={inputRef}>{showDidYouMeanInline && (
                                <div
                                    data-screen-body
                                    dir={direction}
                                    className={`absolute rounded-md left-0 right-0 top-full mt-2 z-[145] ring-1 ${colors[theme]["border"]["focus"]}`}
                                >
                                    <div className={`rounded-md shadow-lg ring-1 ${colors[theme]["theme-mode"] === 'light' ? `ring-black/10` : `ring-white/10`} ${colors[theme]["surface"]["base"]} overflow-hidden`}>
                                        <div className={`px-1 py-1.5 fd fd-suggest-label text-start border-b mx-2 ${colors[theme]["border"]["soft"]} ${colors[theme]["text"]["on-deep-soft"]}`}>
                                            {didYouMeanLabel}
                                        </div>
                                        <div className="flex flex-col">
                                            {didYouMeanSuggestions.map((suggestion, index) => (
                                                <button
                                                    key={`didyoumean-inline-${index}-${suggestion}`}
                                                    onClick={() => {
                                                        setSearchTerm(suggestion);
                                                        if (inputRef.current) {
                                                            inputRef.current.focus();
                                                        }
                                                    }}
                                                    className={`text-start mx-2 px-2 py-3 fd fd-suggest border-b last:border-b-0 transition-colors duration-100 ease-linear ${colors[theme]["border"]["soft"]} ${colors[theme]["accent"]["on-deep"]}`}
                                                >
                                                    {suggestion}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            )}</ScreenMotion>
                        </div>
                        <button
                            className={`flex items-center justify-center transition-all duration-300 ease-linear ${optionsVisible ? " -rotate-180 " : " rotate-0"} ${optionsVisible ? colors[theme]["accent"]["on-deep"] : colors[theme]["text"]["on-deep-soft"]}`}
                            onClick={() => setOptionsVisible(!optionsVisible)}
                        >
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={`w-8 h-8 `}>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M10.343 3.94c.09-.542.56-.94 1.11-.94h1.093c.55 0 1.02.398 1.11.94l.149.894c.07.424.384.764.78.93.398.164.855.142 1.205-.108l.737-.527a1.125 1.125 0 0 1 1.45.12l.773.774c.39.389.44 1.002.12 1.45l-.527.737c-.25.35-.272.806-.107 1.204.165.397.505.71.93.78l.893.15c.543.09.94.559.94 1.109v1.094c0 .55-.397 1.02-.94 1.11l-.894.149c-.424.07-.764.383-.929.78-.165.398-.143.854.107 1.204l.527.738c.32.447.269 1.06-.12 1.45l-.774.773a1.125 1.125 0 0 1-1.449.12l-.738-.527c-.35-.25-.806-.272-1.203-.107-.398.165-.71.505-.781.929l-.149.894c-.09.542-.56.94-1.11.94h-1.094c-.55 0-1.019-.398-1.11-.94l-.148-.894c-.071-.424-.384-.764-.781-.93-.398-.164-.854-.142-1.204.108l-.738.527c-.447.32-1.06.269-1.45-.12l-.773-.774a1.125 1.125 0 0 1-.12-1.45l.527-.737c.25-.35.272-.806.108-1.204-.165-.397-.506-.71-.93-.78l-.894-.15c-.542-.09-.94-.56-.94-1.109v-1.094c0-.55.398-1.02.94-1.11l.894-.149c.424-.07.765-.383.93-.78.165-.398.143-.854-.108-1.204l-.526-.738a1.125 1.125 0 0 1 .12-1.45l.773-.773a1.125 1.125 0 0 1 1.45-.12l.737.527c.35.25.807.272 1.204.107.397-.165.71-.505.78-.929l.15-.894Z" />
                                <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
                            </svg>

                        </button>

                        <button className={`flex items-center justify-center ${colors[theme]["text"]["top"]}`}
                            onClick={() => {
                                if (searchTerm.length > 0) {
                                    setSearchTerm("");
                                    persistRemove("qurantft-magnify-st");
                                    inputRef.current && inputRef.current.focus();
                                } else {
                                    handleClose();
                                }
                            }}>
                            {searchTerm.length === 0 ?
                                (<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={`w-8 h-8`}>
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                </svg>)
                                :
                                (<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={`w-8 h-8`}>
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 9.75 14.25 12m0 0 2.25 2.25M14.25 12l2.25-2.25M14.25 12 12 14.25m-2.58 4.92-6.374-6.375a1.125 1.125 0 0 1 0-1.59L9.42 4.83c.21-.211.497-.33.795-.33H19.5a2.25 2.25 0 0 1 2.25 2.25v10.5a2.25 2.25 0 0 1-2.25 2.25h-9.284c-.298 0-.585-.119-.795-.33Z" />
                                </svg>
                                )}
                        </button>
                    </div>
                </div>
                {isSearchableQuery &&
                    <div
                        dir={direction}
                        className={`flex flex-col lg:grid lg:grid-cols-2 lg:grid-flow-row lg:px-1 gap-1 w-full overflow-auto py-0.5 flex-1`}
                        style={{
                            marginBottom: `calc(var(--app-controls-safe-bottom) + ${window.innerWidth >= 1024 ? '4rem' : '3rem'})`
                        }}>
                        <div className={`${loadedTitles.length > 0 ? titlesVisible ? `flex-1 mx-1 lg:mx-0 ring-1 ${colors[theme]["surface"]["top"]}` : `fd-bar fd-head-closed p-1 mx-1 lg:mx-0 ring-1 ${colors[theme]["surface"]["bottom"]}` : "hidden"} ${loadedVerses.length > 0 ? "" : "lg:col-span-2"} transition-all duration-100 ease-linear  overflow-auto rounded ${colors[theme]["border"]["focus"]} `}>
                            <div
                                data-island-item
                                onClick={() => setTitlesVisible(!titlesVisible)}
                                className={`${loadedTitles.length > 0 ? "opacity-100" : "opacity-0 h-0"} ${titlesVisible ? `sticky z-40 top-0 fd fd-head mb-1.5 p-2 justify-center rounded-t drop-shadow-md backdrop-blur-xl` : ` h-full justify-between px-2 fd fd-head-closed`} transition-all duration-100 ease-linear flex items-center text-center ${colors[theme]["text"]["bottom"]}`}>
                                <div className={`${titlesVisible ? "" : "flex justify-between w-full"}`}>{translationApplication.titles}{` `}<span className={`${colors[theme]["accent"]["top"]}`}>{searchResultTitles.length}</span></div>
                            </div>
                            <div className={`fd fd-result w-full ${colors[theme]["text"]["top"]} `}>
                                <div data-island-list className={`w-full flex flex-col space-y-1.5 ${titlesVisible ? `pb-1.5` : ``}`}>
                                    {titlesVisible &&
                                        (
                                            loadedTitles.map((result, index) => {
                                                const thekey = `${result.suraNumber}:${result.titleNumber}`;
                                                const pulsate = notify === `title_${thekey}` ? `animate-pulse` : ``;
                                                return (
                                                    <div
                                                        ref={(node) => {
                                                            titlesReferences.current[thekey] = node;
                                                            if (index === loadedTitles.length - 1) {
                                                                lastTitleElementRef(node);
                                                            }
                                                        }}
                                                        key={`title-${thekey}-${index}`}
                                                        className={`fd-title py-2 px-5 rounded relative ${colors[theme]["surface"]["base"]} ${colors[theme]["text"]["on-deep"]} cursor-pointer mx-1.5 md:mr-2 whitespace-pre-line text-center ${pulsate}`}
                                                        data-ref={thekey}
                                                        onClick={handleConfirm(thekey, `title`)}>
                                                        <span className="text-sky-500 fd fd-ref fd-title-ref">{result.suraNumber}:{result.titleNumber}</span> {renderTitleResultText(result)}
                                                    </div>
                                                );
                                            })
                                        )}
                                </div>
                            </div>
                        </div>

                        <div className={`${loadedVerses.length > 0 ? versesVisible ? " flex-1 mx-1 lg:mx-0 ring-1 " : "fd-bar fd-head-closed mx-1 lg:mx-0 ring-1 " : "hidden"} ${loadedTitles.length > 0 ? "" : " lg:col-span-2"} transition-all duration-100 ease-linear overflow-auto rounded ${colors[theme]["border"]["focus"]} ${colors[theme]["surface"]["bottom"]}`}>
                            <div data-island-item className={`${loadedVerses.length > 0 ? "opacity-100" : "opacity-0 h-0"} ${versesVisible ? `sticky top-0 fd fd-head mb-1.5 justify-between rounded-t drop-shadow-md backdrop-blur-xl` : ` h-full justify-between fd fd-head-closed`} transition-all duration-100 ease-linear flex items-center text-center ${colors[theme]["text"]["bottom"]}`}>
                                {versesVisible &&
                                    <div
                                        onClick={() => handleSelectAll()}
                                        disabled={!multiSelect || selectedVerseList.length !== 0}
                                        className={` ${direction === 'rtl' ? `ml-3 mr-0.5` : `mr-3 ml-0.5`} cursor-pointer mt-0.5 p-1 transition-all duration-100 ease-linear ${colors[theme]["text"]["top"]} ${(multiSelect && selectedVerseList.length === 0) ? `opacity-100` : `opacity-0`}`}>
                                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor" className={`w-8 h-7 `}>
                                            <path strokeLinecap="round" strokeLinejoin="round" d="M10.125 2.25h-4.5c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125v-9M10.125 2.25h.375a9 9 0 0 1 9 9v.375M10.125 2.25A3.375 3.375 0 0 1 13.5 5.625v1.5c0 .621.504 1.125 1.125 1.125h1.5a3.375 3.375 0 0 1 3.375 3.375M9 15l2.25 2.25L15 12" />
                                        </svg>
                                    </div>
                                }
                                <div
                                    onClick={() => setVersesVisible(!versesVisible)}
                                    className={`flex items-center w-full p-3 ${versesVisible ? 'fd-head-row' : 'h-full'}`}>
                                    <div dir={direction} className={`w-full flex items-center ${versesVisible ? `justify-center space-x-2` : `justify-between`}`}>
                                        <div className={`${direction === 'rtl' ? `pl-5` : ``}`}>{translationApplication.verses}{` `}</div>
                                        <div className={`${colors[theme]["accent"]["top"]}`}>{searchResultVerses.length}</div>
                                    </div>
                                </div>
                                {versesVisible &&
                                    <div
                                        onClick={handleMultiSelectToggle}
                                        style={{ animation: 'animate-scale 0.3s ease-in-out' }}
                                        className={` ${direction === 'rtl' ? `ml-0.5 mr-3` : `mr-0.5 ml-3`} cursor-pointer mt-0.5 p-1 transition-all duration-100 ease-linear ${multiSelect ? `${selectedVerseList.length > 0 ? `${colors[theme]["accent"]["top"]}` : `${colors[theme]["text"]["top"]}`}` : `${colors[theme]["text"]["deep"]}`}`}>
                                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={`w-8 h-8 `}>
                                            <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 12h16.5m-16.5 3.75h16.5M3.75 19.5h16.5M5.625 4.5h12.75a1.875 1.875 0 0 1 0 3.75H5.625a1.875 1.875 0 0 1 0-3.75Z" />
                                        </svg>
                                    </div>
                                }
                            </div>
                            <div
                                lang={lang}
                                className={`fd fd-result text-justify ${hyphenClassName} w-full ${colors[theme]["text"]["top"]} ${loadedVerses.length > 0 ? "max-h-full" : "h-0"}`}>
                                <div data-island-list className={`w-full flex flex-col space-y-1.5 ${versesVisible ? `pb-1.5` : ``}`}>
                                    {versesVisible &&
                                        (
                                            loadedVerses.map((result, index) => {
                                                const thekey = `${result.suraNumber}:${result.verseNumber}`;
                                                const pulsate = notify === `verse_${thekey}` ? `animate-pulse` : ``;
                                                const hasring = multiSelect ? selectedVerseSet.has(thekey) ? `ring-1 ${colors[theme]["accent"]["ring"]}` : `` : ``;
                                                return (
                                                    <div
                                                        ref={(node) => {
                                                            versesReferences.current[thekey] = node;
                                                            if (index === loadedVerses.length - 1) {
                                                                lastVerseElementRef(node);
                                                            }
                                                        }}
                                                        key={`verse-${thekey}-${index}`}
                                                        className={`p-1.5 rounded ${colors[theme]["surface"]["top"]} cursor-pointer mx-1.5 md:mr-2 ${hasring} ${pulsate} whitespace-pre-line`}
                                                        onClick={handleConfirm(`${result.suraNumber}:${result.verseNumber}`, 'verse')}>
                                                        <span className="text-sky-500">{result.suraNumber}:{result.verseNumber}</span> {renderResultText(result.verseText)}
                                                    </div>
                                                );
                                            })
                                        )
                                    }
                                </div>
                            </div>

                        </div>

                        <div className={`${loadedNotes.length > 0 ? notesVisible ? "flex-1 mx-1 lg:mx-0 ring-1" : "fd-bar fd-head-closed p-1 mx-1 lg:mx-0 ring-1" : "hidden"} ${loadedAppendices.length > 0 ? "" : "lg:col-span-2"} transition-all duration-100 ease-linear  overflow-auto rounded ${colors[theme]["border"]["focus"]} ${colors[theme]["surface"]["bottom"]}`}>
                            <div
                                data-island-item
                                onClick={() => setNotesVisible(!notesVisible)}
                                className={`${loadedNotes.length > 0 ? "opacity-100" : "opacity-0 "} ${notesVisible ? `sticky top-0 fd fd-head mb-1.5 p-2 justify-center rounded-t drop-shadow-md backdrop-blur-xl` : ` h-full justify-between px-2 fd fd-head-closed`} transition-all duration-100 ease-linear flex items-center text-center ${colors[theme]["text"]["bottom"]}`}>
                                <div className={`${notesVisible ? "" : "flex justify-between w-full"}`}>{translationApplication.notes}{` `}<span className={`${colors[theme]["accent"]["top"]}`}>{searchResultNotes.length}</span></div>
                            </div>
                            <div
                                lang={lang}
                                className={`fd fd-result text-justify ${hyphenClassName} w-full ${colors[theme]["text"]["top"]} transition-all duration-100 ease-linear ${loadedNotes.length > 0 ? "max-h-full" : "h-0"}`}>
                                <div data-island-list className={`w-full flex flex-col space-y-1.5 ${notesVisible ? `pb-1.5` : ``}`}>
                                    {notesVisible &&
                                        (loadedNotes.map((result, index) => {
                                            const thekey = `${result.suraNumber}:${result.verseNumber}`;
                                            const pulsate = notify === `footnote_${thekey}` ? `animate-pulse` : ``;
                                            return (
                                                <div
                                                    ref={(node) => {
                                                        notesReferences.current[thekey] = node;
                                                        if (index === loadedNotes.length - 1) {
                                                            lastNoteElementRef(node);
                                                        }
                                                    }}
                                                    key={`footnote-${thekey}-${index}`}
                                                    className={` p-1.5 rounded  ${colors[theme]["surface"]["middle"]} cursor-pointer mx-1.5 md:mr-2 ${pulsate}`}
                                                    onClick={handleConfirm(`${result.suraNumber}:${result.verseNumber}`, `footnote`)}>
                                                    {renderResultText(result.note)}
                                                </div>
                                            );
                                        }))
                                    }
                                </div>
                            </div>

                        </div>

                        <div className={`${loadedAppendices.length > 0 ? appendicesVisible ? "flex-1 mx-1 lg:mx-0 ring-1" : "fd-bar fd-head-closed p-1 mx-1 lg:mx-0 ring-1" : "hidden"} ${loadedNotes.length > 0 ? "" : "lg:col-span-2"} transition-all duration-100 ease-linear  overflow-auto rounded ${colors[theme]["border"]["focus"]} ${colors[theme]["surface"]["bottom"]}`}>
                            <div
                                data-island-item
                                onClick={() => setAppendicesVisible(!appendicesVisible)}
                                className={`${loadedAppendices.length > 0 ? "opacity-100" : "opacity-0 "} ${appendicesVisible ? `sticky top-0 fd fd-head mb-1.5 p-2 justify-center rounded-t drop-shadow-md backdrop-blur-xl` : ` h-full justify-between px-2 fd fd-head-closed`} transition-all duration-100 ease-linear flex items-center text-center ${colors[theme]["text"]["bottom"]}`}>
                                <div className={`${appendicesVisible ? "" : "flex justify-between w-full"}`}>{translationApplication.appendices}{` `}<span className={`${colors[theme]["accent"]["top"]}`}>{searchResultAppendices.length}</span></div>
                            </div>
                            <div
                                lang={lang}
                                className={`fd fd-result text-justify ${hyphenClassName} w-full ${colors[theme]["text"]["top"]} transition-all duration-100 ease-linear ${loadedAppendices.length > 0 ? "max-h-full" : "h-0"}`}>
                                <div data-island-list className={`w-full flex flex-col space-y-1.5 ${appendicesVisible ? "mb-10 pb-1.5" : ""}`}>
                                    {appendicesVisible &&
                                        loadedAppendices.map((result, index) => {
                                            const isIntro = result.appx === '0';
                                            const confirmKey = isIntro ? `intro:${result.key}` : `appx:${result.appx}-${result.key}`

                                            const pulsate = notify === `appendix_${confirmKey}` ? `animate-pulse` : ``;
                                            return (
                                                <div
                                                    ref={(node) => {
                                                        appendicesReferences.current[confirmKey] = node;
                                                        if (index === loadedAppendices.length - 1) {
                                                            lastAppendixElementRef(node);
                                                        }
                                                    }}
                                                    key={`appendix-${confirmKey}-${index}`}
                                                    className={`p-1.5 rounded ${colors[theme]["surface"]["top"]} cursor-pointer mx-1.5 md:mr-2 ${pulsate}`}
                                                    onClick={handleConfirm(confirmKey, `appendix`)}
                                                >
                                                    {isIntro ? (
                                                        <>
                                                            <span className="text-sky-500">{translationApplication.intro}</span> {renderResultText(result.introText)}
                                                        </>
                                                    ) : (
                                                        <>
                                                            <span className="text-sky-500">{translationApplication.appendix}-{result.appx}</span> {renderResultText(result.appendixText)}
                                                        </>
                                                    )}
                                                </div>
                                            );
                                        })
                                    }
                                </div>
                            </div>

                        </div>
                    </div>
                }
                {searchTerm.length === 0 && (
                    <div
                        dir={direction}
                        className={`w-full h-full flex items-start justify-center px-5 pt-4 overflow-y-auto opacity-75`}
                        style={{
                            marginBottom: `calc(var(--app-controls-safe-bottom) + ${window.innerWidth >= 1024 ? '4rem' : '3rem'})`
                        }}
                    >
                        <div data-island-list className={`fd fd-hint ${colors[theme]["text"]["logger"]} space-y-2.5 fd-hint-box`}>
                            <div className="flex items-center gap-1">
                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="fd-icon shrink-0"><path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" /></svg>
                                <span>{translationApplication?.searchHint1}</span>
                            </div>
                            <div className="flex items-center gap-1 mt-1">
                                <span className="fd-bullet shrink-0 flex items-center justify-center">•</span>
                                <span>{translationApplication?.searchHintExamples}</span>
                            </div>
                            <div className={`flex items-center gap-2.5 fd-indent`}>
                                <span className={`shrink-0 font-mono font-bold ${colors[theme]["accent"]["top"]}`}>{translationApplication?.searchHint2aEx}</span>
                                <span>{translationApplication?.searchHint2a}</span>
                            </div>
                            <div className={`flex items-center gap-2.5 fd-indent`}>
                                <span className={`shrink-0 font-mono font-bold ${colors[theme]["accent"]["top"]}`}>{translationApplication?.searchHint2bEx}</span>
                                <span>{translationApplication?.searchHint2b}</span>
                            </div>
                            <div className={`flex items-center gap-2.5 fd-indent`}>
                                <span className={`shrink-0 font-mono font-bold ${colors[theme]["accent"]["top"]}`}>2:255</span>
                                <span>{translationApplication?.searchHint3a}</span>
                            </div>
                            <div className={`flex items-center gap-2.5 fd-indent`}>
                                <span className={`shrink-0 font-mono font-bold ${colors[theme]["accent"]["top"]}`}>2:1-5</span>
                                <span>{translationApplication?.searchHint3b}</span>
                            </div>
                            <div className={`flex items-center gap-2.5 fd-indent`}>
                                <span className={`shrink-0 font-mono font-bold ${colors[theme]["accent"]["top"]}`}>2:</span>
                                <span>{translationApplication?.searchHint3c}</span>
                            </div>
                            <div className={`flex items-center gap-2.5 fd-indent`}>
                                <span className={`shrink-0 font-mono font-bold ${colors[theme]["accent"]["top"]}`}>:12</span>
                                <span>{translationApplication?.searchHint3d}</span>
                            </div>
                            <div className={`flex items-center gap-2.5 fd-indent`}>
                                <span>{translationApplication?.searchHint4a}</span>
                            </div>
                            <div className={`flex items-center gap-2.5 fd-indent`}>
                                <span className={`shrink-0 font-mono font-bold ${colors[theme]["accent"]["top"]}`}>2:255, :12</span>
                            </div>
                            <div className={`flex items-center gap-2.5 fd-indent`}>
                                <span className={`shrink-0 font-mono font-bold ${colors[theme]["accent"]["top"]}`}>2:1-5; :12</span>
                            </div>
                            <div className={`flex items-center gap-2.5 fd-indent`}>
                                <span className={`shrink-0 font-mono font-bold ${colors[theme]["accent"]["top"]}`}>2: 3:45 :7</span>
                            </div>
                            <div className={`flex items-center gap-2.5 fd-indent`}>
                                <span className="opacity-60">{translationApplication?.searchHint4b}</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <span className={`shrink-0 font-mono font-bold fd fd-hint-letter ${colors[theme]["accent"]["top"]}`}>A</span>
                                <span>{translationApplication?.searchHint5}</span>
                            </div>
                            <div className="flex items-center gap-1.5">
                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="fd-icon shrink-0"><path strokeLinecap="round" strokeLinejoin="round" d="M10.343 3.94c.09-.542.56-.94 1.11-.94h1.093c.55 0 1.02.398 1.11.94l.149.894c.07.424.384.764.78.93.398.164.855.142 1.205-.108l.737-.527a1.125 1.125 0 0 1 1.45.12l.773.774c.39.389.44 1.002.12 1.45l-.527.737c-.25.35-.272.806-.107 1.204.165.397.505.71.93.78l.893.15c.543.09.94.559.94 1.109v1.094c0 .55-.397 1.02-.94 1.11l-.894.149c-.424.07-.764.383-.929.78-.165.398-.143.854.107 1.204l.527.738c.32.447.269 1.06-.12 1.45l-.774.773a1.125 1.125 0 0 1-1.449.12l-.738-.527c-.35-.25-.806-.272-1.203-.107-.398.165-.71.505-.781.929l-.149.894c-.09.542-.56.94-1.11.94h-1.094c-.55 0-1.019-.398-1.11-.94l-.148-.894c-.071-.424-.384-.764-.781-.93-.398-.164-.854-.142-1.204.108l-.738.527c-.447.32-1.06.269-1.45-.12l-.773-.774a1.125 1.125 0 0 1-.12-1.45l.527-.737c.25-.35.272-.806.108-1.204-.165-.397-.506-.71-.93-.78l-.894-.15c-.542-.09-.94-.56-.94-1.109v-1.094c0-.55.398-1.02.94-1.11l.894-.149c.424-.07.765-.383.93-.78.165-.398.143-.854-.108-1.204l-.526-.738a1.125 1.125 0 0 1 .12-1.45l.773-.773a1.125 1.125 0 0 1 1.45-.12l.737.527c.35.25.807.272 1.204.107.397-.165.71-.505.78-.929l.15-.894Z" /><path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" /></svg>
                                <span>{direction === 'rtl' ? translationApplication?.exact : translationApplication?.searchHint6}</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <span className={`shrink-0 font-mono font-bold ${colors[theme]["accent"]["top"]}`}>19</span>
                                <span>{translationApplication?.searchHint7}</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="fd-icon shrink-0"><path strokeLinecap="round" strokeLinejoin="round" d="M15.042 21.672 13.684 16.6m0 0-2.51 2.225.569-9.47 5.227 7.917-3.286-.672ZM12 2.25V4.5m5.834.166-1.591 1.591M20.25 10.5H18M7.757 14.743l-1.59 1.59M6 10.5H3.75m4.007-4.243-1.59-1.591" /></svg>
                                <span>{translationApplication?.searchHint8}</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="fd-icon shrink-0"><path strokeLinecap="round" strokeLinejoin="round" d="M3.75 12h16.5m-16.5 3.75h16.5M3.75 19.5h16.5M5.625 4.5h12.75a1.875 1.875 0 0 1 0 3.75H5.625a1.875 1.875 0 0 1 0-3.75Z" /></svg>
                                <span>{translationApplication?.searchHint9}</span>
                            </div>
                            <div className={`flex items-center gap-2 fd-indent-wide`}>
                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="fd-icon-sm shrink-0"><path strokeLinecap="round" strokeLinejoin="round" d="M10.125 2.25h-4.5c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125v-9M10.125 2.25h.375a9 9 0 0 1 9 9v.375M10.125 2.25A3.375 3.375 0 0 1 13.5 5.625v1.5c0 .621.504 1.125 1.125 1.125h1.5a3.375 3.375 0 0 1 3.375 3.375M9 15l2.25 2.25L15 12" /></svg>
                                <span>{translationApplication?.searchHint10}</span>
                            </div>
                            <div className={`flex items-center gap-2 fd-indent-wide`}>
                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="fd-icon-sm shrink-0"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 0 0 2.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.424 48.424 0 0 0-1.123-.08m-5.801 0c-.065.21-.1.433-.1.664 0 .414.336.75.75.75h4.5a.75.75 0 0 0 .75-.75 2.25 2.25 0 0 0-.1-.664m-5.8 0A2.251 2.251 0 0 1 13.5 2.25H15c1.012 0 1.867.668 2.15 1.586m-5.8 0c-.376.023-.75.05-1.124.08C9.095 4.01 8.25 4.973 8.25 6.108V8.25m0 0H4.875c-.621 0-1.125.504-1.125 1.125v11.25c0 .621.504 1.125 1.125 1.125h9.75c.621 0 1.125-.504 1.125-1.125V9.375c0-.621-.504-1.125-1.125-1.125H8.25ZM6.75 12h.008v.008H6.75V12Zm0 3h.008v.008H6.75V15Zm0 3h.008v.008H6.75V18Z" /></svg>
                                <span>{translationApplication?.copied?.replace('!', '')}</span>
                                <span className="opacity-40">|</span>
                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="fd-icon-sm shrink-0"><path strokeLinecap="round" strokeLinejoin="round" d="M7.217 10.907a2.25 2.25 0 1 0 0 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186 9.566-5.314m-9.566 7.5 9.566 5.314m0 0a2.25 2.25 0 1 0 3.935 2.186 2.25 2.25 0 0 0-3.935-2.186Zm0-12.814a2.25 2.25 0 1 0 3.933-2.185 2.25 2.25 0 0 0-3.933 2.185Z" /></svg>
                                <span>Link</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="fd-icon shrink-0"><path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" /></svg>
                                <span>{translationApplication?.searchHint11}</span>
                            </div>
                        </div>
                    </div>
                )}
                {(searchTerm.length === 1 && !/^\d$/.test(searchTerm)) &&
                    <div className={`w-full h-full px-1 z-0 overflow-y-scroll`}
                        style={{
                            marginBottom: `calc(var(--app-controls-safe-bottom) + ${window.innerWidth >= 1024 ? '4.2rem' : '3.2rem'})`
                        }}>
                        <div className={`fd fd-letter w-full p-0.5 ${colors[theme]["text"]["top"]} transition-all duration-100 ease-linear `}>
                            <div data-island-list className={` w-full flex flex-col space-y-1.5 transition-all duration-200 ease-linear `}>
                                {Object.entries(loadedMap).map(([exp, themeorref], index) => (
                                    <div
                                        key={index + exp}
                                        lang={lang}
                                        dir={direction}
                                        id={`theme-container-${index}-${searchTerm}`}
                                        className={`rounded ${colors[theme]["surface"]["bottom"]} ${themeorref.length === 0 ? "brightness-75" : ""} `}>
                                        <div
                                            onClick={() => handleThemeClick(index + "-" + searchTerm)}
                                            className={`rounded p-2 ${colors[theme]["surface"]["bottom"]} ${openTheme === (index + "-" + searchTerm) ? `sticky top-0 z-20` : ``}`}>
                                            {exp}
                                        </div>
                                        {openTheme === (index + "-" + searchTerm) && (
                                            <div className={`flex flex-col space-y-1.5 p-1`}>
                                                {typeof themeorref === 'object' ?
                                                    Object.entries(themeorref).map(([innerTheme, ref]) => {
                                                        if (innerTheme === '') {
                                                            innerTheme = exp;
                                                        }
                                                        return (
                                                            <div key={innerTheme} className={`p-1 ${colors[theme]["surface"]["middle"]} rounded`}>
                                                                <div
                                                                    onClick={() => handleSubThemeClick(index + "-" + searchTerm, innerTheme)}
                                                                    className={`p-1 cursor-pointer ${colors[theme]["surface"]["middle"]} ${openSubTheme[index + "-" + searchTerm]?.[innerTheme] ? "sticky fd-letter-stick " : ""}`}>
                                                                    {innerTheme}
                                                                </div>
                                                                {openSubTheme[index + "-" + searchTerm]?.[innerTheme] && (
                                                                    <div className={`p-0.5 rounded ${colors[theme]["surface"]["bottom"]} flex flex-col space-y-1`}>{renderref(ref, openSubTheme, index + "-" + searchTerm)}</div>
                                                                )}
                                                            </div>
                                                        )
                                                    })
                                                    :
                                                    <div className={`rounded ${colors[theme]["surface"]["bottom"]} flex flex-col space-y-1`}>{renderref(themeorref, openTheme, null)}</div>
                                                }
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                }
            </div>
            {/* The options grow out of the gear and go back into it. */}
            <ScreenMotion open={optionsVisible}>{optionsVisible && (
                <div
                    data-screen-body
                    dir={direction}
                    className={`fixed ${colors[theme]["surface"]["base"]} z-[146] shadow-lg rounded px-1 py-1.5 border ${colors[theme]["border"]["strong"]}`}
                    style={{
                        top: `calc(0.8rem + 2.5rem * var(--find-scale, 1) + var(--app-safe-top) * 0.76)`,
                        right: 'calc(var(--app-safe-right) + 0.25rem)',
                        left: 'calc(var(--app-safe-left) + 0.25rem)',
                    }}
                >
                    <div className={`flex flex-col fd fd-option`}>
                        {direction !== 'rtl' && (
                            <label className={`flex items-center justify-between md:justify-end gap-2 p-3 border-b cursor-pointer ${colors[theme]["border"]["soft"]}`}>
                                <span className={`${caseSensitive ? colors[theme]["text"]["on-deep"] : colors[theme]["text"]["on-deep-soft"]}`}>{translationApplication?.case}</span>
                                <div>
                                    <label className='flex cursor-pointer select-none items-center'>
                                        <div className='relative'>
                                            <input
                                                type='checkbox'
                                                checked={caseSensitive}
                                                onChange={(e) => setCaseSensitive(e.target.checked)}
                                                className='sr-only'
                                            />
                                            <div className={`box block h-8 w-14 rounded-full ${caseSensitive ? colors[theme]["surface"]["top"] : colors[theme]["surface"]["bottom"]}`}></div>
                                            <div className={`absolute left-1 top-1 flex h-6 w-6 items-center justify-center rounded-full ${caseSensitive ? colors[theme]["accent"]["fill"] : colors[theme]["surface"]["middle"]} transition ${caseSensitive ? 'translate-x-full' : ''}`}></div>
                                        </div>
                                    </label>
                                </div>
                            </label>
                        )}
                        {direction !== 'rtl' && (
                            <label className={`flex items-center justify-between md:justify-end gap-2 p-3 border-b cursor-pointer ${colors[theme]["border"]["soft"]}`}>
                                <span className={`${normalize ? colors[theme]["text"]["on-deep"] : colors[theme]["text"]["on-deep-soft"]}`}>{translationApplication?.norm}</span>
                                <div>
                                    <label className='flex cursor-pointer select-none items-center'>
                                        <div className='relative'>
                                            <input
                                                type='checkbox'
                                                checked={normalize}
                                                onChange={(e) => setNormalize(e.target.checked)}
                                                className='sr-only'
                                            />
                                            <div className={`box block h-8 w-14 rounded-full ${normalize ? colors[theme]["surface"]["top"] : colors[theme]["surface"]["bottom"]}`}></div>
                                            <div className={`absolute left-1 top-1 flex h-6 w-6 items-center justify-center rounded-full ${normalize ? colors[theme]["accent"]["fill"] : colors[theme]["surface"]["middle"]} transition ${normalize ? 'translate-x-full' : ''}`}></div>
                                        </div>
                                    </label>
                                </div>
                            </label>
                        )}
                        <label className={`flex items-center justify-between md:justify-end gap-2 p-3 cursor-pointer`}>
                            <span className={`${exactMatch ? colors[theme]["text"]["on-deep"] : colors[theme]["text"]["on-deep-soft"]}`}>{translationApplication?.exact || "Exact Match"}</span>
                            <div>
                                <label className='flex cursor-pointer select-none items-center'>
                                    <div className='relative'>
                                        <input
                                            type='checkbox'
                                            checked={exactMatch}
                                            onChange={(e) => setExactMatch(e.target.checked)}
                                            className='sr-only'
                                        />
                                        <div className={`box block h-8 w-14 rounded-full ${exactMatch ? colors[theme]["surface"]["top"] : colors[theme]["surface"]["bottom"]}`}></div>
                                        <div className={`absolute left-1 top-1 flex h-6 w-6 items-center justify-center rounded-full ${exactMatch ? colors[theme]["accent"]["fill"] : colors[theme]["surface"]["middle"]} transition ${exactMatch ? 'translate-x-full' : ''}`}></div>
                                    </div>
                                </label>
                            </div>
                        </label>
                    </div>
                </div>
            )}</ScreenMotion>
        </div>
    );
}

export default Magnify;
