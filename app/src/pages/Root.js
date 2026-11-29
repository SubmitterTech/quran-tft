import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams, useLocation } from 'react-router-dom';
import Cover from '../components/Cover';
import Book from '../components/Book';
import { colorThemes, READING_SIZE_STORAGE_KEY, SYSTEM_TEXT_SCALE_STORAGE_KEY, getReadingGrowth, getReadingScale, startingReadingOffset } from '../utils/Theme';
import { setStatusBarStyle, applyConditionalOrientationLock, isLargeScreen } from '../utils/Device';
import { init as initBookmarks } from '../utils/Bookmarks';
import { ensureRuntimeCachesReady, getDidYouMeanBuildProgress } from '../utils/Generator';
import { isTamil } from '../utils/Tamil';
import { getBaseAppendices, getBaseIntroduction, getBaseQuran } from '../utils/BaseContent';
import application from '../assets/application.json';
import cover from '../assets/cover.json';
import map from '../assets/map.json';
import { getContent } from '../utils/ContentStore';
import { CONTENT_UPDATE_PROGRESS_EVENT, CONTENT_UPDATED_EVENT } from '../utils/ContentUpdater';
import { releaseContent } from '../utils/ContentStore';
import { getBaseAppendices as readBaseAppendices, getBaseIntroduction as readBaseIntroduction, refreshBaseContent } from '../utils/BaseContent';
import languages from '../utils/LanguageCatalog';
import { persistSet } from '../utils/Persist';
import { IDLE_BACKGROUND_RUN, followBackgroundRun } from '../utils/BackgroundProgress';

const coverTranslationContext = require.context(
    '../assets/translations',
    true,
    /cover_[a-z0-9-]+\.json$/
);

const COVER_TRANSLATION_LOOKUP = coverTranslationContext.keys().reduce((acc, filePath) => {
    const match = filePath.match(/\.\/([^/]+)\/cover_[^/]+\.json$/);
    if (!match || !match[1]) {
        return acc;
    }

    const languageCode = match[1].toLowerCase();
    const loaded = coverTranslationContext(filePath);
    acc[languageCode] = loaded?.default || loaded || null;
    return acc;
}, {});

const CORE_TRANSLATION_SEGMENTS = ['loadQuran', 'loadCover', 'loadIntro', 'loadAppendices', 'loadApplication'];
const ALL_TRANSLATION_SEGMENTS = [...CORE_TRANSLATION_SEGMENTS, 'loadMap', 'loadDidYouMean'];
const TRANSLATION_PROGRESS_MIN_VISIBLE_MS = 280;
const TRANSLATION_PROGRESS_FINISH_HOLD_MS = 140;
const TRANSLATION_PROGRESS_GUIDED_STEP = 0.1;
const TRANSLATION_PROGRESS_GUIDED_INTERVAL_MS = 30;
const TRANSLATION_PROGRESS_GUIDED_CAP = 96;
const DID_YOU_MEAN_PROGRESS_RESET_MS = 140;
const DID_YOU_MEAN_PROGRESS_GUIDED_STEP = 0.38;
const DID_YOU_MEAN_PROGRESS_GUIDED_INTERVAL_MS = 133;
const DID_YOU_MEAN_PROGRESS_GUIDED_CAP = 99.4;
const DEFAULT_THEME = 'sky';

