import React, { useState, useEffect, useRef, useCallback } from 'react';
import { animated } from '@react-spring/web';
import Graph1 from '../specials/Graph1';
import Graph2 from '../specials/Graph2';
import { NextPagerIndicator, useNextPagerController } from '../hooks/NextPager';
import { loadHyphenCachedIndex } from '../utils/Generator';
import {
    applyCachedHyphenationToText,
    buildHyphenBreakMapFromSerializedIndex,
    buildHyphenProtectedTokenSetFromSerializedIndex,
    hyphenateReactNode,
    isHyphenCacheLanguage,
} from '../utils/Hyphenation';
import { IslandSpacer } from '../hooks/IslandClearance';

const Intro = ({
    colors,
    theme,
    translationApplication,
    parseReferences,
    introduction,
    currentPage,
    restoreIntroText,
    refToRestore,
    refToJump,
    referenceToRestore,
    direction,
    upt,
    autoHyphenation = true,
    onEndOverscrollNext,
    onOverscrollProgressChange,
}) => {

    const lang = localStorage.getItem("lang");
    const normalizedLang = String(lang || '').toLowerCase();
    const isPersian = lang === "fa";
    const images = require.context('../assets/pictures/', false, /\.jpg$/);
    const scrollContainerRef = useRef(null);
    const introRef = useRef(null);
    const [isRefsReady, setIsRefsReady] = useState(false);
    const textRememberRef = useRef({});
    const [notify, setNotify] = useState(null);
    const notifyTimeoutRef = useRef(null);
    const [hyphenBreakMap, setHyphenBreakMap] = useState(() => new Map());
    const [hyphenProtectedTokens, setHyphenProtectedTokens] = useState(() => new Set());
    const [hyphenLanguage, setHyphenLanguage] = useState(normalizedLang || 'en');
    const hyphenClassName = autoHyphenation ? 'hyphens-auto' : 'hyphens-none';
    const baseTextColor = theme === 'leaf'
        ? colors[theme]["text"]["on-deep"]
        : colors[theme]["text"]["middle"];
    const baseContentTextColor = theme === 'leaf'
        ? colors[theme]["text"]["on-deep"]
        : colors[theme]["text"]["top"];
    const baseSoftTextColor = theme === 'leaf'
        ? colors[theme]["text"]["on-deep-soft"]
        : colors[theme]["text"]["logger"];
    const baseLoadingTextColor = theme === 'leaf'
        ? colors[theme]["text"]["on-deep-soft"]
        : colors[theme]["text"]["bottom"];
    const {
        overscrollPull,
        overscrollAwaitingTap,
        overscrollProgressAnimated,
        overscrollLiftAnimated,
        handleContainerScroll,
        handleTouchStart,
        handleTouchMove,
        handleTouchEnd,
        handleWheel,
        handleIndicatorTap,
    } = useNextPagerController({
        scrollContainerRef,
        selectedPage: currentPage,
        onEndOverscrollNext,
        onOverscrollProgressChange,
    });
    const nextPagerIndicatorLabel = translationApplication?.nextPager
        || translationApplication?.nextPage
        || translationApplication?.next
        || translationApplication?.continue
        || 'Sonraki sayfaya geç';

    useEffect(() => {
        let isCancelled = false;

        const loadHyphenCache = async () => {
            if (!autoHyphenation || !isHyphenCacheLanguage(normalizedLang)) {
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
    }, [normalizedLang, autoHyphenation]);

    const applyHyphenation = useCallback((value) => {
        if (typeof value !== 'string') {
            return value;
        }

        if (!autoHyphenation) {
            return value;
        }

        return applyCachedHyphenationToText(value, hyphenLanguage, hyphenBreakMap, hyphenProtectedTokens);
    }, [hyphenBreakMap, hyphenLanguage, hyphenProtectedTokens, autoHyphenation]);

    const parseReferencesWithHyphen = useCallback((value, from, controller = null, options = null) => {
        const parsed = parseReferences(value, from, controller, options);
        if (!autoHyphenation) {
            return parsed;
        }
        return hyphenateReactNode(parsed, applyHyphenation);
    }, [parseReferences, applyHyphenation, autoHyphenation]);

    const startRestoreFeedback = useCallback((target) => {
        clearTimeout(notifyTimeoutRef.current);
        setNotify(target);
        notifyTimeoutRef.current = setTimeout(() => {
            setNotify(null);
        }, 5350);
    }, []);

    const handleReferenceTokenClick = useCallback((type, value, from, tokenId) => {
        if (
            !referenceToRestore
            || typeof from !== 'string'
            || typeof type !== 'string'
            || typeof value !== 'string'
            || typeof tokenId !== 'string'
        ) {
            return;
        }

        referenceToRestore.current = { type, value, from, tokenId };
    }, [referenceToRestore]);

    const getReferenceTokenColorClass = useCallback((type, value, from, tokenId) => {
        const activeToken = referenceToRestore?.current;
        if (
            notify === from
            && activeToken?.type === type
            && activeToken?.value === value
            && activeToken?.from === from
            && activeToken?.tokenId === tokenId
        ) {
            return colors[theme]["accent"]["on-light"];
        }

        return 'text-sky-500';
    }, [colors, notify, referenceToRestore, theme]);

    useEffect(() => {
        if (currentPage && isRefsReady) {
            setTimeout(() => {
                if (restoreIntroText.current && refToRestore.current && textRememberRef.current[refToRestore.current]) {
                    textRememberRef.current[refToRestore.current].scrollIntoView({ behavior: 'smooth', block: 'center' });
                    startRestoreFeedback(refToRestore.current);
                    restoreIntroText.current = false;
                } else if (refToJump && textRememberRef.current[refToJump.current]) {
                    textRememberRef.current[refToJump.current].scrollIntoView({ behavior: 'smooth', block: 'center' });
                    startRestoreFeedback(refToJump.current);
                } else {
                    if (introRef && isRefsReady) {
                        introRef.current.scrollIntoView({ behavior: 'smooth' });
                    }
                }
            }, 38);
        }
    }, [currentPage, restoreIntroText, refToRestore, refToJump, isRefsReady, textRememberRef, upt, startRestoreFeedback]);

    useEffect(() => () => {
        clearTimeout(notifyTimeoutRef.current);
    }, []);

    const handleRefsReady = () => {
        setIsRefsReady(true);
    };

    const handleRefClick = (_e, i) => {
        refToRestore.current = "intro-" + i;
    };

    const renderIntroduction = () => {

        const introContent = [];

        const currentPageData = introduction ? introduction.find(iterator => iterator.page === currentPage) : null;


        if (!currentPageData || !currentPageData.titles) {
            return <div className={`${baseSoftTextColor} flex flex-1 items-center justify-center w-full text-xl`}>
                <svg className={`animate-spin -ml-1 mr-3 h-5 w-5 text-white`} xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                    <circle className={`opacity-25`} cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className={`opacity-75`} fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                </svg>
                {translationApplication?.loading}
            </div>;
        }

        Object.entries(currentPageData.titles).forEach(([key, value]) => {
            introContent.push({ type: 'titles', content: value, order: parseInt(key) });
        });

        Object.entries(currentPageData.text).forEach(([key, value]) => {
            introContent.push({ type: 'text', content: value, order: parseInt(key) });
        });

        Object.entries(currentPageData.evidence).forEach(([key, value]) => {
            introContent.push({ type: 'evidence', content: value, order: parseInt(key) });
        });

        if (currentPageData.picture) {
            Object.entries(currentPageData.picture).forEach(([key, value]) => {
                introContent.push({ type: 'picture', no: value["no"], order: parseInt(key), text: value["text"] });
            });
        }

        introContent.sort((a, b) => a.order - b.order);
        // The page keeps the sizes it always had (textTheme), which the graphs and pictures on it
        // still inherit. Its paragraphs, titles and evidence boxes follow the reading size
        // (index.css).
        const textTheme = isPersian ? `text-3xl md:text-4xl lg:text-5xl` : `text-lg md:text-xl lg:text-2xl `;
        const paragraphTextTheme = isPersian ? `rl rl-fa-main` : `rl rl-main`;
        const smallTextTheme = isPersian ? `rl rl-fa-small` : `rl rl-small`;
        const renderContent = introContent.map((item, index) => {
            if (item.type === 'titles') {
                const bsml = translationApplication.bsml.toLocaleLowerCase(lang);
                const hasBesmele = item.content.toLocaleLowerCase(lang).search(bsml) !== -1;
                const pulsate = notify === `intro-${item.type}-${item.order}` ? `animate-pulse` : ``;

                return (
                    <div
                        key={`title-${index}`}
                        dir={direction}
                        ref={(el) => textRememberRef.current["intro-" + item.type + "-" + item.order] = el}
                        className={hasBesmele ? `select-none w-full my-1.5 py-1.5 px-2.5 text-neutral-900 rounded ${paragraphTextTheme} bg-gradient-to-r ${direction === 'rtl' ? ` from-sky-500 to-cyan-300` : ` from-cyan-300 to-sky-500`} besmele` : `${pulsate} select-text w-full flex items-center justify-center text-center p-2 font-semibold ${baseTextColor}  whitespace-pre-line ${item.order === 0 ? "rl rl-h1 font-bold" : " rl rl-h3"}`}>
                        <h2>{applyHyphenation(item.content)}</h2>
                    </div>
                );
            } else if (item.type === 'text') {
                const pulsate = notify === `intro-${item.type}-${item.order}` ? `animate-pulse` : ``;
                return (
                    <div
                        lang={lang}
                        dir={direction}
                        key={`text-${index}`}
                        ref={(el) => textRememberRef.current["intro-" + item.type + "-" + item.order] = el}
                        onClick={(e) => handleRefClick(e, item.type + "-" + item.order)}
                        className={`select-text rounded ${colors[theme]["surface"]["top"]} ${colors[theme]["text"]["middle"]} p-1 mb-1 flex w-full justify-center ${paragraphTextTheme} ${hyphenClassName} ${pulsate}`}>
                        <p className={`px-0.5 md:px-1`}>
                            {parseReferencesWithHyphen(item.content, "intro-" + item.type + "-" + item.order, null, {
                                onReferenceTokenClick: handleReferenceTokenClick,
                                getReferenceTokenColorClass,
                            })}
                        </p>
                    </div>
                );
            } else if (item.type === 'evidence') {
                // SPECIAL RENDER FOR GRAPH 1
                if (item.content.special && item.content.special.key === 1) {
                    return (
                        <Graph1
                            item={item}
                            lang={lang}
                            direction={direction}
                            colors={colors}
                            theme={theme}
                            translationApplication={translationApplication}
                        />
                    );
                }
                // SPECIAL RENDER FOR GRAPH 2
                else if (item.content.special && item.content.special.key === 2) {
                    return (
                        <Graph2
                            item={item}
                            lang={lang}
                            direction={direction}
                        />
                    );
                }
                return (
                    <div
                        key={`evidence-${index}`}
                        lang={lang}
                        dir={direction}
                        ref={(el) => textRememberRef.current["intro-" + item.type + "-" + item.order] = el}
                        onClick={(e) => handleRefClick(e, item.type + "-" + item.order)}
                        className={`${colors[theme]["surface"]["bottom"]} ${colors[theme]["text"]["table-title"]} rounded ${smallTextTheme} p-3 border my-1.5 ${colors[theme]["border"]["strong"]}`}>
                        {Object.entries(item.content.lines).map(([lineKey, lineValue]) => (
                            <p className={` whitespace-pre-wrap my-1`} key={lineKey}>
                                {parseReferencesWithHyphen(lineValue, "intro-" + item.type + "-" + item.order, null, {
                                    onReferenceTokenClick: handleReferenceTokenClick,
                                    getReferenceTokenColorClass,
                                })}
                            </p>
                        ))}
                        {item.content.ref.length > 0 && (
                            <p>
                                {parseReferencesWithHyphen("[" + item.content.ref.join(', ') + "]", "intro-" + item.type + "-" + item.order, null, {
                                    onReferenceTokenClick: handleReferenceTokenClick,
                                    getReferenceTokenColorClass,
                                })}
                            </p>
                        )}
                    </div>
                );
            } else if (item.type === 'picture') {
                const imageUrl = images(`./${item.no}.jpg`);
                return (
                    <div
                        key={`picture-${index}`}
                        className={` flex flex-col flex-1 items-center justify-center w-full`}>
                        <div className={`rounded  flex justify-center`}>

                            <img
                                src={imageUrl}
                                alt={imageUrl}
                                className={`object-center`}
                            />
                        </div>
                        {item.text && <div className={`${baseSoftTextColor} w-full text-base flex justify-center`}>
                            <div className={`py-2 px-1`}>
                                {applyHyphenation(item.text)}
                            </div>
                        </div>}
                    </div>
                );
            } else {
                return (
                    <div className={`${baseSoftTextColor} flex flex-1 items-center justify-center w-full`}>
                        {translationApplication?.unrecognizedData}
                    </div>
                );
            }
        });

        // The page title stands beside a camera island at the top of the screen; the text starts below it.
        const leadsWithTitle = introContent[0]?.type === 'titles';
        return (
            <div key={`content-${currentPage}-${lang}`} ref={() => handleRefsReady()} className={`${baseContentTextColor} overflow-auto flex-1 p-1 text-justify lg:text-start ${textTheme}`}>
                {leadsWithTitle && <div className="island-aside-even">{renderContent[0]}</div>}
                <IslandSpacer />
                {leadsWithTitle ? renderContent.slice(1) : renderContent}
            </div>
        );
    };

    return (
        <div
            ref={scrollContainerRef}
            onScroll={handleContainerScroll}
            onWheel={handleWheel}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            onTouchCancel={handleTouchEnd}
            className={`h-screen w-full relative overflow-y-auto pb-10 md:pb-14 ${baseTextColor} text-lg md:text-xl lg:text-2xl select-text`}>
            <animated.div
                className="relative z-20 will-change-transform"
                style={{
                    transform: overscrollLiftAnimated.to((lift) => `translate3d(0, ${-lift}px, 0)`),
                }}>
                <div ref={introRef}>
                    {renderIntroduction()}
                    {!isRefsReady &&
                        <div className={`absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 flex ${baseLoadingTextColor} select-none`}>
                            <svg className={`animate-spin -ml-1 mr-3 h-5 w-5 text-white`} xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                                <circle className={`opacity-25`} cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                <path className={`opacity-75`} fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                            </svg>
                            {translationApplication?.loading}
                        </div>
                    }
                </div>
            </animated.div>
            <NextPagerIndicator
                colors={colors}
                theme={theme}
                overscrollAwaitingTap={overscrollAwaitingTap}
                overscrollProgressAnimated={overscrollProgressAnimated}
                overscrollPull={overscrollPull}
                onTap={handleIndicatorTap}
                label={nextPagerIndicatorLabel}
            />
        </div>
    );
};

export default Intro;
