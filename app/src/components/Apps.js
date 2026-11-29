import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { mapAppendices } from '../utils/Mapper';
import Picture4and5 from '../specials/Picture4and5';
import Picture10 from '../specials/Picture10';
import Picture22 from '../specials/Picture22';
import { loadHyphenCachedIndex } from '../utils/Generator';
import {
    applyCachedHyphenationToText,
    buildHyphenBreakMapFromSerializedIndex,
    buildHyphenProtectedTokenSetFromSerializedIndex,
    hyphenateReactNode,
    isHyphenCacheLanguage,
} from '../utils/Hyphenation';
import { IslandSpacer } from '../hooks/IslandClearance';

const Apps = ({ colors, theme, translationApplication, parseReferences, appendices, selected, restoreAppText, refToRestore, refToJump, referenceToRestore, direction, upt, autoHyphenation = true }) => {

    const lang = localStorage.getItem("lang");
    const normalizedLang = String(lang || '').toLowerCase();
    const isPersian = lang === "fa";
    const containerRef = useRef(null);
    const appendixRef = useRef({});

    const images = require.context('../assets/pictures/', false, /\.jpg$/);

    const textRef = useRef({});

    const [isRefsReady, setIsRefsReady] = useState(false);
    const [notify, setNotify] = useState(null);
    const notifyTimeoutRef = useRef(null);
    const [hyphenBreakMap, setHyphenBreakMap] = useState(() => new Map());
    const [hyphenProtectedTokens, setHyphenProtectedTokens] = useState(() => new Set());
    const [hyphenLanguage, setHyphenLanguage] = useState(normalizedLang || 'en');
    const hyphenClassName = autoHyphenation ? 'hyphens-auto' : 'hyphens-none';
    const baseTextColor = theme === 'leaf'
        ? colors[theme]["text"]["on-deep"]
        : colors[theme]["text"]["middle"];
    const baseSoftTextColor = theme === 'leaf'
        ? colors[theme]["text"]["on-deep-soft"]
        : colors[theme]["text"]["logger"];
    const baseMutedTextColor = theme === 'leaf'
        ? colors[theme]["text"]["on-deep-soft"]
        : colors[theme]["text"]["bottom"];

    const mapAppendicesData = useCallback((appendices) => {
        return mapAppendices(appendices, translationApplication);
    }, [translationApplication]);

    // Derived from the appendices themselves, so it is computed while rendering. Assigning it
    // from an effect meant the page painted once with nothing in it.
    const appendixMap = useMemo(() => mapAppendicesData(appendices), [appendices, mapAppendicesData]);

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
        if (selected && isRefsReady) {
            setTimeout(() => {
                if (restoreAppText.current && refToRestore.current && textRef.current[refToRestore.current]) {
                    textRef.current[refToRestore.current].scrollIntoView({ behavior: 'smooth', block: 'center' });
                    startRestoreFeedback(refToRestore.current);
                    restoreAppText.current = null;
                } else if (refToJump.current && textRef.current[refToJump.current]) {
                    textRef.current[refToJump.current].scrollIntoView({ behavior: 'smooth', block: 'center' });
                    startRestoreFeedback(refToJump.current);
                } else {
                    if (appendixRef.current && appendixRef.current[`appendix-${selected}`] && isRefsReady) {
                        appendixRef.current[`appendix-${selected}`].scrollIntoView({ behavior: 'smooth' });
                    }
                }
            }, 266);
        }
    }, [selected, restoreAppText, refToRestore, refToJump, isRefsReady, textRef, upt, startRestoreFeedback]);

    useEffect(() => () => {
        clearTimeout(notifyTimeoutRef.current);
    }, []);

    const handleRefsReady = () => {
        setIsRefsReady(true);
    };

    const handleClick = useCallback((_e, n, i) => {
        refToRestore.current = n + "-" + i;
    }, [refToRestore]);

    const renderTable = useCallback((tableData, appno, key) => {
        const tableRef = tableData.ref;
        const { title: columnHeaders, values } = tableData;
        const columnCount = columnHeaders.length;
        const rows = [];
        for (let i = 0; i < values.length; i += columnCount) {
            rows.push(values.slice(i, i + columnCount));
        }
        const pulsate = notify === `${appno}-${key}` ? `animate-pulse` : ``;
        const tableTextTheme = isPersian ? `text-2xl md:text-3xl lg:text-4xl xl:text-5xl` : `text-base md:text-lg lg:text-xl `;

        return (
            <div key={key} className={`${colors[theme]["text"]["table-title"]} ${pulsate}`}>
                <div className={` my-4 overflow-x-auto`}>
                    <div
                        ref={(el) => (textRef.current[`${appno}-${key}`] = el)}
                        className={`${colors[theme]["surface"]["bottom"]} w-full rounded text-sm py-2 px-1 text-center `}>
                        {applyHyphenation(tableRef)}
                    </div>
                    <table className={`table-auto w-full ${tableTextTheme} ${colors[theme]["surface"]["bottom"]} border-collapse border-2 ${colors[theme]["border"]["strong"]}`}>
                        <thead>
                            <tr>
                                {(() => {
                                    let pending = 0;
                                    const mergedHeaders = [];
                                    // Process the header cells (table titles) with the merging rule.
                                    for (let i = 0; i < columnHeaders.length; i++) {
                                        if (columnHeaders[i] !== "") {
                                            // A non-empty cell: add any pending merge count from previous empty cells.
                                            const colspan = 1 + pending;
                                            pending = 0;
                                            mergedHeaders.push({
                                                content: columnHeaders[i],
                                                colspan,
                                                cellIndex: i,
                                            });
                                        } else {
                                            // An empty header cell.
                                            // If a non-empty cell follows, accumulate pending.
                                            if (i + 1 < columnHeaders.length && columnHeaders[i + 1].trim() !== "") {
                                                pending++;
                                            } else {
                                                // No valid non-empty neighbor to the right: merge immediately with the previous non-empty header cell.
                                                if (mergedHeaders.length > 0) {
                                                    mergedHeaders[mergedHeaders.length - 1].colspan++;
                                                } else {
                                                    // In case the very first header cell is empty.
                                                    pending++;
                                                }
                                            }
                                        }
                                    }
                                    // If all header cells are empty, create one cell spanning all columns.
                                    if (mergedHeaders.length === 0) {
                                        mergedHeaders.push({
                                            content: "",
                                            colspan: columnHeaders.length,
                                            cellIndex: 0,
                                        });
                                    }
                                    return mergedHeaders.map((header, index) => (
                                        <th key={`header-${index}`}
                                            colSpan={header.colspan}
                                            className={`border ${colors[theme]["border"]["strong"]} p-2 text-balance`}>
                                            {applyHyphenation(header.content)}
                                        </th>
                                    ));
                                })()}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row, rowIndex) => {
                                // Process the row into a set of cells that include colspan values.
                                // The idea: as we iterate over the row, if a cell is non-empty, render it
                                // with any accumulated pending merges from previous empty cells.
                                // If a cell is empty and a non-empty cell follows, we “accumulate” a pending count;
                                // otherwise, if no non-empty cell follows, merge it immediately into the previous cell.
                                let pending = 0;
                                const renderedCells = [];

                                for (let i = 0; i < row.length; i++) {
                                    if (row[i] !== "") {
                                        // This is a non-empty cell.
                                        // Add any pending empty cells to its colspan.
                                        const colspan = 1 + pending;
                                        pending = 0;
                                        renderedCells.push({
                                            content: row[i],
                                            colspan,
                                            // Store the original cell index for key/ref purposes.
                                            cellIndex: i,
                                        });
                                    } else {
                                        // The cell is empty.
                                        // Check if the next cell exists and is non-empty.
                                        if (i + 1 < row.length && row[i + 1].trim() !== "") {
                                            // Defer merging with the next non-empty cell.
                                            pending++;
                                        } else {
                                            // No valid non-empty neighbor to the right: merge immediately with the previous non-empty cell.
                                            if (renderedCells.length > 0) {
                                                renderedCells[renderedCells.length - 1].colspan++;
                                            } else {
                                                // In case this is the first cell (and it's empty), we accumulate pending;
                                                // when the next non-empty cell is found, it will inherit the colspan.
                                                pending++;
                                            }
                                        }
                                    }
                                }

                                // If the entire row is empty, then render one empty cell spanning all columns.
                                if (renderedCells.length === 0) {
                                    renderedCells.push({
                                        content: "",
                                        colspan: columnCount,
                                        cellIndex: 0,
                                    });
                                }
                                return (
                                    <tr key={`row-${rowIndex}`}>
                                        {renderedCells.map((cell, renderedIndex) => (
                                            <td key={`cell-${rowIndex}-${renderedIndex}`}
                                                colSpan={cell.colspan}
                                                ref={(el) => (textRef.current[`${appno}-${key}-${rowIndex}-${cell.cellIndex}`] = el)}
                                                onClick={(e) => handleClick(e, appno, `${key}-${rowIndex}-${cell.cellIndex}`)}
                                                className={`text-center p-2 ${/^\s+$/.test(cell.content) ? `` : `border ${colors[theme]["border"]["strong"]} border-opacity-25 `} ${((cell.cellIndex === 0 && row.length > 3) || (cell.cellIndex === row.length - 1 && row.length > 3) || (cell.content.includes('x') && /\d+ x/.test(cell.content))) ? ` text-nowrap ` : ` break-words `} `}>
                                                {parseReferencesWithHyphen(cell.content, `${appno}-${key}-${rowIndex}-${cell.cellIndex}`, null, {
                                                    onReferenceTokenClick: handleReferenceTokenClick,
                                                    getReferenceTokenColorClass,
                                                })}
                                            </td>
                                        ))}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </div>
        );
    }, [colors, theme, parseReferencesWithHyphen, notify, isPersian, handleClick, applyHyphenation, handleReferenceTokenClick, getReferenceTokenColorClass]);

    // The page keeps the sizes it always had (textTheme, below), which its tables and pictures
    // still inherit. Its paragraphs and evidence boxes follow the reading size; its titles take
    // the ladder's size but stay as they are when the reader changes the size, because they
    // stay stuck to the top of the screen (index.css).
    const paragraphTextTheme = isPersian ? `rl rl-fa-app` : `rl rl-main`;
    const titleTextTheme = isPersian ? `rl rl-fa-apptitle rl-fixed` : `rl rl-apptitle rl-fixed`;

    const renderContentItem = (appno, item, index) => {
        switch (item.type) {
            case 'title':

                const appx = translationApplication ? translationApplication.appendix : "Appendix";
                const isAppendixTitle = new RegExp(appx + "\\s*(\\d+)", "i").test(item.content);
                const pulsateTitle = notify === `${appno}-${index}` ? `animate-pulse` : ``;

                return (
                    <div
                        key={`app-${appno}-${item.type}-${item.order}`}
                        dir={direction}
                        className={`${isAppendixTitle ? `island-aside-even px-2 pb-1 pt-2.5 ${baseMutedTextColor}` : `${pulsateTitle} island-aside-even sticky app-sticky-sub px-2 pb-1 pt-2 ${baseTextColor}`} ${titleTextTheme} flex items-center justify-center text-center  font-semibold  ${colors[theme]["surface"]["base"]} `}
                        ref={isAppendixTitle ? (el) => appendixRef.current[`appendix-${item.content.match(/\d+/)[0]}`] = el : (el) => textRef.current[appno + "-" + index] = el}>
                        {applyHyphenation(item.content)}
                    </div>
                );
            case 'text':
                const pulsate = notify === `${appno}-${index}` ? `animate-pulse` : ``;
                return (
                    <div
                        lang={lang}
                        dir={direction}
                        key={`app-${appno}-${item.type}-${item.order}`}
                        ref={(el) => textRef.current[appno + "-" + index] = el}
                        onClick={(e) => handleClick(e, appno, index)}
                        className={`rounded ${colors[theme]["surface"]["top"]} ${colors[theme]["text"]["top"]} p-0.5 mb-1 flex w-full text-justify ${paragraphTextTheme} ${hyphenClassName} ${pulsate}`}>
                        <div className={`overflow-x-auto`}>
                            <p className={`px-1 break-words`}>
                                {parseReferencesWithHyphen(item.content, appno + "-" + index, null, {
                                    onReferenceTokenClick: handleReferenceTokenClick,
                                    getReferenceTokenColorClass,
                                })}
                            </p>
                        </div>
                    </div>
                );
            case 'evidence':
                const evidenceTextTheme = isPersian ? `rl rl-fa-app` : `rl rl-small`;

                return (
                    <div
                        dir={direction}
                        key={`app-${appno}-${item.type}-${item.order}`}
                        ref={(el) => textRef.current[appno + "-" + index] = el}
                        onClick={(e) => handleClick(e, appno, index)}
                        className={`${colors[theme]["surface"]["bottom"]} ${colors[theme]["text"]["table-title"]} rounded ${evidenceTextTheme} p-3 border my-3 ${colors[theme]["border"]["strong"]}`}>
                        {Object.entries(item.content.lines).map(([lineKey, lineValue]) => (
                            <p key={`${lineKey}`} className={`whitespace-pre-wrap text-justify my-2`}>
                                {parseReferencesWithHyphen(lineValue, appno + "-" + index, null, {
                                    onReferenceTokenClick: handleReferenceTokenClick,
                                    getReferenceTokenColorClass,
                                })}
                            </p>
                        ))}
                        {item.content.ref.length > 0 && (
                            <p>
                                {parseReferencesWithHyphen("[" + item.content.ref.join(', ') + "]", appno + "-" + index, null, {
                                    onReferenceTokenClick: handleReferenceTokenClick,
                                    getReferenceTokenColorClass,
                                })}
                            </p>
                        )}
                    </div>
                );
            case 'picture':
                if (!item.content.no) return;
                const no = parseInt(item.content.no);
                const imageUrl = images(`./${no}.jpg`);

                // SPECIAL RENDER FOR PICTURE 4 and 5
                if (no === 4) {
                    return (
                        <Picture4and5
                            key={`picture-${index}`}
                            item={item}
                            colors={colors}
                            theme={theme}
                        />
                    );
                }
                if (no === 5) return;

                // SPECIAL RENDER FOR PICTURE 10
                if (no === 10) {
                    return (
                        <Picture10
                            key={`picture-${index}`}
                            item={item}
                            imageUrl={imageUrl}
                            colors={colors}
                            theme={theme}
                        />
                    );
                }
                // SPECIAL RENDER FOR PICTURE 22
                if (parseInt(item.content.no) === 22) {
                    return (
                        <Picture22
                            key={`picture-${index}`}
                            item={item}
                            lang={lang}
                            direction={direction}
                            colors={colors}
                            theme={theme}
                            parseReferences={(value, from, controller = null) => parseReferencesWithHyphen(value, from, controller, {
                                onReferenceTokenClick: handleReferenceTokenClick,
                                getReferenceTokenColorClass,
                            })}
                            textRef={textRef}
                            appno={appno}
                            handleClick={handleClick}
                        />
                    );
                }
                return (
                    <div key={`picture-${index}`} className={`flex flex-col flex-1 items-center justify-center w-full px-1 mb-2`}>
                        <div className={`rounded  flex justify-center`}>
                            <img src={imageUrl} alt={imageUrl} className={`object-center`} />
                        </div>
                        {item.content.text && (
                            <div className={`${baseSoftTextColor} w-full text-base flex justify-center`}>
                                <div className={`p-2`}>{applyHyphenation(item.content.text)}</div>
                            </div>
                        )}
                    </div>
                );
            case 'table':
                return renderTable(item.content, appno, index);
            default:
                return (
                    <div key={`unknown-${index}`} className={`${baseSoftTextColor} flex flex-1 items-center justify-center w-full`}>
                        {translationApplication?.unrecognizedData}
                    </div>
                );
        }
    };

    const renderAppendices = () => {
        const appendixContent = appendixMap[selected]?.content || [];
        let groups = [];
        let currentGroup = [];

        appendixContent.forEach((item, index) => {
            if (item.type === 'title' || index === 0) {
                if (currentGroup.length > 0) {
                    groups.push(currentGroup);
                }
                currentGroup = [renderContentItem(selected, item, `${item.type}-${item.key}-${item.order}`)];
            } else {
                currentGroup.push(renderContentItem(selected, item, `${item.type}-${item.key}-${item.order}`));
            }
        });
        if (currentGroup.length > 0) {
            groups.push(currentGroup);
        }
        const spacerGroup = groups.length > 1 ? 1 : 0;

        return (
            <div className={``} key={selected} ref={() => handleRefsReady()}>
                {groups.map((group, groupIndex) => (
                    <div key={`group-${groupIndex}`} className={`${groupIndex === 0 ? `main-group sticky -top-0.5 z-10 shadow-md` : `group px-1`}`}>
                        {/* The appendix's number and its first title stand beside a camera island
                            if there is one; the text starts below it. */}
                        {groupIndex === spacerGroup
                            ? [group[0], <IslandSpacer key="island-spacer" />, ...group.slice(1)]
                            : group.map((element) => element)}
                    </div>
                ))}
            </div>
        );
    };

    const textTheme = isPersian ? `text-2xl md:text-3xl lg:text-4xl xl:text-5xl` : `text-lg md:text-xl lg:text-2xl `;

    return (
        <div
            className={`h-full w-full relative overflow-y-auto pb-10 md:pb-14 ${baseTextColor} ${textTheme} select-text`}>
            <div ref={containerRef}>
                {renderAppendices()}
                {!isRefsReady &&
                    <div className={`absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 flex ${baseMutedTextColor} select-none`}>
                        <svg className={`animate-spin -ml-1 mr-3 h-5 w-5 text-white`} xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                            <circle className={`opacity-25`} cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                            <path className={`opacity-75`} fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                        </svg>
                        {translationApplication?.loading}
                    </div>
                }

            </div>
        </div>
    );
};

export default Apps;