function Root({ bootData = null }) {
    const { language, id } = useParams();
    const location = useLocation();
    const isSearch = location.pathname.endsWith('/search');
    const isAppendix = location.pathname.match(/\/appendix\/\d+$/) !== null;

    const colors = useMemo(() => colorThemes, []);
    const resolveThemeName = useCallback((themeName) => {
        const normalizedTheme = themeName === 'leaf-light' ? 'pink' : themeName;
        return (normalizedTheme && colorThemes[normalizedTheme]) ? normalizedTheme : DEFAULT_THEME;
    }, []);
    const initialLang = language ? language : localStorage.getItem("lang") ? localStorage.getItem("lang") : process.env.REACT_APP_DEFAULT_LANG || "en";
    const normalizedInitialLang = initialLang.toLowerCase();
    const hasInitialBootData = bootData?.language === normalizedInitialLang;
    const initialStoredPage = parseInt(localStorage.getItem("qurantft-pn") || "", 10);
    const fallbackInitialBookPage = Number.isFinite(initialStoredPage) && initialStoredPage > 0 ? initialStoredPage : 1;
    const [showCover, setShowCover] = useState(localStorage.getItem("qurantft-pn") ? false : ((isSearch || isAppendix) ? false : process.env.REACT_APP_DEFAULT_LANG ? false : true));
    const [bookPage, setBookPage] = useState(isAppendix ? 397 : fallbackInitialBookPage);
    const [coverData, setCoverData] = useState(hasInitialBootData && bootData.coverData ? bootData.coverData : cover);
    const [lang, setLang] = useState(initialLang);

    const [translation, setTranslation] = useState(hasInitialBootData ? (bootData.translation || null) : null);
    const [translationApplication, setTranslationApplication] = useState(hasInitialBootData && bootData.application ? bootData.application : application);
    const [translationIntro, setTranslationIntro] = useState(hasInitialBootData && bootData.introduction ? bootData.introduction : getBaseIntroduction());
    const [translationAppx, setTranslationAppx] = useState(hasInitialBootData && bootData.appendices ? bootData.appendices : getBaseAppendices());
    const [translationMap, setTranslationMap] = useState(hasInitialBootData && bootData.map ? bootData.map : map);
    const [translationLoadProgress, setTranslationLoadProgress] = useState({ active: false, loaded: 0, total: 0, uiProgress: 0 });
    const [didYouMeanLoadProgress, setDidYouMeanLoadProgress] = useState({ active: false, loaded: 0, total: 0, uiProgress: 0 });
    const [contentFetchProgress, setContentFetchProgress] = useState({ active: false, uiProgress: 0 });
    const [contentRevisionTick, setContentRevisionTick] = useState(0);
    const [theme, setTheme] = useState(() => resolveThemeName(localStorage.getItem("theme")));
    const [font, setFont] = useState(localStorage.getItem("qurantft-font") ? localStorage.getItem("qurantft-font") : "font-normal");
    // The reader's own choice of reading size, as a distance from the normal step. Nothing until
    // they make one; until then the size the system had on Android decides (utils/Theme).
    const [readingSizeChoice, setReadingSizeChoice] = useState(() => {
        const saved = localStorage.getItem(READING_SIZE_STORAGE_KEY);
        return saved === null ? null : (parseInt(saved, 10) || 0);
    });
    const [systemTextScale] = useState(() => parseFloat(localStorage.getItem(SYSTEM_TEXT_SCALE_STORAGE_KEY)));
    const activeLangRef = useRef(normalizedInitialLang);
    const mapLoadPromiseRef = useRef(null);
    const introLoadPromiseRef = useRef(null);
    const coverTranslationCacheRef = useRef({});
    const translationProgressStartedAtRef = useRef(0);
    const translationProgressTimerRef = useRef(null);
    const didYouMeanProgressResetTimerRef = useRef(null);
    const didYouMeanProgressTimerRef = useRef(null);
    const didYouMeanProgressTargetRef = useRef(0);
    const backgroundRunRef = useRef(IDLE_BACKGROUND_RUN);
    const languageRequestRef = useRef(0);
    const pendingLanguageRef = useRef('');
    const preloadedLanguageRef = useRef('');
    const coverPreviewLangRef = useRef('');
    const loadedSegmentsRef = useRef({
        loadQuran: false,
        loadCover: false,
        loadIntro: false,
        loadAppendices: false,
        loadApplication: false,
        loadMap: false,
        loadDidYouMean: false,
    });

    const stopGuidedProgressTimer = useCallback((timerRef) => {
        if (timerRef.current) {
            window.clearInterval(timerRef.current);
            timerRef.current = null;
        }
    }, []);

    const startGuidedProgressTimer = useCallback(({
        timerRef,
        setProgressState,
        step,
        intervalMs,
        getCap,
        restart = false,
    }) => {
        if (restart) {
            stopGuidedProgressTimer(timerRef);
        }
        if (timerRef.current) {
            return;
        }

        timerRef.current = window.setInterval(() => {
            setProgressState((prev) => {
                if (!prev.active) {
                    return prev;
                }

                const capSource = (typeof getCap === 'function') ? getCap(prev) : getCap;
                const cap = Math.max(0, Math.min(100, Number(capSource) || 0));
                const nextUi = Math.min(
                    cap,
                    Number((prev.uiProgress + step).toFixed(1)),
                );

                if (nextUi <= prev.uiProgress) {
                    return prev;
                }

                return {
                    ...prev,
                    uiProgress: nextUi,
                };
            });
        }, intervalMs);
    }, [stopGuidedProgressTimer]);

    const stopDidYouMeanProgressTimer = useCallback(() => {
        stopGuidedProgressTimer(didYouMeanProgressTimerRef);
    }, [stopGuidedProgressTimer]);

    const startGuidedDidYouMeanProgress = useCallback(() => {
        startGuidedProgressTimer({
            timerRef: didYouMeanProgressTimerRef,
            setProgressState: setDidYouMeanLoadProgress,
            step: DID_YOU_MEAN_PROGRESS_GUIDED_STEP,
            intervalMs: DID_YOU_MEAN_PROGRESS_GUIDED_INTERVAL_MS,
            getCap: () => Math.max(
                0,
                Math.min(DID_YOU_MEAN_PROGRESS_GUIDED_CAP, didYouMeanProgressTargetRef.current || 0),
            ),
            restart: false,
        });
    }, [startGuidedProgressTimer]);

    useEffect(() => {
        const initialize = async () => {
            await applyConditionalOrientationLock();
            await initBookmarks();
        };
        initialize();
    }, []);

    // Fetching new text runs alongside the other background work rather than after it, so it
    // reports on its own channel and the bar shows the two together.
    useEffect(() => {
        const onContentFetchProgress = (event) => {
            const detail = event?.detail || {};
            const active = Boolean(detail.active);
            setContentFetchProgress({
                active,
                uiProgress: active ? Math.max(0, Math.min(100, Number(detail.percent) || 0)) : 0,
            });
        };

        window.addEventListener(CONTENT_UPDATE_PROGRESS_EVENT, onContentFetchProgress);
        return () => window.removeEventListener(CONTENT_UPDATE_PROGRESS_EVENT, onContentFetchProgress);
    }, []);

    useEffect(() => {
        let cancelled = false;

        const applyProgress = (progress) => {
            if (cancelled || !progress) return;

            if (didYouMeanProgressResetTimerRef.current) {
                window.clearTimeout(didYouMeanProgressResetTimerRef.current);
                didYouMeanProgressResetTimerRef.current = null;
            }

            const normalized = {
                active: Boolean(progress.active),
                loaded: Number(progress.completed || 0),
                total: Number(progress.total || 0),
                uiProgress: Number(progress.percent || 0),
            };

            if (normalized.active) {
                didYouMeanProgressTargetRef.current = Math.max(
                    didYouMeanProgressTargetRef.current,
                    Math.max(0, Math.min(DID_YOU_MEAN_PROGRESS_GUIDED_CAP, normalized.uiProgress || 0)),
                );
                startGuidedDidYouMeanProgress();
                setDidYouMeanLoadProgress((prev) => ({
                    active: true,
                    loaded: normalized.loaded,
                    total: normalized.total,
                    uiProgress: prev.active
                        ? prev.uiProgress
                        : Math.max(0.2, Math.min(didYouMeanProgressTargetRef.current, 1.2)),
                }));
                loadedSegmentsRef.current.loadDidYouMean = false;
                return;
            }

            if (normalized.total > 0 && normalized.uiProgress >= 100) {
                didYouMeanProgressTargetRef.current = 0;
                stopDidYouMeanProgressTimer();
                // Only a build the bar was following is shown reaching its end. The one the splash
                // already waited for, or one with nothing to build, would flash a full bar that the
                // next build then takes back.
                setDidYouMeanLoadProgress((prev) => (prev.active
                    ? {
                        active: false,
                        loaded: normalized.total,
                        total: normalized.total,
                        uiProgress: 100,
                    }
                    : prev));
                loadedSegmentsRef.current.loadDidYouMean = true;
                didYouMeanProgressResetTimerRef.current = window.setTimeout(() => {
                    if (cancelled) return;
                    setDidYouMeanLoadProgress({ active: false, loaded: 0, total: 0, uiProgress: 0 });
                    didYouMeanProgressResetTimerRef.current = null;
                }, DID_YOU_MEAN_PROGRESS_RESET_MS);
                return;
            }

            didYouMeanProgressTargetRef.current = 0;
            stopDidYouMeanProgressTimer();
            setDidYouMeanLoadProgress({ active: false, loaded: 0, total: 0, uiProgress: 0 });
        };

        const existing = getDidYouMeanBuildProgress();
        applyProgress(existing);

        const progressListener = (event) => {
            applyProgress(event?.detail);
        };

        window.addEventListener('didyoumean:build-progress', progressListener);

        void ensureRuntimeCachesReady({
            allLanguages: true,
            onProgress: applyProgress,
        }).catch((error) => {
            console.error('Runtime cache build failed', error);
            applyProgress({ active: false, completed: 0, total: 0, percent: 0 });
        });

        return () => {
            cancelled = true;
            if (didYouMeanProgressResetTimerRef.current) {
                window.clearTimeout(didYouMeanProgressResetTimerRef.current);
                didYouMeanProgressResetTimerRef.current = null;
            }
            didYouMeanProgressTargetRef.current = 0;
            stopDidYouMeanProgressTimer();
            window.removeEventListener('didyoumean:build-progress', progressListener);
        };
    }, [startGuidedDidYouMeanProgress, stopDidYouMeanProgressTimer]);

    const onChangeFont = useCallback((f) => {
        setFont(f);
        persistSet("qurantft-font", f);
    }, []);

    const onChangeReadingSize = useCallback((offset) => {
        setReadingSizeChoice(offset);
        persistSet(READING_SIZE_STORAGE_KEY, String(offset));
    }, []);

    useEffect(() => {
        const safeTheme = resolveThemeName(theme);
        if (safeTheme !== theme) {
            setTheme(safeTheme);
            persistSet("theme", safeTheme);
            return;
        }
        setStatusBarStyle(
            showCover ? 'sky' : safeTheme,
            showCover ? 'dark' : colors[safeTheme]['status-bar-style']
        ).catch((error) => {
            console.error('Failed to update status bar style:', error);
        });
    }, [theme, colors, resolveThemeName, showCover]);

    const onChangeColor = useCallback((nextTheme) => {
        const safeTheme = resolveThemeName(nextTheme);
        setTheme(safeTheme);
        setStatusBarStyle(
            safeTheme,
            colors[safeTheme]['status-bar-style']
        ).catch((error) => {
            console.error('Failed to update status bar style:', error);
        });
        persistSet("theme", safeTheme);
    }, [colors, resolveThemeName]);

    const onBookPageChange = useCallback((nextPage) => {
        if (!Number.isFinite(nextPage)) {
            return;
        }
        setBookPage(parseInt(nextPage, 10));
    }, []);

    const deferLanguageCommit = useCallback((nextLanguage) => {
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(() => setLang(nextLanguage));
            return;
        }
        window.setTimeout(() => setLang(nextLanguage), 0);
    }, []);

    const isEnglishLanguage = useCallback((value) => {
        const normalized = (value || "").toLowerCase();
        return normalized === "en" || normalized.startsWith("en-");
    }, []);

    // Text that arrived in the background is put on screen as soon as it is there. The language
    // is reloaded through the same path a language switch uses, so nothing new has to be trusted.
    useEffect(() => {
        const onContentUpdated = async (event) => {
            const updatedLanguage = String(event?.detail?.language || '').toLowerCase();
            const currentLanguage = String(lang || '').toLowerCase();
            const finishContentFetch = () => setContentFetchProgress({ active: false, uiProgress: 0 });

            if (!updatedLanguage || (updatedLanguage !== currentLanguage && updatedLanguage !== 'en')) {
                finishContentFetch();
                return;
            }

            releaseContent(updatedLanguage);

            if (updatedLanguage === 'en') {
                await refreshBaseContent().catch(() => null);
                if (isEnglishLanguage(currentLanguage)) {
                    setTranslationIntro(readBaseIntroduction());
                    setTranslationAppx(readBaseAppendices());
                }
            }

            if (!isEnglishLanguage(currentLanguage)) {
                loadedSegmentsRef.current = {
                    ...loadedSegmentsRef.current,
                    loadQuran: false,
                    loadCover: false,
                    loadIntro: false,
                    loadAppendices: false,
                    loadApplication: false,
                    loadMap: false,
                };
            }

            setContentRevisionTick((tick) => tick + 1);

            // The search and hyphenation indexes are built from this text, so they are refreshed
            // in the same session instead of leaving the work for the next start.
            void ensureRuntimeCachesReady({ languages: [currentLanguage] })
                .catch(() => null)
                .finally(finishContentFetch);
        };

        window.addEventListener(CONTENT_UPDATED_EVENT, onContentUpdated);
        return () => window.removeEventListener(CONTENT_UPDATED_EVENT, onContentUpdated);
    }, [lang, isEnglishLanguage]);

    const getCoverTranslationSnapshot = useCallback((language) => {
        const normalizedLanguage = (language || "").toLowerCase();
        if (!normalizedLanguage || isEnglishLanguage(normalizedLanguage)) {
            return null;
        }

        const baseLanguage = normalizedLanguage.split('-')[0];
        return COVER_TRANSLATION_LOOKUP[normalizedLanguage] || COVER_TRANSLATION_LOOKUP[baseLanguage] || null;
    }, [isEnglishLanguage]);

    const loadCoverTranslationOnly = useCallback(async (language) => {
        const normalizedLanguage = (language || "").toLowerCase();

        if (!normalizedLanguage || isEnglishLanguage(normalizedLanguage)) {
            return null;
        }

        const syncedCover = getCoverTranslationSnapshot(normalizedLanguage);
        if (syncedCover) {
            coverTranslationCacheRef.current[normalizedLanguage] = syncedCover;
            return syncedCover;
        }

        if (coverTranslationCacheRef.current[normalizedLanguage]) {
            return coverTranslationCacheRef.current[normalizedLanguage];
        }

        try {
            const translatedCover = await import(
                /* webpackInclude: /cover_[a-z0-9-]+\.json$/ */
                `../assets/translations/${normalizedLanguage}/cover_${normalizedLanguage}.json`
            ).catch(() => null);

            const result = translatedCover?.default || null;
            if (result) {
                coverTranslationCacheRef.current[normalizedLanguage] = result;
            }
            return result;
        } catch (error) {
            console.error('Error loading cover translation:', error);
            return null;
        }
    }, [isEnglishLanguage, getCoverTranslationSnapshot]);

    const stopTranslationProgressTimer = useCallback(() => {
        stopGuidedProgressTimer(translationProgressTimerRef);
    }, [stopGuidedProgressTimer]);

    const resetTranslationProgress = useCallback(() => {
        stopTranslationProgressTimer();
        translationProgressStartedAtRef.current = 0;
        setTranslationLoadProgress({ active: false, loaded: 0, total: 0, uiProgress: 0 });
    }, [stopTranslationProgressTimer]);

    const startGuidedTranslationProgress = useCallback(() => {
        startGuidedProgressTimer({
            timerRef: translationProgressTimerRef,
            setProgressState: setTranslationLoadProgress,
            step: TRANSLATION_PROGRESS_GUIDED_STEP,
            intervalMs: TRANSLATION_PROGRESS_GUIDED_INTERVAL_MS,
            getCap: TRANSLATION_PROGRESS_GUIDED_CAP,
            restart: true,
        });
    }, [startGuidedProgressTimer]);

    const loadCoreTranslations = useCallback(async (language, preloadPlan = null, onSegmentSettled = null) => {
        const normalizedLanguage = (language || "").toLowerCase();

        if (!normalizedLanguage || isEnglishLanguage(normalizedLanguage)) {
            return null;
        }

        const shouldLoad = (key) => {
            if (!preloadPlan) {
                return true;
            }
            return Boolean(preloadPlan[key]);
        };

        const loadOptional = (key, importer) => {
            if (!shouldLoad(key)) {
                return Promise.resolve(null);
            }

            return importer()
                .catch(() => null)
                .finally(() => {
                    if (typeof onSegmentSettled === "function") {
                        onSegmentSettled(key);
                    }
                });
        };

        try {
            const [
                translatedQuran,
                translatedCover,
                translatedIntro,
                translatedAppendix,
                translatedApplication,
            ] = await Promise.all([
                loadOptional("loadQuran", () => getContent('quran', normalizedLanguage)),
                loadOptional("loadCover", () => import(
                    /* webpackInclude: /cover_[a-z0-9-]+\.json$/ */
                    `../assets/translations/${normalizedLanguage}/cover_${normalizedLanguage}.json`
                )),
                loadOptional("loadIntro", () => getContent('introduction', normalizedLanguage)),
                loadOptional("loadAppendices", () => getContent('appendices', normalizedLanguage)),
                loadOptional("loadApplication", () => import(
                    /* webpackInclude: /application_[a-z0-9-]+\.json$/ */
                    `../assets/translations/${normalizedLanguage}/application_${normalizedLanguage}.json`
                )),
            ]);

            return {
                translation: translatedQuran || null,
                coverData: translatedCover?.default || null,
                introduction: translatedIntro || null,
                appendices: translatedAppendix || null,
                application: translatedApplication?.default || null,
            };
        } catch (error) {
            console.error('Error loading translation bundle:', error);
            return null;
        }
    }, [isEnglishLanguage]);

    const loadMapTranslation = useCallback(async (language) => {
        const normalizedLanguage = (language || "").toLowerCase();

        if (!normalizedLanguage || isEnglishLanguage(normalizedLanguage)) {
            return null;
        }

        try {
            const translatedMap = await getContent('map', normalizedLanguage).catch(() => null);
            return translatedMap || null;
        } catch (error) {
            console.error('Error loading map translation:', error);
            return null;
        }
    }, [isEnglishLanguage]);

    const getRequiredTranslationPlan = useCallback((page, shouldShowCover) => {
        if (shouldShowCover) {
            return {
                loadQuran: false,
                loadCover: true,
                loadIntro: false,
                loadAppendices: false,
                loadApplication: true,
            };
        }

        return {
            loadQuran: true,
            loadCover: false,
            loadIntro: parseInt(page, 10) <= 22,
            loadAppendices: parseInt(page, 10) >= 396,
            loadApplication: true,
        };
    }, []);

    const onChangeLanguage = useCallback((nextLang) => {
        const normalizedNext = (nextLang || "").toLowerCase();
        const normalizedCurrent = (activeLangRef.current || "").toLowerCase();

        if (!normalizedNext || normalizedNext === pendingLanguageRef.current) {
            return;
        }

        // Any newer choice supersedes one still loading.
        const requestId = languageRequestRef.current + 1;
        languageRequestRef.current = requestId;

        if (normalizedNext === normalizedCurrent) {
            if (pendingLanguageRef.current) {
                pendingLanguageRef.current = '';
                resetTranslationProgress();
            }
            return;
        }
        pendingLanguageRef.current = '';

        if (!isEnglishLanguage(normalizedNext)) {
            const syncedCover = showCover ? getCoverTranslationSnapshot(normalizedNext) : null;
            if (syncedCover) {
                coverPreviewLangRef.current = normalizedNext;
                loadedSegmentsRef.current.loadCover = true;
                coverTranslationCacheRef.current[normalizedNext] = syncedCover;
                setCoverData(syncedCover);
            }

            translationProgressStartedAtRef.current = performance.now();
            setTranslationLoadProgress({
                active: true,
                loaded: 0,
                total: 0,
                uiProgress: 0,
            });
            startGuidedTranslationProgress();

            if (showCover) {
                if (syncedCover) {
                    deferLanguageCommit(nextLang);
                    return;
                }

                const cachedCover = coverTranslationCacheRef.current[normalizedNext];
                if (cachedCover) {
                    coverPreviewLangRef.current = normalizedNext;
                    loadedSegmentsRef.current.loadCover = true;
                    setCoverData(cachedCover);
                    deferLanguageCommit(nextLang);
                    return;
                }

                loadCoverTranslationOnly(normalizedNext).then((translatedCoverData) => {
                    if (languageRequestRef.current !== requestId) {
                        return;
                    }

                    if (translatedCoverData) {
                        coverPreviewLangRef.current = normalizedNext;
                        loadedSegmentsRef.current.loadCover = true;
                        setCoverData(translatedCoverData);
                    } else {
                        coverPreviewLangRef.current = '';
                    }

                    deferLanguageCommit(nextLang);
                });
                return;
            }

            // The page stays in the language it is in while the new one loads, with the bar
            // showing the work, and then changes in one go: text, interface, direction and
            // font together. Emptying it first showed the English base text in between, and a
            // verse copied in that moment was copied in English.
            pendingLanguageRef.current = normalizedNext;
            const plan = getRequiredTranslationPlan(bookPage, false);
            const planSegments = CORE_TRANSLATION_SEGMENTS.filter((key) => plan[key]);
            setTranslationLoadProgress((prev) => ({ ...prev, total: planSegments.length }));

            const settledSegments = new Set();
            const onSegmentSettled = (segmentKey) => {
                if (languageRequestRef.current !== requestId || settledSegments.has(segmentKey)) {
                    return;
                }
                settledSegments.add(segmentKey);
                setTranslationLoadProgress((prev) => (prev.active
                    ? {
                        ...prev,
                        loaded: settledSegments.size,
                        uiProgress: Math.max(prev.uiProgress, Number(((settledSegments.size / planSegments.length) * 100).toFixed(1))),
                    }
                    : prev));
            };

            loadCoreTranslations(normalizedNext, plan, onSegmentSettled).then((bundle) => {
                if (languageRequestRef.current !== requestId) {
                    return;
                }
                pendingLanguageRef.current = '';

                if (!bundle?.translation) {
                    // The text could not be read: switch the way it always did, with the
                    // English base standing in while the loader tries again.
                    setLang(nextLang);
                    return;
                }

                // The screens read the saved language while they render, so it changes first.
                persistSet("lang", nextLang);
                preloadedLanguageRef.current = normalizedNext;
                loadedSegmentsRef.current = {
                    loadQuran: true,
                    loadCover: false,
                    loadIntro: Boolean(plan.loadIntro),
                    loadAppendices: Boolean(plan.loadAppendices),
                    loadApplication: true,
                    loadMap: false,
                    loadDidYouMean: loadedSegmentsRef.current.loadDidYouMean,
                };
                setTranslation(bundle.translation);
                setTranslationApplication(bundle.application || application);
                setTranslationIntro((plan.loadIntro && bundle.introduction) || getBaseIntroduction());
                setTranslationAppx((plan.loadAppendices && bundle.appendices) || getBaseAppendices());
                setTranslationMap(map);
                setCoverData(cover);
                setLang(nextLang);
            });
            return;
        } else {
            resetTranslationProgress();
        }

        setLang(nextLang);
    }, [isEnglishLanguage, startGuidedTranslationProgress, resetTranslationProgress, showCover, loadCoverTranslationOnly, getCoverTranslationSnapshot, deferLanguageCommit, bookPage, getRequiredTranslationPlan, loadCoreTranslations]);

    const onIntroTranslationNeeded = useCallback(() => {
        const normalizedLang = (activeLangRef.current || "").toLowerCase();

        if (!normalizedLang || isEnglishLanguage(normalizedLang)) {
            return;
        }

        if (loadedSegmentsRef.current.loadIntro || introLoadPromiseRef.current) {
            return;
        }

        introLoadPromiseRef.current = (async () => {
            const translatedBundle = await loadCoreTranslations(normalizedLang, {
                loadQuran: false,
                loadCover: false,
                loadIntro: true,
                loadAppendices: false,
                loadApplication: false,
            });

            if (activeLangRef.current !== normalizedLang) {
                return;
            }

            loadedSegmentsRef.current.loadIntro = true;
            if (translatedBundle?.introduction) {
                setTranslationIntro(translatedBundle.introduction);
            }
        })().finally(() => {
            introLoadPromiseRef.current = null;
        });
    }, [isEnglishLanguage, loadCoreTranslations]);

    useEffect(() => {
        const normalizedLang = lang.toLowerCase();
        activeLangRef.current = normalizedLang;
        mapLoadPromiseRef.current = null;
        introLoadPromiseRef.current = null;
        const canUseBootData = bootData?.language === normalizedLang;

        if (preloadedLanguageRef.current === normalizedLang) {
            // Everything the screen needs came with the switch and is already in place.
            preloadedLanguageRef.current = '';
            coverPreviewLangRef.current = '';
        } else if (isEnglishLanguage(normalizedLang)) {
            coverPreviewLangRef.current = '';
            setTranslation(null);
            setTranslationApplication(application);
            setTranslationIntro(getBaseIntroduction());
            setTranslationAppx(getBaseAppendices());
            setTranslationMap(map);
            setCoverData(cover);
            resetTranslationProgress();
            loadedSegmentsRef.current = ALL_TRANSLATION_SEGMENTS.reduce((acc, key) => {
                acc[key] = true;
                return acc;
            }, {});
            loadedSegmentsRef.current.loadDidYouMean = true;
        } else if (canUseBootData) {
            coverPreviewLangRef.current = '';
            setTranslation(bootData.translation || null);
            setTranslationApplication(bootData.application || application);
            setTranslationIntro(bootData.introduction || getBaseIntroduction());
            setTranslationAppx(bootData.appendices || getBaseAppendices());
            setTranslationMap(bootData.map || map);
            setCoverData(bootData.coverData || cover);
            resetTranslationProgress();

            loadedSegmentsRef.current = {
                loadQuran: Boolean(bootData.translation),
                loadCover: Boolean(bootData.coverData),
                loadIntro: Boolean(bootData.introduction),
                loadAppendices: Boolean(bootData.appendices),
                loadApplication: Boolean(bootData.application),
                loadMap: Boolean(bootData.map),
                loadDidYouMean: loadedSegmentsRef.current.loadDidYouMean,
            };
        } else {
            const hasCoverPreview = coverPreviewLangRef.current === normalizedLang;
            setTranslation(null);
            setTranslationApplication(application);
            setTranslationIntro(getBaseIntroduction());
            setTranslationAppx(getBaseAppendices());
            setTranslationMap(map);
            if (!hasCoverPreview) {
                setCoverData(cover);
            }
            loadedSegmentsRef.current = {
                loadQuran: false,
                loadCover: hasCoverPreview,
                loadIntro: false,
                loadAppendices: false,
                loadApplication: false,
                loadMap: false,
                loadDidYouMean: loadedSegmentsRef.current.loadDidYouMean,
            };
        }

        persistSet("lang", lang);
    }, [lang, bootData, isEnglishLanguage, resetTranslationProgress]);

    useEffect(() => {
        let cancelled = false;
        const normalizedLang = lang.toLowerCase();

        if (isEnglishLanguage(normalizedLang)) {
            resetTranslationProgress();
            return () => {
                cancelled = true;
            };
        }

        const requiredPlan = getRequiredTranslationPlan(bookPage, showCover);
        const missingPlan = CORE_TRANSLATION_SEGMENTS.reduce((acc, key) => {
            acc[key] = Boolean(requiredPlan[key] && !loadedSegmentsRef.current[key]);
            return acc;
        }, {});

        const missingCoreSegments = CORE_TRANSLATION_SEGMENTS.filter((key) => missingPlan[key]);
        const hasMissingCore = missingCoreSegments.length > 0;
        if (!hasMissingCore) {
            resetTranslationProgress();
            return () => {
                cancelled = true;
            };
        }

        if (!translationProgressStartedAtRef.current) {
            translationProgressStartedAtRef.current = performance.now();
        }
        setTranslationLoadProgress((prev) => ({
            active: true,
            loaded: 0,
            total: missingCoreSegments.length,
            uiProgress: Math.max(0.1, prev.uiProgress || 0),
        }));
        startGuidedTranslationProgress();

        (async () => {
            const settledSegments = new Set();

            const onSegmentSettled = (segmentKey) => {
                if (cancelled || activeLangRef.current !== normalizedLang || !missingPlan[segmentKey] || settledSegments.has(segmentKey)) {
                    return;
                }

                settledSegments.add(segmentKey);
                setTranslationLoadProgress((prev) => {
                    if (!prev.active) {
                        return prev;
                    }
                    const actualProgress = Number(((settledSegments.size / missingCoreSegments.length) * 100).toFixed(1));
                    const nextLoaded = Math.min(prev.total, prev.loaded + 1);
                    return {
                        ...prev,
                        loaded: nextLoaded,
                        uiProgress: Math.max(prev.uiProgress, actualProgress),
                    };
                });
            };

            const applyLoadedSegments = (plan, translatedBundle) => {
                if (plan.loadQuran) {
                    loadedSegmentsRef.current.loadQuran = true;
                    if (translatedBundle?.translation) {
                        setTranslation(translatedBundle.translation);
                    }
                }

                if (plan.loadCover) {
                    loadedSegmentsRef.current.loadCover = true;
                    if (translatedBundle?.coverData) {
                        setCoverData(translatedBundle.coverData);
                    }
                }

                if (plan.loadIntro) {
                    loadedSegmentsRef.current.loadIntro = true;
                    if (translatedBundle?.introduction) {
                        setTranslationIntro(translatedBundle.introduction);
                    }
                }

                if (plan.loadAppendices) {
                    loadedSegmentsRef.current.loadAppendices = true;
                    if (translatedBundle?.appendices) {
                        setTranslationAppx(translatedBundle.appendices);
                    }
                }

                if (plan.loadApplication) {
                    loadedSegmentsRef.current.loadApplication = true;
                    if (translatedBundle?.application) {
                        setTranslationApplication(translatedBundle.application);
                    }
                }
            };

            const shouldPrioritizeCover = Boolean(showCover && missingPlan.loadCover);
            if (shouldPrioritizeCover) {
                const coverFirstPlan = {
                    loadQuran: false,
                    loadCover: true,
                    loadIntro: false,
                    loadAppendices: false,
                    loadApplication: false,
                };
                const coverFirstBundle = await loadCoreTranslations(normalizedLang, coverFirstPlan, onSegmentSettled);
                if (cancelled || activeLangRef.current !== normalizedLang) {
                    return;
                }
                applyLoadedSegments(coverFirstPlan, coverFirstBundle);

                await new Promise((resolve) => {
                    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
                        window.requestAnimationFrame(() => resolve());
                        return;
                    }
                    setTimeout(resolve, 0);
                });
                if (cancelled || activeLangRef.current !== normalizedLang) {
                    return;
                }
            }

            const remainingPlan = CORE_TRANSLATION_SEGMENTS.reduce((acc, key) => {
                const skipCover = shouldPrioritizeCover && key === 'loadCover';
                acc[key] = Boolean(missingPlan[key] && !skipCover);
                return acc;
            }, {});

            if (Object.values(remainingPlan).some(Boolean)) {
                const remainingBundle = await loadCoreTranslations(normalizedLang, remainingPlan, onSegmentSettled);
                if (cancelled || activeLangRef.current !== normalizedLang) {
                    return;
                }
                applyLoadedSegments(remainingPlan, remainingBundle);
            }

            stopTranslationProgressTimer();
            setTranslationLoadProgress((prev) => ({
                ...prev,
                active: true,
                loaded: missingCoreSegments.length,
                total: missingCoreSegments.length,
                uiProgress: 100,
            }));

            const elapsed = performance.now() - translationProgressStartedAtRef.current;
            const remainingVisibleMs = Math.max(0, TRANSLATION_PROGRESS_MIN_VISIBLE_MS - elapsed);
            if (remainingVisibleMs > 0) {
                await new Promise((resolve) => window.setTimeout(resolve, remainingVisibleMs));
            }
            await new Promise((resolve) => window.setTimeout(resolve, TRANSLATION_PROGRESS_FINISH_HOLD_MS));
            if (cancelled || activeLangRef.current !== normalizedLang) {
                return;
            }

            resetTranslationProgress();
        })();

        return () => {
            cancelled = true;
        };
    }, [lang, bookPage, showCover, contentRevisionTick, loadCoreTranslations, getRequiredTranslationPlan, isEnglishLanguage, resetTranslationProgress, startGuidedTranslationProgress, stopTranslationProgressTimer]);

    useEffect(() => {
        let cancelled = false;
        const normalizedLang = (lang || "").toLowerCase();

        if (!normalizedLang || isEnglishLanguage(normalizedLang)) {
            return () => {
                cancelled = true;
            };
        }

        const timer = window.setTimeout(async () => {
            if (cancelled || activeLangRef.current !== normalizedLang) {
                return;
            }

            const requiredPlan = getRequiredTranslationPlan(bookPage, showCover);
            const backgroundPlan = CORE_TRANSLATION_SEGMENTS.reduce((acc, key) => {
                const isNonPriorityForCurrentView = !requiredPlan[key];
                const isAlreadyLoading = key === 'loadIntro' ? Boolean(introLoadPromiseRef.current) : false;
                acc[key] = Boolean(isNonPriorityForCurrentView && !loadedSegmentsRef.current[key] && !isAlreadyLoading);
                return acc;
            }, {});

            if (!Object.values(backgroundPlan).some(Boolean)) {
                return;
            }

            const translatedBundle = await loadCoreTranslations(normalizedLang, backgroundPlan);
            if (cancelled || activeLangRef.current !== normalizedLang) {
                return;
            }

            if (backgroundPlan.loadCover) {
                loadedSegmentsRef.current.loadCover = true;
                if (translatedBundle?.coverData) {
                    setCoverData(translatedBundle.coverData);
                }
            }

            if (backgroundPlan.loadIntro) {
                loadedSegmentsRef.current.loadIntro = true;
                if (translatedBundle?.introduction) {
                    setTranslationIntro(translatedBundle.introduction);
                }
            }

            if (backgroundPlan.loadAppendices) {
                loadedSegmentsRef.current.loadAppendices = true;
                if (translatedBundle?.appendices) {
                    setTranslationAppx(translatedBundle.appendices);
                }
            }
        }, 420);

        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [lang, bookPage, showCover, contentRevisionTick, loadCoreTranslations, getRequiredTranslationPlan, isEnglishLanguage]);

    useEffect(() => {
        const normalizedLang = (lang || "").toLowerCase();

        if (!normalizedLang || isEnglishLanguage(normalizedLang)) {
            return;
        }

        if (!translation || loadedSegmentsRef.current.loadMap || mapLoadPromiseRef.current) {
            return;
        }

        mapLoadPromiseRef.current = (async () => {
            const translatedMap = await loadMapTranslation(normalizedLang);
            if (activeLangRef.current !== normalizedLang) {
                return;
            }

            loadedSegmentsRef.current.loadMap = true;
            if (translatedMap) {
                setTranslationMap(translatedMap);
            }
        })().finally(() => {
            mapLoadPromiseRef.current = null;
        });
    }, [lang, translation, isEnglishLanguage, loadMapTranslation]);

    useEffect(() => {
        if (isAppendix) {
            setBookPage(397);
        }
    }, [isAppendix]);

    useEffect(() => () => {
        stopTranslationProgressTimer();
    }, [stopTranslationProgressTimer]);

    useEffect(() => () => {
        if (didYouMeanProgressResetTimerRef.current) {
            window.clearTimeout(didYouMeanProgressResetTimerRef.current);
            didYouMeanProgressResetTimerRef.current = null;
        }
        didYouMeanProgressTargetRef.current = 0;
        stopDidYouMeanProgressTimer();
    }, [stopDidYouMeanProgressTimer]);

    const hideCover = () => {
        setShowCover(false);
    };

    const translationProgressPercent = Math.max(0, Math.min(100, translationLoadProgress.uiProgress || 0));
    const didYouMeanProgressPercent = Math.max(0, Math.min(100, didYouMeanLoadProgress.uiProgress || 0));
    const isTranslationProgressActive = translationLoadProgress.active || translationProgressPercent > 0;
    const isDidYouMeanProgressActive = didYouMeanLoadProgress.active || didYouMeanProgressPercent > 0;
    const isDidYouMeanBuildBusy = Boolean(didYouMeanLoadProgress.active);
    const contentFetchPercent = Math.max(0, Math.min(100, contentFetchProgress.uiProgress || 0));
    const isContentFetchActive = contentFetchProgress.active || contentFetchPercent > 0;
    // Several background tasks can be running at once. They report separately and the reader is
    // shown one bar that only moves forward; see BackgroundProgress.
    backgroundRunRef.current = followBackgroundRun(backgroundRunRef.current, {
        translation: isTranslationProgressActive ? translationProgressPercent : null,
        didYouMean: isDidYouMeanProgressActive ? didYouMeanProgressPercent : null,
        contentFetch: isContentFetchActive ? contentFetchPercent : null,
    });
    const isBackgroundWorkActive = backgroundRunRef.current !== IDLE_BACKGROUND_RUN;
    const backgroundWorkPercent = backgroundRunRef.current.percent;
    const normalizedLangForFont = (lang || '').toLowerCase();
    const shouldUsePersianSans = normalizedLangForFont === 'fa' && font !== 'font-serif';
    const tamilFontClassName = isTamil(normalizedLangForFont)
        ? (font === 'font-serif' ? 'font-tamil-serif' : 'font-tamil')
        : '';
    // A screen that is not a phone lets the reading text take its larger steps. Folding a device
    // open or shut changes the answer, and that arrives as a resize.
    const [largeScreen, setLargeScreen] = useState(isLargeScreen);
    useEffect(() => {
        const update = () => setLargeScreen(isLargeScreen());
        update();
        window.addEventListener('resize', update);
        return () => window.removeEventListener('resize', update);
    }, []);

    // Read by the reading text (index.css); nothing else looks at them, except the search screen,
    // which takes the growth: the same choice, but never under 1, since its texts are small as
    // they are. The other ones are the same choice in the steps of the scripts that are not the
    // reader's own, for text shown in them.
    const readingSizeOffset = readingSizeChoice ?? startingReadingOffset(lang, systemTextScale);
    const readingScale = getReadingScale(lang, readingSizeOffset);
    const readingSizeStyle = {
        '--reading-scale': readingScale,
        '--reading-growth': getReadingGrowth(lang, readingSizeOffset),
        '--reading-scale-latin': getReadingScale('en', readingSizeOffset),
        '--reading-scale-fa': getReadingScale('fa', readingSizeOffset),
        '--reading-scale-ta': getReadingScale('ta', readingSizeOffset),
    };

    return (
        <div
            className={`Root select-none flex flex-col h-screen ${font} ${shouldUsePersianSans ? 'font-vazirmatn' : ''} ${tamilFontClassName} ${largeScreen ? 'large-screen' : ''} ${readingScale > 1 ? 'reading-enlarged' : ''}`}
            style={readingSizeStyle}>
            {showCover && <Cover onCoverSeen={hideCover} coverData={coverData} lang={lang} onChangeLanguage={onChangeLanguage} />}
            {!showCover && <Book
                incomingSearch={isSearch ? isSearch : false}
                incomingAppendix={isAppendix ? isAppendix : false}
                incomingAppendixNumber={id ? (id > 0 && id < 39) ? id : 1 : 1}
                onChangeFont={onChangeFont}
                font={font}
                onChangeReadingSize={onChangeReadingSize}
                readingSizeOffset={readingSizeOffset}
                onChangeColor={onChangeColor}
                colors={colors} theme={theme}
                translationApplication={translationApplication}
                introductionContent={translationIntro}
                quranData={getBaseQuran()}
                map={translationMap}
                appendicesContent={translationAppx}
                translation={translation}
                onChangeLanguage={onChangeLanguage}
                onPageChange={onBookPageChange}
                onIntroTranslationNeeded={onIntroTranslationNeeded}
                isBackgroundWorkActive={isBackgroundWorkActive}
                backgroundWorkProgress={backgroundWorkPercent}
                isDidYouMeanBuildBusy={isDidYouMeanBuildBusy}
                direction={(languages[lang] && languages[lang]["dir"]) ? languages[lang]["dir"] : 'ltr'}
            />}
        </div>
    );
}

export default Root;
