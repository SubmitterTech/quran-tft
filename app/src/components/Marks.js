import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-hot-toast';
import Bookmarks, { BOOKMARK_ORDERS, matchesEntry, sortEntries } from '../utils/Bookmarks';
import { RichNoteEditor, renderRich, renderRichLine, textToRich } from '../utils/RichNote';
import { isLargeScreen } from '../utils/Device';
import { persistSet } from '../utils/Persist';
import ScreenMotion, { useScreenVisit } from '../utils/ScreenMotion';

const ORDER_STORAGE_KEY = 'qurantft-bmo';
const LAST_CLICKED_KEY = 'qurantft-lcb';
// How long the bookmark the reader came back to keeps blinking: three beats of the pulse.
const RECALL_MS = 6000;
// From this width a large screen shows the list and the opened note side by side.
const WIDE_FROM = 840;
// From this width the bar at the bottom of the book is taller.
const TALL_BAR_FROM = 1024;

// Heroicons, 24 px outline.
const ICONS = {
    // bars-arrow-down
    sort: 'M3 4.5h14.25M3 9h9.75M3 13.5h9.75m4.5-4.5v12m0 0-3.75-3.75M17.25 21 21 17.25',
    pencil: 'm16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L6.832 19.82a4.5 4.5 0 0 1-1.897 1.13l-2.685.8.8-2.685a4.5 4.5 0 0 1 1.13-1.897L16.863 4.487Zm0 0L19.5 7.125',
    // arrow-uturn-left and arrow-uturn-right, as the bar at the bottom of the book draws them:
    // the back key of the app. In a right-to-left language it is the one that points right.
    back: 'M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3',
    backRtl: 'M15 15l6-6m0 0l-6-6m6 6H9a6 6 0 000 12h3',
    exportFile: 'M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5',
    importFile: 'M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3',
    accept: 'm20.25 7.5-.625 10.632a2.25 2.25 0 0 1-2.247 2.118H6.622a2.25 2.25 0 0 1-2.247-2.118L3.75 7.5m8.25 3v6.75m0 0-3-3m3 3 3-3M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125Z',
    refuse: 'm20.25 7.5-.625 10.632a2.25 2.25 0 0 1-2.247 2.118H6.622a2.25 2.25 0 0 1-2.247-2.118L3.75 7.5m6 4.125 2.25 2.25m0 0 2.25 2.25M12 13.875l2.25-2.25M12 13.875l-2.25 2.25M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125Z',
};
const COG = [
    'M10.343 3.94c.09-.542.56-.94 1.11-.94h1.093c.55 0 1.02.398 1.11.94l.149.894c.07.424.384.764.78.93.398.164.855.142 1.205-.108l.737-.527a1.125 1.125 0 0 1 1.45.12l.773.774c.39.389.44 1.002.12 1.45l-.527.737c-.25.35-.272.806-.107 1.204.165.397.505.71.93.78l.893.15c.543.09.94.559.94 1.109v1.094c0 .55-.397 1.02-.94 1.11l-.894.149c-.424.07-.764.383-.929.78-.165.398-.143.854.107 1.204l.527.738c.32.447.269 1.06-.12 1.45l-.774.773a1.125 1.125 0 0 1-1.449.12l-.738-.527c-.35-.25-.806-.272-1.203-.107-.398.165-.71.505-.781.929l-.149.894c-.09.542-.56.94-1.11.94h-1.094c-.55 0-1.019-.398-1.11-.94l-.148-.894c-.071-.424-.384-.764-.781-.93-.398-.164-.854-.142-1.204.108l-.738.527c-.447.32-1.06.269-1.45-.12l-.773-.774a1.125 1.125 0 0 1-.12-1.45l.527-.737c.25-.35.272-.806.108-1.204-.165-.397-.506-.71-.93-.78l-.894-.15c-.542-.09-.94-.56-.94-1.109v-1.094c0-.55.398-1.02.94-1.11l.894-.149c.424-.07.765-.383.93-.78.165-.398.143-.854-.108-1.204l-.526-.738a1.125 1.125 0 0 1 .12-1.45l.773-.773a1.125 1.125 0 0 1 1.45-.12l.737.527c.35.25.807.272 1.204.107.397-.165.71-.505.78-.929l.15-.894Z',
    'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
];

const Icon = ({ path, className }) => (
    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true" className={className}>
        {(Array.isArray(path) ? path : [path]).map((d) => <path key={d.slice(0, 12)} strokeLinecap="round" strokeLinejoin="round" d={d} />)}
    </svg>
);

// A formatter is costly to make, and the list asks for the same few again and again.
const formatters = new Map();
const formatter = (name, make) => {
    if (!formatters.has(name)) {
        formatters.set(name, make());
    }
    return formatters.get(name);
};

const dateFormat = (lang, options) => formatter(`date ${lang} ${JSON.stringify(options)}`, () => {
    try {
        return new Intl.DateTimeFormat(lang || undefined, options);
    } catch (_error) {
        return new Intl.DateTimeFormat(undefined, options);
    }
});

const dayFormat = (lang) => formatter(`day ${lang}`, () => {
    try {
        return typeof Intl.RelativeTimeFormat === 'function' ? new Intl.RelativeTimeFormat(lang || undefined, { numeric: 'auto' }) : null;
    } catch (_error) {
        return null;
    }
});

const startOfDay = (time) => {
    const date = new Date(time);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

// When the verse was marked, and when its note last changed if that came later; within a week
// the change is told as a day. The two are kept apart because the line draws a pencil before
// the second one: a word for "edited" would have to stand before the date in one language and
// after it in the next, and the day itself comes whole from the language's own formatter.
const stampOf = (item, lang) => {
    if (!item.created) {
        return { marked: '', changed: null };
    }
    const date = dateFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' });
    const clock = dateFormat(lang, { hour: '2-digit', minute: '2-digit' });
    const marked = `${date.format(item.created)} · ${clock.format(item.created)}`;
    if (!(item.edited > item.created)) {
        return { marked, changed: null };
    }
    const days = Math.round((startOfDay(Date.now()) - startOfDay(item.edited)) / 86400000);
    const day = days >= 0 && days < 7 ? dayFormat(lang) : null;
    return { marked, changed: day ? day.format(-days, 'day') : date.format(item.edited) };
};

const pageOfVerse = (quran, key) => {
    const [sura, verse] = String(key).trim().split(':');
    const found = Object.entries(quran || {}).find(([, data]) => {
        const verses = data?.sura?.[sura]?.verses;
        return verses && Object.prototype.hasOwnProperty.call(verses, verse);
    });
    return found ? { page: found[0], sura, verse } : null;
};

const readOrder = () => {
    const saved = localStorage.getItem(ORDER_STORAGE_KEY);
    return BOOKMARK_ORDERS.includes(saved) ? saved : BOOKMARK_ORDERS[0];
};

const isWideScreen = () => isLargeScreen() && window.innerWidth >= WIDE_FROM;

// The part of the window the keyboard leaves free, where the engine tells; the whole of it
// elsewhere, which is right wherever the window itself shrinks for the keyboard.
const useFreeWindow = (active) => {
    const [box, setBox] = useState(null);
    useEffect(() => {
        const viewport = active ? window.visualViewport : null;
        if (!viewport) {
            setBox(null);
            return undefined;
        }
        const update = () => setBox((current) => (current && current.top === viewport.offsetTop && current.height === viewport.height
            ? current
            : { top: viewport.offsetTop, height: viewport.height }));
        update();
        viewport.addEventListener('resize', update);
        viewport.addEventListener('scroll', update);
        return () => {
            viewport.removeEventListener('resize', update);
            viewport.removeEventListener('scroll', update);
        };
    }, [active]);
    return box;
};

// The switch of the search screen's options, drawn for a choice that is on or off.
const Switch = ({ on, colors, theme }) => (
    <span className="relative block" aria-hidden="true">
        <span className={`box block h-8 w-14 rounded-full ${on ? colors[theme]["surface"]["top"] : colors[theme]["surface"]["bottom"]}`} />
        <span className={`absolute left-1 top-1 flex h-6 w-6 items-center justify-center rounded-full ${on ? colors[theme]["accent"]["fill"] : colors[theme]["surface"]["middle"]} transition ${on ? 'translate-x-full' : ''}`} />
    </span>
);

const Marks = ({
    colors,
    theme,
    translationApplication,
    direction,
    lang,
    quran,
    // Takes the screen away, as going to a verse from the list does.
    onClose,
    // The way back: to where the screen was opened from, the menu or a verse.
    onBack,
    onConfirm,
    // A verse whose note is to be written straight away: the screen was opened from that verse,
    // and leaving the editor leads back to it.
    editKey = null,
    // A verse whose bookmark is to be shown in the list: the screen was opened from its note.
    showKey = null,
}) => {
    const [items, setItems] = useState(() => Bookmarks.entries());
    const [filter, setFilter] = useState('');
    const [order, setOrder] = useState(readOrder);
    const [orderOpen, setOrderOpen] = useState(false);
    const [settingsVisible, setSettingsVisible] = useState(false);
    const directKey = useRef(editKey && Bookmarks.entry(editKey) ? editKey : null);
    const shownKey = useRef(showKey && Bookmarks.entry(showKey) ? showKey : null);
    const [openKey, setOpenKey] = useState(directKey.current || shownKey.current);
    const [editingKey, setEditingKey] = useState(directKey.current);
    const [wide, setWide] = useState(isWideScreen);
    const wideRef = useRef(wide);
    const [tallBar, setTallBar] = useState(() => window.innerWidth >= TALL_BAR_FROM);

    const [backupBusy, setBackupBusy] = useState(false);
    const [importDialog, setImportDialog] = useState({ open: false, stats: null });
    const fileInputRef = useRef(null);
    const selectedImportFileRef = useRef(null);
    const isImportSummaryOpenRef = useRef(false);
    const canceledMessageRef = useRef(translationApplication?.backup_importCanceled || 'Import canceled');

    const [lastClickedKey, setLastClickedKey] = useState(() => shownKey.current || sessionStorage.getItem(LAST_CLICKED_KEY));
    const rowRefs = useRef({});
    const editorRef = useRef(null);
    const editingKeyRef = useRef(directKey.current);
    const baselineRef = useRef(null);
    const freeWindow = useFreeWindow(Boolean(editingKey));

    const text = translationApplication || {};
    const writeHint = text.bookmark_write || 'Write a note...';
    const orderLabels = {
        newest: text.bookmark_sortNewest || 'Newest first',
        oldest: text.bookmark_sortOldest || 'Oldest first',
        verse: text.bookmark_sortVerse || 'Verse order',
    };

    const refresh = useCallback(() => setItems(Bookmarks.entries()), []);

    useEffect(() => {
        const onStorage = (event) => {
            if (event.key === 'bookmarks') {
                refresh();
            }
        };
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    }, [refresh]);

    useEffect(() => {
        isImportSummaryOpenRef.current = Boolean(importDialog.open);
    }, [importDialog.open]);

    useEffect(() => {
        canceledMessageRef.current = translationApplication?.backup_importCanceled || 'Import canceled';
    }, [translationApplication]);

    useEffect(() => () => {
        if (isImportSummaryOpenRef.current) {
            toast.error(canceledMessageRef.current, { duration: 7000 });
        }
    }, []);

    const shown = useMemo(
        () => sortEntries(items.filter((item) => matchesEntry(item, filter, lang)), order),
        [items, filter, order, lang]
    );

    const editingItem = useMemo(
        () => (editingKey ? items.find((item) => item.key === editingKey) || null : null),
        [items, editingKey]
    );

    // Side by side there is always a note in the second pane while there is one to show. The
    // note being written stays there, whatever the search leaves in the list.
    const openItem = useMemo(() => {
        if (wide && editingItem) {
            return editingItem;
        }
        const chosen = shown.find((item) => item.key === openKey) || null;
        return chosen || (wide ? shown[0] || null : null);
    }, [shown, openKey, wide, editingItem]);

    // What a row shows of its note and its dates is worked out when the bookmarks change, not
    // at every key pressed in the search box.
    const rowTexts = useMemo(() => {
        const texts = new Map();
        items.forEach((item) => {
            let line = null;
            if (item.value !== null) {
                line = item.rich ? renderRichLine(item.rich, `line-${item.key}`) : item.value.replace(/\s*\n\s*/g, ' ');
            }
            texts.set(item.key, { line, stamp: stampOf(item, lang) });
        });
        return texts;
    }, [items, lang]);

    // The bookmark the reader went to from here is shown again on the way back, and so is the
    // one whose note the screen was opened from.
    const recallTimer = useRef(null);
    useEffect(() => {
        if (!lastClickedKey) {
            return undefined;
        }
        const row = rowRefs.current[lastClickedKey];
        if (row) {
            row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        recallTimer.current = setTimeout(() => {
            setLastClickedKey(null);
            sessionStorage.removeItem(LAST_CLICKED_KEY);
        }, RECALL_MS);
        return () => clearTimeout(recallTimer.current);
    }, [lastClickedKey]);

    const closeMenus = useCallback(() => {
        setOrderOpen(false);
        setSettingsVisible(false);
    }, []);

    const leave = typeof onBack === 'function' ? onBack : onClose;

    const chooseOrder = useCallback((next) => {
        setOrder(next);
        persistSet(ORDER_STORAGE_KEY, next);
    }, []);

    const goToVerse = useCallback((key) => {
        const place = pageOfVerse(quran, key);
        if (place) {
            onConfirm(place.page, place.sura, place.verse);
        }
        // The screen stays up for the moment it takes to leave. What it was still showing again
        // must not, in that moment, forget the bookmark that is being gone to now.
        clearTimeout(recallTimer.current);
        sessionStorage.setItem(LAST_CLICKED_KEY, key);
        onClose();
    }, [quran, onConfirm, onClose]);

    // Writes a note if it differs from what the editor was opened with.
    const keep = useCallback((key, note) => {
        const baseline = baselineRef.current;
        if (baseline && baseline.text === note.text && baseline.rich === note.rich) {
            return;
        }
        baselineRef.current = note;
        Bookmarks.write(key, note);
        refresh();
    }, [refresh]);

    const saveEditing = useCallback(() => {
        const key = editingKeyRef.current;
        const editor = editorRef.current;
        if (key && editor) {
            keep(key, editor.read());
        }
    }, [keep]);

    // The editor says what it holds as it is taken down, whatever takes it down: the screen is
    // left, the layout changes under it. Closed in the ordinary way the note is kept already,
    // and a bookmark that was removed elsewhere in the meantime is not brought back.
    const leaveEditor = useCallback((key, note) => {
        if (editingKeyRef.current === key && Bookmarks.entry(key)) {
            keep(key, note);
        }
    }, [keep]);

    const startEditing = useCallback((key) => {
        if (editingKeyRef.current && editingKeyRef.current !== key) {
            saveEditing();
        }
        editingKeyRef.current = key;
        baselineRef.current = null;
        setOpenKey(key);
        setEditingKey(key);
        closeMenus();
    }, [closeMenus, saveEditing]);

    // Turning the device or resizing the window may move the editor between the screen of its
    // own and the pane beside the list. What it holds is written first, so it opens there with it.
    useEffect(() => {
        const onResize = () => {
            const next = isWideScreen();
            if (next !== wideRef.current) {
                saveEditing();
                wideRef.current = next;
                setWide(next);
            }
            setTallBar(window.innerWidth >= TALL_BAR_FROM);
        };
        window.addEventListener('resize', onResize);
        window.addEventListener('orientationchange', onResize);
        return () => {
            window.removeEventListener('resize', onResize);
            window.removeEventListener('orientationchange', onResize);
        };
    }, [saveEditing]);

    // The bookmark being written was removed elsewhere: there is nothing left to write to.
    useEffect(() => {
        if (editingKey && !editingItem) {
            editingKeyRef.current = null;
            directKey.current = null;
            setEditingKey(null);
        }
    }, [editingKey, editingItem]);

    // Out of the editor and back to the list, with what was written kept.
    const stopEditing = useCallback(() => {
        saveEditing();
        editingKeyRef.current = null;
        setEditingKey(null);
    }, [saveEditing]);

    // The way back out of the editor. Opened from a verse, the way back leads to that verse,
    // and the editor stays up to leave with the screen: taken down first, it would uncover the
    // list for the moment the screen takes to go. It stays a visit from that verse meanwhile,
    // for the reader who opens the same note again before the screen has gone.
    const finishEditing = useCallback(() => {
        if (directKey.current) {
            saveEditing();
            leave();
            return;
        }
        stopEditing();
    }, [saveEditing, stopEditing, leave]);

    // One step back: out of the editor, then out of an open menu, then out of the screen.
    const stepBack = useCallback(() => {
        if (editingKeyRef.current) {
            finishEditing();
        } else if (orderOpen || settingsVisible) {
            closeMenus();
        } else {
            leave();
        }
    }, [closeMenus, finishEditing, leave, orderOpen, settingsVisible]);

    // The editor takes the cursor as it opens, in the same turn as the tap that opened it, and
    // again when a change of layout has opened it in its other place.
    useLayoutEffect(() => {
        if (!editingKey || !editorRef.current) {
            return;
        }
        baselineRef.current = editorRef.current.read();
        editorRef.current.focus();
    }, [editingKey, wide]);

    // Opened again while it was still leaving, the screen is the same one, never taken down. It
    // then does what a screen put up anew would have done: it reads the bookmarks again, and
    // the note that was being written takes the cursor back.
    const visit = useScreenVisit();
    const firstVisit = useRef(visit);
    useEffect(() => {
        if (visit === firstVisit.current) {
            return;
        }
        refresh();
        if (editingKeyRef.current && editorRef.current) {
            editorRef.current.focus();
        }
    }, [visit, refresh]);

    // A note is not lost when the app is put away, or closed from there, in the middle of it.
    useEffect(() => {
        if (!editingKey) {
            return undefined;
        }
        const onHide = () => {
            if (document.hidden) {
                saveEditing();
            }
        };
        document.addEventListener('visibilitychange', onHide);
        window.addEventListener('pagehide', saveEditing);
        return () => {
            document.removeEventListener('visibilitychange', onHide);
            window.removeEventListener('pagehide', saveEditing);
        };
    }, [editingKey, saveEditing]);

    const openRow = useCallback((item) => {
        closeMenus();
        if (editingKeyRef.current && editingKeyRef.current !== item.key) {
            // The reader goes on inside the screen, so it is no longer a visit from a verse.
            directKey.current = null;
            stopEditing();
        }
        if (item.value === null) {
            // Nothing to read yet: the editor opens straight away.
            startEditing(item.key);
            return;
        }
        setOpenKey((current) => (current === item.key && !wide ? null : item.key));
    }, [closeMenus, stopEditing, startEditing, wide]);

    const onExport = useCallback(async () => {
        try {
            setBackupBusy(true);
            // Beside the list a note may be open in the editor: what is being written belongs
            // in the file too.
            saveEditing();
            await Bookmarks.exportToUserFile({
                shareTitle: translationApplication?.backup_shareTitle || 'Bookmarks backup',
                shareText: translationApplication?.backup_shareText || 'Save this backup as JSON',
                shareDialogTitle: translationApplication?.backup_shareDialogTitle || 'Share backup',
                fileBaseName: translationApplication?.backup_fileBaseName || 'bookmarks',
            });
            toast.success(translationApplication?.backup_exportDone || 'Exported the backup');
        } catch (error) {
            console.error(error);
            toast.error(translationApplication?.backup_exportFailed || 'Export failed', { duration: 7000 });
        } finally {
            setBackupBusy(false);
        }
    }, [saveEditing, translationApplication]);

    const pickBackupFile = useCallback(async () => {
        if (window.showOpenFilePicker) {
            try {
                const [handle] = await window.showOpenFilePicker({
                    multiple: false,
                    excludeAcceptAllOption: true,
                    types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }],
                });
                return await handle.getFile();
            } catch (error) {
                if (error?.name === 'AbortError') {
                    toast.error(canceledMessageRef.current, { duration: 7000 });
                } else {
                    toast.error(translationApplication?.backup_importFailed || 'Import failed', { duration: 7000 });
                    console.error(error);
                }
                return null;
            }
        }

        // Fallback: the hidden input and a one-off change listener
        return new Promise((resolve) => {
            const input = fileInputRef.current;
            if (!input) {
                resolve(null);
                return;
            }
            const onChange = (event) => {
                input.removeEventListener('change', onChange);
                const file = event.target.files?.[0] || null;
                event.target.value = ''; // allow choosing the same file again
                resolve(file);
            };
            input.addEventListener('change', onChange, { once: true });
            input.click();
        });
    }, [translationApplication]);

    const onImport = useCallback(async () => {
        if (backupBusy) {
            return;
        }
        // A note open in the editor beside the list is kept and the editor closed first. The
        // file may bring another note for that verse, and an editor left open would go on
        // showing the old one and write it back over what came in. The editor a verse opened is
        // done with by this as well: a later one is closed like any other, without leaving.
        stopEditing();
        directKey.current = null;
        const file = await pickBackupFile();
        if (!file) {
            return;
        }
        selectedImportFileRef.current = file;
        try {
            const preview = await Bookmarks.previewImportFile(file);
            if (!preview?.ok) {
                toast.error(preview?.error || translationApplication?.backup_invalidFile || 'Invalid backup file', { duration: 7000 });
                return;
            }
            setImportDialog({ open: true, stats: preview.stats });
        } catch (error) {
            console.error(error);
            toast.error(translationApplication?.backup_readError || 'Could not read the file', { duration: 7000 });
        }
    }, [backupBusy, pickBackupFile, stopEditing, translationApplication]);

    const confirmImport = useCallback(async () => {
        const file = selectedImportFileRef.current;
        if (!file) {
            return;
        }
        setBackupBusy(true);
        try {
            const result = await Bookmarks.importFromUserFile(file);
            if (!result?.ok) {
                toast.error(translationApplication?.backup_importFailed || 'Import failed', { duration: 7000 });
                return;
            }
            refresh();
            setSettingsVisible(false);
            toast.success(translationApplication?.backup_importDone || 'Import completed', { duration: 7000 });
        } catch (error) {
            console.error(error);
            toast.error(translationApplication?.backup_importFailed || 'Import failed', { duration: 7000 });
        } finally {
            setImportDialog({ open: false, stats: null });
            selectedImportFileRef.current = null;
            setBackupBusy(false);
        }
    }, [refresh, translationApplication]);

    const cancelImport = useCallback(() => {
        setImportDialog({ open: false, stats: null });
        toast.error(canceledMessageRef.current, { duration: 7000 });
        selectedImportFileRef.current = null;
    }, []);

    // The system's back key, sent on by the book, does what the screen's own back key does.
    useEffect(() => {
        const onSystemBack = () => {
            if (importDialog.open) {
                // The question on the screen is answered first, with a no.
                if (!backupBusy) {
                    cancelImport();
                }
                return;
            }
            stepBack();
        };
        window.addEventListener('marks:back', onSystemBack);
        return () => window.removeEventListener('marks:back', onSystemBack);
    }, [backupBusy, cancelImport, importDialog.open, stepBack]);

    const surface = colors[theme]["surface"];
    const ink = colors[theme]["text"];
    const chip = `${surface["bottom"]} shadow-lg rounded flex items-center justify-center`;
    const noteBox = `rounded bg-transparent/20 ${ink["on-deep"]}`;
    // The keys beside a search box, as the search screen draws its own.
    const barKey = `flex-none flex items-center justify-center transition-all duration-300 ease-linear`;
    // A menu under the search box and its rows, as the search screen's options are.
    const menuFrame = `fixed ${surface["base"]} z-[146] shadow-lg rounded border ${colors[theme]["border"]["strong"]}`;
    const menuBox = `${menuFrame} px-1 py-1.5`;
    const menuPlace = {
        top: `calc(0.8rem + 2.5rem * var(--find-scale, 1) + var(--app-safe-top) * 0.76)`,
        right: 'calc(var(--app-safe-right) + 0.25rem)',
        left: 'calc(var(--app-safe-left) + 0.25rem)',
    };
    const menuRow = (last) => `w-full flex items-center justify-between md:justify-end gap-2 p-3 cursor-pointer ${last ? '' : `border-b ${colors[theme]["border"]["soft"]}`}`;
    // Rows are for choices. Export and import are things to do, and keep the two large keys
    // they had in the sheet the bookmarks used to live in. The word under the picture is a shade
    // softer than the picture and still plain to read on the key in every theme.
    const optionKey = `flex flex-col items-center justify-center rounded px-3 py-2 ${ink["top"]} ${surface["top"]} disabled:opacity-60`;
    const optionLabel = `mk mk-label mt-1 ${ink["middle"]} text-nowrap`;
    const optionsTitle = translationApplication?.options || 'Options';
    const menuRoom = `calc(100% - 1.3rem - 2.5rem * var(--find-scale, 1) - var(--app-safe-top) * 0.76 - var(--app-controls-safe-bottom))`;

    const noteOf = (item) => renderRich(item.rich || textToRich(item.value || ''), undefined, `note-${item.key}`);

    const lineOf = (item) => {
        const line = rowTexts.get(item.key)?.line;
        return line === null || line === undefined ? <span className={ink["on-deep-soft"]}>{writeHint}</span> : line;
    };

    // The verse a note belongs to stands over it as a title.
    const titleOf = (key) => (
        <div dir="ltr" className={`mk mk-key flex-1 min-w-0 text-center text-sky-500`}>
            {key}
        </div>
    );
    // In a right-to-left language the screen is laid out the other way round, as the lists of the
    // search screen and the bar of the book are: what stands first stands on the right.
    const rtl = direction === 'rtl';
    const flip = rtl ? 'space-x-reverse' : '';
    const backIcon = <Icon path={rtl ? ICONS.backRtl : ICONS.back} className="w-8 h-8" />;
    // Out of the editor that has a screen of its own, back to the list.
    const editorBackKey = (
        <button type="button" aria-label={text.bookmark_back || 'Back'} onClick={finishEditing} className={`${barKey} ${ink["top"]}`}>
            {backIcon}
        </button>
    );
    // Beside the search box: one step back, which from the list is out of the screen.
    const screenBackKey = (
        <button type="button" aria-label={text.bookmark_back || 'Back'} onClick={stepBack} className={`${barKey} ${ink["top"]}`}>
            {backIcon}
        </button>
    );
    // Takes the room of a key at the other end of a title, so the title stays in the middle.
    const keyRoom = <span aria-hidden="true" className="flex-none w-8 h-8" />;

    const toolLabels = {
        bold: text.editor_bold,
        italic: text.editor_italic,
        underline: text.editor_underline,
        highlight: text.editor_highlight,
        bullets: text.editor_bullets,
        numbers: text.editor_numbers,
        undo: text.editor_undo,
        redo: text.editor_redo,
    };

    const editor = (item, toolsFirst) => (
        <RichNoteEditor
            key={item.key}
            ref={editorRef}
            labels={toolLabels}
            onLeave={(note) => leaveEditor(item.key, note)}
            rich={item.rich}
            text={item.value || ''}
            dir={direction}
            lang={lang}
            placeholder={writeHint}
            toolsFirst={toolsFirst}
            bodyClassName={`mk mk-note flex-1 min-h-0 w-full overflow-y-auto overscroll-contain rounded px-3 py-2.5 ${surface["relation"]} ${ink["on-deep"]} ring-2 ring-sky-500 focus:outline-none`}
            toolsClassName={`flex-none flex items-center ${toolsFirst ? `${rtl ? 'justify-end' : 'justify-start'} gap-1 rounded ring-1 ring-white/10 mb-1.5` : 'justify-between mt-1.5'} px-1 py-1 ${surface["base"]}`}
            toolClassName={`mk-tool flex items-center justify-center rounded`}
            toolOnClassName={`${surface["top"]} ${ink["top"]}`}
            toolOffClassName={ink["on-deep"]}
            iconClassName="mk-icon"
            gapClassName="mk-gap"
        />
    );

    // A row is the note and then the verse number. The side the scroll bar comes on, which is
    // the far side in the direction of the language, keeps a little more room than the other.
    const list = (
        <div className={`${wide ? 'w-2/5 flex-none' : 'flex-1 mx-1'} min-h-0 py-1 ${rtl ? 'pr-1 pl-2' : 'pl-1 pr-2'} rounded ${surface["relation"]} ring-1 ${colors[theme]["border"]["focus"]} overscroll-contain overflow-y-auto overflow-x-hidden`}>
            {shown.map((item) => {
                const opened = !wide && openItem?.key === item.key && item.value !== null;
                const selected = wide && openItem?.key === item.key;
                const recalled = lastClickedKey === item.key;
                const stamp = rowTexts.get(item.key)?.stamp;
                return (
                    <div key={item.key} ref={(node) => { rowRefs.current[item.key] = node; }}>
                        {/* Opened, the row is as tall as the two keys beside the note, and the note takes
                            that whole height: a short note is not left with a gap under it. */}
                        <div className={`flex ${opened ? 'items-stretch' : 'items-start'} pt-1.5 space-x-1.5 ${flip}`}>
                            {opened ? (
                                <div
                                    role="button"
                                    tabIndex={0}
                                    aria-expanded="true"
                                    dir={direction}
                                    onClick={() => setOpenKey(null)}
                                    onKeyDown={(event) => {
                                        if (event.key === 'Enter' || event.key === ' ' || event.key === 'Escape') {
                                            event.preventDefault();
                                            setOpenKey(null);
                                        }
                                    }}
                                    className={`mk mk-note mk-open rn flex-1 min-w-0 px-2.5 py-2 overflow-y-auto overscroll-contain text-start cursor-pointer ${noteBox}`}>
                                    {noteOf(item)}
                                </div>
                            ) : (
                                <button
                                    type="button"
                                    dir={direction}
                                    aria-expanded={wide || item.value === null ? undefined : false}
                                    aria-current={selected ? 'true' : undefined}
                                    onClick={() => openRow(item)}
                                    className={`mk mk-note rn flex-1 min-w-0 px-2.5 py-2 truncate text-start ${noteBox} ${selected ? 'ring-2 ring-sky-500' : ''}`}>
                                    {lineOf(item)}
                                </button>
                            )}
                            <div className={`mk-side flex-none flex flex-col space-y-1.5`}>
                                <button
                                    type="button"
                                    dir="ltr"
                                    onClick={() => goToVerse(item.key)}
                                    className={`mk mk-key px-2 py-2 ${recalled ? `${colors[theme]["accent"]["on-deep"]} ring-2 ${colors[theme]["accent"]["ring"]} animate-pulse` : 'text-sky-500'} ${chip}`}>
                                    {item.key}
                                </button>
                                {opened && (
                                    <button
                                        type="button"
                                        aria-label={text.bookmark_edit || 'Edit the note'}
                                        onClick={() => startEditing(item.key)}
                                        className={`mk-tool w-full ${ink["on-deep"]} ${chip}`}>
                                        <Icon path={ICONS.pencil} className="mk-icon" />
                                    </button>
                                )}
                            </div>
                        </div>
                        <div dir={direction} className={`mk mk-date mk-line ${ink["on-deep-soft"]} ${recalled ? `${colors[theme]["accent"]["border"]} animate-pulse` : colors[theme]["border"]["soft"]}`}>
                            <span>
                                {stamp?.marked}
                                {stamp?.changed && <>{' · '}<Icon path={ICONS.pencil} className="mk-changed" />{` ${stamp.changed}`}</>}
                            </span>
                        </div>
                    </div>
                );
            })}
        </div>
    );

    // Side by side: the opened note beside the list, and the same pane for writing it.
    const pane = (
        <div className={`flex-1 min-w-0 min-h-0 flex flex-col`}>
            {openItem && (
                <>
                    {/* The key that opens the editor shows it open, as the keys beside the search box
                        show their menus, and closes it again; the back key beside the search box
                        does the same. */}
                    <div className={`flex-none flex items-center mb-1.5 px-1`}>
                        {keyRoom}
                        {titleOf(openItem.key)}
                        <button
                            type="button"
                            aria-label={text.bookmark_edit || 'Edit the note'}
                            aria-pressed={editingKey === openItem.key}
                            onClick={() => (editingKey === openItem.key ? finishEditing() : startEditing(openItem.key))}
                            className={`${barKey} ${editingKey === openItem.key ? colors[theme]["accent"]["on-deep"] : ink["top"]}`}>
                            <Icon path={ICONS.pencil} className="w-8 h-8" />
                        </button>
                    </div>
                    {editingKey === openItem.key ? editor(openItem, true) : (
                        <div dir={direction} className={`mk mk-note rn flex-1 min-h-0 overflow-y-auto overscroll-contain rounded px-3 py-2.5 text-start ${surface["relation"]} ${ink["on-deep"]} ring-1 ${colors[theme]["border"]["focus"]}`}>
                            {openItem.value === null ? <span className={ink["on-deep-soft"]}>{writeHint}</span> : noteOf(openItem)}
                        </div>
                    )}
                </>
            )}
        </div>
    );

    // Where the keyboard lies over the window instead of shrinking it, the editor ends above the
    // keyboard and needs no room for the bar at the bottom of the screen.
    const keyboardUp = Boolean(freeWindow) && window.innerHeight - freeWindow.height > 80;
    // Side by side the note is written in the screen itself, so there the screen ends above
    // such a keyboard, and the bar at the bottom, which is under the keyboard, needs no room.
    const liftedForKeyboard = wide && Boolean(editingItem) && keyboardUp;

    // The editor and the import summary stand beside the screen, not inside it: inside, they
    // would be under the bar at the bottom of the book, which the editor has to cover.
    return (
        <>
            {/* As tall as the window is at this moment, as the search screen is: see there. */}
            <div data-screen-veil className={`find w-screen h-full fixed z-[120] left-0 top-0 backdrop-blur-2xl`} id="marks-screen" aria-hidden={editingItem && !wide ? true : undefined}>
                <div
                    data-screen-body
                    className={`app-safe-x fixed inset-0 flex flex-col outline-none focus:outline-none`}
                    style={liftedForKeyboard ? { top: freeWindow.top, bottom: 'auto', height: freeWindow.height } : undefined}>
                    {/* The search box and the keys beside it are the search screen's own. Where that
                        screen has a key that closes it at the far end, this one has the back key
                        at the near end, which tells the two screens apart. */}
                    <div className={`island-aside flex-none w-full flex p-1.5 relative z-20`}
                        style={{ paddingTop: 'calc((var(--app-safe-top) * 0.76) + 0.3rem)', '--island-aside-base': '0.375rem' }}>
                        <div dir={direction} className={`relative w-full flex rounded space-x-2 ${flip}`}>
                            {screenBackKey}
                            <div className={`relative w-full`}>
                                <input
                                    type="text"
                                    dir={direction}
                                    value={filter}
                                    onChange={(event) => setFilter(event.target.value)}
                                    onFocus={closeMenus}
                                    aria-label={translationApplication?.search || 'Search'}
                                    placeholder={`${translationApplication?.search || 'Search'}...`}
                                    className={`fd fd-input w-full px-2 rounded ${surface["base"]} ${ink["on-deep"]} ${ink["on-deep-placeholder"] || ''} ring-1 ${colors[theme]["theme-mode"] === 'light' ? `ring-black/10` : `ring-white/10`} focus:outline-none focus:ring-2 ${colors[theme]["effect"]["focus-ring"]}`}
                                />
                                {filter.trim() && (
                                    <span className={`absolute top-0 ${direction === 'rtl' ? 'left-1' : 'right-1'} fd fd-ref pointer-events-none ${colors[theme]["accent"]["top"]}`}>
                                        {shown.length}
                                    </span>
                                )}
                            </div>
                            <button
                                type="button"
                                aria-label={text.bookmark_sort || 'Order'}
                                aria-expanded={orderOpen}
                                onClick={() => { setSettingsVisible(false); setOrderOpen((current) => !current); }}
                                className={`${barKey} ${orderOpen ? colors[theme]["accent"]["on-deep"] : ink["on-deep-soft"]}`}>
                                <Icon path={ICONS.sort} className="w-8 h-8" />
                            </button>
                            <button
                                type="button"
                                aria-label={translationApplication?.options || 'Options'}
                                aria-expanded={settingsVisible}
                                onClick={() => { setOrderOpen(false); setSettingsVisible((current) => !current); }}
                                className={`${barKey} ${settingsVisible ? ' -rotate-180 ' : ' rotate-0'} ${settingsVisible ? colors[theme]["accent"]["on-deep"] : ink["on-deep-soft"]}`}>
                                <Icon path={COG} className="w-8 h-8" />
                            </button>
                        </div>
                    </div>
                    <div
                        dir={direction}
                        className={`flex-1 min-h-0 flex ${wide ? `px-1 space-x-1.5 ${flip}` : ''}`}
                        style={{ marginBottom: liftedForKeyboard ? '0.375rem' : `calc(var(--app-controls-safe-bottom) + ${tallBar ? '4rem' : '3.25rem'})` }}>
                        {list}
                        {wide && pane}
                    </div>
                </div>
                {(orderOpen || settingsVisible) && <div className="fixed inset-0 z-[145]" onClick={closeMenus} />}
                {/* The two menus grow out of their keys in the bar and go back into them. */}
                <ScreenMotion open={orderOpen}>{orderOpen && (
                    <div data-screen-body role="radiogroup" aria-label={text.bookmark_sort || 'Order'} dir={direction} className={menuBox} style={menuPlace}>
                        <div className={`flex flex-col fd fd-option`}>
                            {BOOKMARK_ORDERS.map((each, index) => (
                                <button
                                    key={each}
                                    type="button"
                                    role="radio"
                                    aria-checked={order === each}
                                    onClick={() => chooseOrder(each)}
                                    className={menuRow(index === BOOKMARK_ORDERS.length - 1)}>
                                    <span className={order === each ? ink["on-deep"] : ink["on-deep-soft"]}>{orderLabels[each]}</span>
                                    <Switch on={order === each} colors={colors} theme={theme} />
                                </button>
                            ))}
                        </div>
                    </div>
                )}</ScreenMotion>
                <ScreenMotion open={settingsVisible}>{settingsVisible && (
                    <div data-screen-body role="group" aria-label={optionsTitle} className={`${menuFrame} overflow-y-auto`} style={{ ...menuPlace, maxHeight: menuRoom }}>
                        {/* As tall as what it holds, on one step of sixteen: edge, title, keys, help, edge. */}
                        <div className="p-4 w-full flex flex-col items-center">
                            <div dir={direction} className={`mk mk-head text-center font-semibold ${ink["on-deep"]}`}>
                                {optionsTitle}
                            </div>
                            <div dir={direction} className="mk-pair mt-4" style={{ '--mk-keys': items.length > 0 ? 2 : 1 }}>
                                {items.length > 0 && (
                                    <button type="button" disabled={backupBusy} onClick={onExport} className={optionKey}>
                                        <Icon path={ICONS.exportFile} className="mk-tool" />
                                        <span className={optionLabel}>{translationApplication?.export || 'Export'}</span>
                                    </button>
                                )}
                                <button type="button" disabled={backupBusy} onClick={onImport} className={optionKey}>
                                    <Icon path={ICONS.importFile} className="mk-tool" />
                                    <span className={optionLabel}>{translationApplication?.import || 'Import'}</span>
                                </button>
                            </div>
                            <div dir={direction} className={`mk mk-hint mk-help mt-4 text-center opacity-80 ${ink["on-deep"]}`}>
                                {items.length > 0
                                    ? (translationApplication?.backup_hint || 'Export your notes on one platform and import on another.')
                                    : (translationApplication?.backup_hint2 || 'Import your notes from another platform.')}
                            </div>
                        </div>
                    </div>
                )}</ScreenMotion>
                <input type="file" accept="application/json" hidden ref={fileInputRef} />
            </div>
            {/* The editor grows out of the pencil of its row and goes back into it. It is shared with
                the screen itself: opened from a verse it is up when the screen arrives, and then it
                comes and goes with the screen, out of that verse's pencil and back into it.

                It is another one for each layout. When the window grows wide the note moves into the
                pane beside the list, which is the same editor to the code (one ref). This one must then
                be gone at once, as it was before it had a way of leaving: taken down a moment later, it
                would take the ref with it, and what is written in the pane would not be kept. */}
            <ScreenMotion key={wide ? 'beside' : 'over'} open={Boolean(editingItem && !wide)} shared>{editingItem && !wide && (
                <div id="marks-editor" data-screen-body="cover" className={`find fixed inset-0 z-[230] ${surface["base"]}`}>
                    <div
                        className={`app-safe-x absolute left-0 w-full flex flex-col`}
                        style={freeWindow ? { top: freeWindow.top, height: freeWindow.height } : { top: 0, height: '100%' }}>
                        <div dir={direction} className={`flex-none flex items-center p-1.5`}
                            style={{ paddingTop: 'calc((var(--app-safe-top) * 0.76) + 0.3rem)' }}>
                            {editorBackKey}
                            {titleOf(editingItem.key)}
                            {keyRoom}
                        </div>
                        <div className={`flex-1 min-h-0 flex flex-col px-1.5`} style={{ paddingBottom: keyboardUp ? '0.375rem' : 'calc(var(--app-safe-bottom) + 0.375rem)' }}>
                            {editor(editingItem, false)}
                        </div>
                    </div>
                </div>
            )}</ScreenMotion>
            {importDialog.open && (
                <div className={`fixed inset-0 z-[240] flex items-center justify-center`}>
                    <div onClick={backupBusy ? undefined : cancelImport} className={`absolute inset-0 backdrop-blur-lg`} />
                    <div
                        className={`${surface["base"]} rounded shadow-lg ${ink["on-deep"]} border ${colors[theme]["border"]["strong"]} w-11/12 md:w-2/3 lg:w-1/2 2xl:w-1/3 z-50`}
                        style={{ animation: 'animate-scale 0.2s ease-in-out' }}>
                        <div className={`p-2 flex flex-col w-full h-full space-y-2`}>
                            <div className={`w-full p-1 rounded ${surface["verse-detail"]} flex flex-col space-y-2`}>
                                <div dir={direction} className={`p-3 text-lg md:text-xl w-full text-center font-semibold`}>
                                    {translationApplication?.summary || 'Summary'}
                                </div>
                                <div className={`grid grid-cols-2 gap-2 p-1 rounded ${colors[theme]["accent"]["on-deep"]} mb-3 ${surface["relation"]}`}>
                                    {parseInt(importDialog.stats?.added) !== 0 &&
                                        <div dir={direction} className={`rounded px-2 py-1`}>
                                            ♦ {(translationApplication?.backup_added || 'Will add')} : {importDialog.stats?.added ?? 0}
                                        </div>}
                                    {parseInt(importDialog.stats?.updatedNewer) !== 0 &&
                                        <div dir={direction} className={`rounded px-2 py-1`}>
                                            ♦ {(translationApplication?.backup_updated || 'Will update')} : {importDialog.stats?.updatedNewer ?? 0}
                                        </div>}
                                    {parseInt(importDialog.stats?.skippedOlder) !== 0 &&
                                        <div dir={direction} className={`rounded px-2 py-1`}>
                                            ♦ {(translationApplication?.backup_keepolder || 'Keep older')} : {importDialog.stats?.skippedOlder ?? 0}
                                        </div>}
                                    {parseInt(importDialog.stats?.unchanged) !== 0 &&
                                        <div dir={direction} className={`rounded px-2 py-1`}>
                                            ♦ {(translationApplication?.backup_unchanged || 'Unchanged')} : {importDialog.stats?.unchanged ?? 0}
                                        </div>}
                                </div>
                            </div>
                            <div className="flex justify-between space-x-2">
                                <button
                                    type="button"
                                    disabled={backupBusy}
                                    onClick={confirmImport}
                                    className={`flex flex-col w-full max-w-24 items-center justify-between pt-2 rounded ${surface["top"]}`}>
                                    <Icon path={ICONS.accept} className="w-12 h-12" />
                                    <div dir={direction} className={`flex ${ink["bottom"]} text-xs items-center justify-center pb-1`}>
                                        {translationApplication?.continue || 'Continue'}
                                    </div>
                                </button>
                                <button
                                    type="button"
                                    disabled={backupBusy}
                                    onClick={cancelImport}
                                    className={`flex flex-col w-full max-w-24 items-center justify-between pt-1 rounded ${surface["top"]}`}>
                                    <Icon path={ICONS.refuse} className="w-12 h-12" />
                                    <div dir={direction} className={`flex ${ink["bottom"]} text-xs items-center justify-center pb-1`}>
                                        {translationApplication?.cancel || 'Cancel'}
                                    </div>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
};

export default Marks;
