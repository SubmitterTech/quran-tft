import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { isNative } from '../utils/Device';
import { persistSet } from './Persist';
import { cleanRich, hasFormatting, richToText } from './RichNote';

const bookmarksKey = 'bookmarks';
const BACKUP_DIR = Directory.Data;
const BACKUP_PATH = 'backups/bookmarks.json';
/*
    An entry is { value, timestamp }: the note as plain text (or null) and when the verse was
    marked. Schema 2 is exactly that, and it is what every version of the app reads. A note with
    formatting also carries `rich`; a file that holds one is schema 3, which versions before
    that field turn away as unsupported, so a file is written as schema 3 only when it has to be.

    Two things about a note stay on the device: they are kept in storage and in the app's own
    backup file, never written into a file the reader exports and never taken from one that is
    imported. So a reader who uses no formatting always exports a file every version reads.
    - `updated`: the day a note that already existed was changed, as the list shows it;
    - `noted`: the instant the note was last written here, first note and removal included. It
      is an instant and not a time of day, so that it means the same after the clock's time zone
      changed, and it is what an import asks to learn whether a note is newer than a file.
*/
const SCHEMA_VERSION = 2;
const RICH_SCHEMA_VERSION = 3;
// A formatted note longer than this is not a note someone wrote by hand: some three hundred
// pages. Past it the words are kept and the formatting is not, here and in a file alike.
const MAX_RICH_LENGTH = 500000;
// A verse marked on a device in another time zone can stand hours ahead of this one's clock,
// and so can one marked just before the clocks were set back. Only a time that no time zone
// explains is not to be believed.
const AHEAD_MS = 26 * 60 * 60 * 1000;

// ---------- utils ----------
const timestampRegex = /^(\d{2}\/\d{2}\/\d{4})\s*(\d{2}:\d{2}:\d{2})$/;

const isPlainObject = (x) => !!x && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype;
const isInstant = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));
const own = (map, key) => (Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined);

// The set of bookmarks a stored value holds, or null when the value is gone, cannot be read or
// is something else than a set (a list, a text): nothing of such a value is a bookmark.
const storedSet = (value) => {
    if (value === null || value === undefined) return null;
    let parsed = null;
    try { parsed = JSON.parse(value); } catch (error) { console.error('Error parsing JSON:', error); return null; }
    return isPlainObject(parsed) ? parsed : null;
};

const format = (timestamp) => {
    if (/^\d+$/.test(String(timestamp).trim())) {
        const d = new Date(parseInt(timestamp, 10));
        const dd = String(d.getDate()).padStart(2, '0');
        const mm = String(d.getMonth() + 1).toString().padStart(2, '0');
        const yyyy = d.getFullYear();
        const HH = String(d.getHours()).toString().padStart(2, '0');
        const MM = String(d.getMinutes()).toString().padStart(2, '0');
        const SS = String(d.getSeconds()).toString().padStart(2, '0');
        return `${dd}/${mm}/${yyyy} ${HH}:${MM}:${SS}`;
    }
    return timestamp;
};

const toEpoch = (given) => {
    if (!given) return 0;
    // Whatever stands where a time should: a time that cannot be read is no time, not a failure.
    const s = String(given);
    if (/^\d+$/.test(s)) return Number(s);
    const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})\s*(\d{2}):(\d{2}):(\d{2})$/);
    if (!m) return 0;
    const [, dd, mm, yyyy, HH, MM, SS] = m.map(Number);
    return new Date(yyyy, mm - 1, dd, HH, MM, SS).getTime();
};

const toEpochSafe = (entry) => {
    const ts = entry && typeof entry === 'object' ? entry.timestamp : entry;
    return ts ? toEpoch(ts) : 0;
};

// Deterministic, newest-first ordering for UI + stable JSON output.
const sortByTimestampDesc = (map) => {
    const sortedEntries = Object.entries(map || {}).sort(([ka, va], [kb, vb]) => {
        const da = toEpochSafe(va);
        const db = toEpochSafe(vb);
        if (db !== da) return db - da;               // newer first
        return String(ka).localeCompare(String(kb)); // stable order when equal
    });
    return Object.fromEntries(sortedEntries);
};

const latestLocalEpoch = (obj) => {
    let max = 0;
    Object.values(obj || {}).forEach((v) => {
        const t = v && typeof v === 'object' ? v.timestamp : v;
        max = Math.max(max, toEpoch(t), v && typeof v === 'object' ? toEpoch(v.updated) : 0);
    });
    return max;
};

// When the note of an entry was last written on this device. Entries written before that was
// kept to the instant still say on which day their note changed. A time further ahead than any
// time zone explains was written while the clock was wrong and says nothing: such a note is not
// held against every file for ever.
const writtenHere = (entry) => {
    const now = Date.now();
    const believed = (at) => (Number.isFinite(at) && at > 0 && at <= now + AHEAD_MS ? Math.min(at, now) : 0);
    return believed(Date.parse(entry.noted)) || believed(toEpoch(entry.updated));
};

/*
    Which of two entries for one verse an import keeps. An import must not take away what was
    written after the file was made, so two things the device can tell come first:
    - a note written here after the file was written is newer than anything the file holds;
    - a mark without a note in the file says nothing against a note written here.
    Otherwise as it always was: the verse marked later wins, and where both were marked at the
    same moment the file does, since bringing it in was the reader's wish.
    `fileTime` is when the file was written, as the file says itself.
*/
const incomingWins = (current, incoming, fileTime) => {
    const changedHere = writtenHere(current);
    if (changedHere && Number.isFinite(fileTime) && changedHere > fileTime) return false;
    if ((incoming.value ?? null) === null && typeof current.value === 'string') return false;
    return toEpochSafe(incoming) >= toEpochSafe(current);
};

// The fields an entry is made of, in one order, and nothing else.
const plainEntry = (entry) => ({ value: entry.value ?? null, timestamp: entry.timestamp });
const fullEntry = (entry) => {
    const out = plainEntry(entry);
    if (typeof entry.rich === 'string' && entry.rich) out.rich = entry.rich;
    if (typeof entry.updated === 'string' && entry.updated) out.updated = entry.updated;
    if (isInstant(entry.noted)) out.noted = entry.noted;
    return out;
};
// What goes into a file the reader exports: the note and its formatting, not when it changed.
const sharedEntry = (entry) => {
    const out = plainEntry(entry);
    if (typeof entry.rich === 'string' && entry.rich) out.rich = entry.rich;
    return out;
};
const hasNewFields = (entry) => Boolean(entry && (entry.rich !== undefined || entry.updated !== undefined || entry.noted !== undefined));
const sameEntry = (a, b) => JSON.stringify(fullEntry(a)) === JSON.stringify(fullEntry(b));
// An entry of a file never says when its note changed, so that is not part of the comparison.
const sameNote = (a, b) => JSON.stringify(sharedEntry(a)) === JSON.stringify(sharedEntry(b));

/*
    What one entry of a file does to the device, worked out in one place so that the summary
    shown before an import and the import itself cannot differ. `kind` is added, unchanged,
    kept (the entry here stays) or updated; `entry` is what the device holds afterwards.
    A file without formatting, as every version before formatting writes it, says nothing
    against the formatting of the same words here: those stay as they are.
*/
const settle = (current, incoming, fileTime) => {
    if (!current) return { kind: 'added', entry: incoming };
    if (sameNote(current, incoming)) return { kind: 'unchanged', entry: current };
    if (!incomingWins(current, incoming, fileTime)) return { kind: 'kept', entry: current };
    const sameWords = !incoming.rich && Boolean(current.rich) && (incoming.value ?? null) === (current.value ?? null);
    const entry = sameWords ? { ...current, timestamp: incoming.timestamp } : incoming;
    return sameEntry(current, entry) ? { kind: 'unchanged', entry: current } : { kind: 'updated', entry };
};

// Normalize legacy entries (string -> {value|null, timestamp}). A bare note has no time of its
// own; in storage it is given the present one, in a file the time the file was written.
const normalizeMap = (obj, bareMarkedAt) => {
    const out = {};
    let changed = false;
    Object.entries(obj || {}).forEach(([k, v]) => {
        if (v && typeof v === 'object' && 'timestamp' in v) {
            // Ensure schema invariant: value must be string|null
            const next = { ...v };

            if (next.value === undefined) next.value = null; // defensive
            if (next.value !== null && typeof next.value !== 'string') {
                next.value = String(next.value);
                changed = true;
            }

            // A time kept as a number is written as every other time is.
            if (typeof next.timestamp === 'number' && Number.isFinite(next.timestamp) && next.timestamp >= 0) {
                next.timestamp = format(Math.round(next.timestamp));
                changed = true;
            }

            // Optional: normalize timestamp spacing if someone saved "dd/mm/yyyy  HH:MM:SS"
            if (typeof next.timestamp === 'string') {
                const fixedTs = next.timestamp.replace(timestampRegex, '$1 $2');
                if (fixedTs !== next.timestamp) {
                    next.timestamp = fixedTs;
                    changed = true;
                }
            }

            // The newer fields are kept only in the shape they are written in.
            if ('rich' in next && (typeof next.rich !== 'string' || !next.rich || next.rich.length > MAX_RICH_LENGTH || next.value === null)) {
                delete next.rich;
                changed = true;
            }
            if ('updated' in next && (typeof next.updated !== 'string' || !timestampRegex.test(next.updated))) {
                delete next.updated;
                changed = true;
            }
            if ('noted' in next && !isInstant(next.noted)) {
                delete next.noted;
                changed = true;
            }

            out[k] = next;
        } else {
            const raw = typeof v === 'string' ? v.trim() : '';
            if (!raw) return;
            if (timestampRegex.test(raw)) {
                out[k] = { value: null, timestamp: raw.replace(timestampRegex, '$1 $2') };
            } else {
                out[k] = { value: format(raw), timestamp: bareMarkedAt || format(Date.now()) };
            }
            changed = true;
        }
    });
    return { map: out, changed };
};

/** What an exported file of these entries holds; schema 2 unless a note has formatting. */
export const buildPayload = (data) => {
    const entries = Object.entries(data || {});
    const formatted = entries.some(([, entry]) => typeof entry?.rich === 'string' && entry.rich);
    return {
        schema: formatted ? RICH_SCHEMA_VERSION : SCHEMA_VERSION,
        updatedAt: new Date().toISOString(),
        bookmarks: Object.fromEntries(entries.map(([key, entry]) => [key, formatted ? sharedEntry(entry) : plainEntry(entry)])),
    };
};

// The app's own backup file on a phone holds the entries whole: at a start it can take the place
// of what storage holds, and nothing the device knows may be lost on that way.
const buildBackup = (data, at = Date.now()) => {
    const entries = Object.entries(data || {});
    const newer = entries.some(([, entry]) => hasNewFields(entry));
    return {
        schema: newer ? RICH_SCHEMA_VERSION : SCHEMA_VERSION,
        updatedAt: new Date(at).toISOString(),
        bookmarks: Object.fromEntries(entries.map(([key, entry]) => [key, newer ? fullEntry(entry) : plainEntry(entry)])),
    };
};

// ---------- FS helpers (native only) ----------
const readBackupFile = async () => {
    if (!isNative()) return null;
    try {
        const res = await Filesystem.readFile({ path: BACKUP_PATH, directory: BACKUP_DIR, encoding: 'utf8' });
        return JSON.parse(res.data);
    } catch { return null; }
};

const ensureBackupFolder = async () => {
    if (!isNative()) return;
    try {
        await Filesystem.mkdir({ path: 'backups', directory: BACKUP_DIR, recursive: true });
    } catch { /* already exists */ }
};

const writeBackupFile = async (payload) => {
    if (!isNative()) return;
    await ensureBackupFolder();
    await Filesystem.writeFile({
        path: BACKUP_PATH,
        directory: BACKUP_DIR,
        data: JSON.stringify(payload),
        encoding: 'utf8',
    });
};

/*
    When this device last wrote its bookmarks. On a phone the app's own backup file is written a
    moment after storage, and at a start whichever of the two is newer is taken. A first note, or
    a bookmark that was removed, changes no time inside the entries; if the app was closed before
    the backup was written, only this time says that storage holds the later state.
*/
const WRITTEN_KEY = 'qurantft-bmt';
const lastWritten = () => {
    const at = Number(localStorage.getItem(WRITTEN_KEY));
    return Number.isFinite(at) && at > 0 ? at : 0;
};
// Never earlier than the last one, also when the clock was set back in between: the backup
// written before must not look newer than what is written now.
const stampWritten = () => {
    const at = Math.max(Date.now(), lastWritten() + 1);
    persistSet(WRITTEN_KEY, String(at));
    return at;
};

// ---------- state ----------
let bookmarks = sortByTimestampDesc(storedSet(localStorage.getItem(bookmarksKey)) || {});
let subscribers = {};
let initialized = false;

// ---------- reconciliation ----------
const reconcile = async () => {
    // Always normalize local (covers legacy web users too)
    // Storage that holds no set of bookmarks, not even an empty one, has lost them: the value is
    // gone, or it cannot be read. When it was last written says nothing then, and the backup is
    // taken as it always was.
    const stored = storedSet(localStorage.getItem(bookmarksKey));
    const holdsBookmarks = stored !== null;
    const { map: local, changed: localChanged } = normalizeMap(stored || {});
    const localEpoch = Math.max(latestLocalEpoch(local), isNative() && holdsBookmarks ? lastWritten() : 0);

    if (!isNative()) {
        bookmarks = sortByTimestampDesc(local);
        if (localChanged) persistSet(bookmarksKey, JSON.stringify(bookmarks));
        return;
    }

    // Native: compare with backup file
    const backup = await readBackupFile();
    const { map: backupMap, changed: backupChanged } = normalizeMap(backup?.bookmarks || {});
    const backupEpoch = backup?.updatedAt
        ? Date.parse(backup.updatedAt)
        : latestLocalEpoch(backupMap) || 0;

    if (backup && backupMap && backupEpoch > localEpoch) {
        bookmarks = sortByTimestampDesc(backupMap);
        persistSet(bookmarksKey, JSON.stringify(bookmarks));
        if (backupChanged) await writeBackupFile(buildBackup(bookmarks, stampWritten()));
    } else if (localEpoch > 0) {
        bookmarks = sortByTimestampDesc(local);
        if (localChanged) persistSet(bookmarksKey, JSON.stringify(bookmarks));
        await writeBackupFile(buildBackup(bookmarks, stampWritten()));
    } else if (backup && backupMap) {
        bookmarks = sortByTimestampDesc(backupMap);
        persistSet(bookmarksKey, JSON.stringify(bookmarks));
        if (backupChanged) await writeBackupFile(buildBackup(bookmarks, stampWritten()));
    } else {
        bookmarks = {};
    }
};

// ---------- persistence ----------
const persistAll = async () => {
    const text = JSON.stringify(bookmarks);
    persistSet(bookmarksKey, text);
    if (isNative()) {
        const at = stampWritten();
        try { await writeBackupFile(buildBackup(bookmarks, at)); } catch { /* ignore */ }
        return;
    }
    // In a browser there is no file behind storage. What the browser did not take (its storage
    // is full) would be gone at the next visit without a word: the reader is told now, while
    // what was written is still on the screen.
    let kept = false;
    try {
        kept = localStorage.getItem(bookmarksKey) === text;
    } catch {
        kept = false;
    }
    if (!kept) {
        window.dispatchEvent(new CustomEvent('bookmarks:not-kept'));
    }
};

// ---------- public API (original) ----------
const subscribe = (verseKey, callback) => {
    if (!subscribers[verseKey]) subscribers[verseKey] = [];
    subscribers[verseKey].push(callback);
};

const unsubscribe = (verseKey, callback) => {
    if (subscribers[verseKey]) {
        subscribers[verseKey] = subscribers[verseKey].filter(cb => cb !== callback);
        if (subscribers[verseKey].length === 0) delete subscribers[verseKey];
    }
};

const notifySubscribers = (verseKey) => {
    if (subscribers[verseKey]) {
        subscribers[verseKey].forEach(callback => callback(bookmarks[verseKey]));
    }
};

const get = (verseKey) => {
    if (Object.prototype.hasOwnProperty.call(bookmarks, verseKey)) {
        const bookmark = bookmarks[verseKey];
        return bookmark?.value !== null ? bookmark.value : bookmark?.timestamp ?? null;
    }
    return null;
};

/*
    Marks a verse, or writes the note of a marked one. `text` is the note as plain text and `rich`
    the same note with its formatting, given only when it has any. The time the verse was marked
    never changes, so the list keeps its order. A note that replaces an earlier note is stamped
    `updated`; the first note of a marked verse is not, it is only what the mark was waiting for.
*/
const write = (verseKey, { text = '', rich = null } = {}) => {
    const currentTimestamp = format(Date.now());
    const existingBookmark = bookmarks[verseKey];
    const initialTimestamp = existingBookmark?.timestamp || currentTimestamp;
    const cleaned = typeof rich === 'string' && rich ? cleanRich(rich) : '';
    const formatted = cleaned && cleaned.length <= MAX_RICH_LENGTH && hasFormatting(cleaned) ? cleaned : null;
    // The plain text of a formatted note is read off the note itself, so the two cannot differ.
    const source = formatted ? richToText(formatted) : ((text === null || text === undefined) ? '' : String(text));
    const trimmedValue = source.trim();
    const normalizedValue = trimmedValue ? trimmedValue.replace(timestampRegex, "$1 $2") : '';
    // A note that is nothing but the time the verse was marked is no note: the list used to show
    // that time in the note's place, and saving the field unchanged must not turn it into one.
    const value = trimmedValue && normalizedValue !== initialTimestamp ? trimmedValue : null;

    const next = { value, timestamp: initialTimestamp };
    if (formatted && value !== null) next.rich = formatted;
    if (existingBookmark) {
        const changed = (existingBookmark.value ?? null) !== value || (existingBookmark.rich || null) !== (next.rich || null);
        const hadHistory = typeof existingBookmark.value === 'string' || Boolean(existingBookmark.updated);
        if (changed && hadHistory) {
            next.updated = currentTimestamp;
        } else if (existingBookmark.updated) {
            next.updated = existingBookmark.updated;
        }
        if (changed) {
            next.noted = new Date().toISOString();
        } else if (isInstant(existingBookmark.noted)) {
            next.noted = existingBookmark.noted;
        }
    }
    bookmarks[verseKey] = next;

    bookmarks = sortByTimestampDesc(bookmarks);
    persistAll().then(() => notifySubscribers(verseKey));
};

const set = (verseKey, value) => write(verseKey, { text: value });

const remove = async (verseKey) => {
    const bookmark = bookmarks[verseKey];
    if (bookmark && bookmark.value) {
        const confirmed = await new Promise((resolve) => {
            const event = new CustomEvent('bookmarks:confirm-delete', {
                detail: { data: { key: verseKey, value: bookmark.value }, resolve }
            });
            window.dispatchEvent(event);
        });
        if (!confirmed) return;
    }
    delete bookmarks[verseKey];
    bookmarks = sortByTimestampDesc(bookmarks);
    await persistAll();
    notifySubscribers(verseKey);
};

const all = () => {
    const result = {};
    Object.entries(bookmarks).forEach(([key, bookmark]) => {
        result[key] = bookmark?.value !== null ? bookmark?.value : bookmark?.timestamp ?? null;
    });
    return result;
};

const describe = (key, bookmark) => ({
    key,
    value: typeof bookmark?.value === 'string' ? bookmark.value : null,
    rich: typeof bookmark?.rich === 'string' && bookmark.rich ? bookmark.rich : null,
    // When the verse was marked and when its note last changed, as times; 0 where unknown.
    created: toEpochSafe(bookmark),
    edited: toEpoch(bookmark?.updated),
});

/** Every bookmark as { key, value, rich, created, edited }, newest first. */
const entries = () => Object.entries(bookmarks).map(([key, bookmark]) => describe(key, bookmark));

/** One bookmark in the same shape, or null. */
const entry = (verseKey) => (Object.prototype.hasOwnProperty.call(bookmarks, verseKey) ? describe(verseKey, bookmarks[verseKey]) : null);

const verseOf = (key) => String(key).split(':').map((part) => parseInt(part, 10));

/** The orders the list can be shown in. */
export const BOOKMARK_ORDERS = ['newest', 'oldest', 'verse'];

/** A copy of the entries in one of those orders; an unknown order is the newest first. */
export const sortEntries = (list, order) => {
    const byKey = (a, b) => {
        const [suraA, verseA] = verseOf(a.key);
        const [suraB, verseB] = verseOf(b.key);
        if (Number.isFinite(suraA) && Number.isFinite(suraB) && suraA !== suraB) return suraA - suraB;
        if (Number.isFinite(verseA) && Number.isFinite(verseB) && verseA !== verseB) return verseA - verseB;
        return String(a.key).localeCompare(String(b.key));
    };
    const sorted = [...list];
    if (order === 'verse') {
        return sorted.sort(byKey);
    }
    const direction = order === 'oldest' ? 1 : -1;
    return sorted.sort((a, b) => ((a.created - b.created) * direction) || byKey(a, b));
};

const lower = (text, lang) => {
    try {
        return String(text).toLocaleLowerCase(lang || undefined);
    } catch (_error) {
        return String(text).toLowerCase();
    }
};

// The digits a Persian or an Arabic keyboard types, as the digits a verse number is written in.
const plainDigits = (text) => String(text)
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));

/**
 * Whether an entry answers a search. A verse number finds its bookmark: "2:255" that verse,
 * "2:" or "2:2" the ones of sura 2 that begin so, and a number alone the sura or the verse of
 * that number. Any text finds the notes it is in.
 */
export const matchesEntry = (item, query, lang) => {
    const wanted = String(query ?? '').trim();
    if (!wanted) {
        return true;
    }
    const key = String(item.key);
    const number = plainDigits(wanted);
    // "2 255", "2.255" and "2-255" are read as "2:255".
    const asKey = number.replace(/^(\d+)\s*[\s.,;:/-]\s*(\d*)$/, '$1:$2');
    if (/^\d+:\d*$/.test(asKey) && key.startsWith(asKey)) {
        return true;
    }
    if (/^\d+$/.test(number) && key.split(':').includes(number)) {
        return true;
    }
    if (typeof item.value !== 'string') {
        return false;
    }
    // In the letters of the language, and also as it always was: a Turkish reader who wrote
    // "Ibrahim" with a plain I still finds it under "ibrahim".
    return lower(item.value, lang).includes(lower(wanted, lang))
        || item.value.toLowerCase().includes(wanted.toLowerCase());
};

// Cross-tab sync (web only effect; harmless on native)
window.addEventListener('storage', (event) => {
    if (event.key === bookmarksKey) {
        bookmarks = sortByTimestampDesc(normalizeMap(storedSet(event.newValue) || {}).map);
        Object.keys(subscribers).forEach(verseKey => notifySubscribers(verseKey));
    }
});

// ---------- lifecycle & helpers ----------
export const init = async () => {
    if (initialized) return;
    initialized = true;
    await reconcile();
};

export const restoreFromBackup = async () => {
    if (!isNative()) return false; // web: use Import JSON instead
    const backup = await readBackupFile();
    if (backup && backup.bookmarks) {
        const { map } = normalizeMap(backup.bookmarks);
        bookmarks = sortByTimestampDesc(map);
        await persistAll();
        Object.keys(subscribers).forEach(verseKey => notifySubscribers(verseKey));
        return true;
    }
    return false;
};

/**
 * Export a single JSON file. On native, opens Share sheet; on web, downloads a file.
 * Provide translated UI strings via params.
 * @param {Object} opts
 * @param {string} [opts.shareTitle='Bookmarks backup']
 * @param {string} [opts.shareText='Save this JSON backup.']
 * @param {string} [opts.shareDialogTitle='Share backup']
 * @param {string} [opts.fileBaseName='bookmarks'] - base name for the file (extension added automatically)
 */
export const exportToUserFile = async ({
    shareTitle = 'Bookmarks backup',
    shareText = 'Save this JSON backup.',
    shareDialogTitle = 'Share backup',
    fileBaseName = 'bookmarks',
} = {}) => {
    const { map: sanitized } = normalizeMap(bookmarks || {});
    const payload = buildPayload(sanitized);
    const content = JSON.stringify(payload, null, 2);
    const fileName = `${fileBaseName}-${Date.now()}.json`;

    if (isNative()) {
        await Filesystem.writeFile({
            path: fileName,
            directory: Directory.Cache,
            data: content,
            encoding: 'utf8',
        });
        const { uri } = await Filesystem.getUri({ path: fileName, directory: Directory.Cache });
        await Share.share({
            title: shareTitle,
            text: shareText,
            url: uri,
            dialogTitle: shareDialogTitle,
        });
    } else {
        const blob = new Blob([content], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = fileName;
        document.body.appendChild(a); a.click(); a.remove();
        URL.revokeObjectURL(url);
    }
};

// The text of a file the reader chose. Web views before Chrome 76 have no `text()` on a file,
// and the app still runs on them.
const readText = (file) => {
    if (typeof file?.text === 'function') return file.text();
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error || new Error('unreadable'));
        reader.readAsText(file);
    });
};

// A file's entries as this version keeps them. A formatted note from a file is taken apart and
// written out again like any other, and dropped where nothing of it is formatting; its plain
// text is read off it, as it is when a note is written here, so the two cannot differ. When a
// note changed is not taken from a file.
const normalizeIncoming = (obj, fileTime) => {
    const { map, changed } = normalizeMap(obj, Number.isFinite(fileTime) ? format(fileTime) : undefined);
    Object.values(map).forEach((entry) => {
        delete entry.updated;
        delete entry.noted;
        if (typeof entry.rich !== 'string') return;
        const cleaned = cleanRich(entry.rich);
        const text = cleaned && cleaned.length <= MAX_RICH_LENGTH && hasFormatting(cleaned) ? richToText(cleaned).trim() : '';
        if (text) {
            entry.rich = cleaned;
            entry.value = text;
        } else {
            delete entry.rich;
        }
    });
    return { map, changed };
};

const SAFE_KEYS = new Set(['schema', 'updatedAt', 'bookmarks']);
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ENTRY_KEYS = new Set(['value', 'timestamp', 'rich', 'updated', 'noted']);
const MAX_BOOKMARKS = 6500;

/**
 * Why a file is not one of this app's exports, or null when it is.
 *  - Top-level keys are exactly: schema, updatedAt, bookmarks
 *  - schema is 2 or 3
 *  - updatedAt is a valid ISO date
 *  - bookmarks is an object with <= 6500 entries
 *  - each entry is { value: string|null, timestamp: "dd/mm/yyyy HH:MM:SS" } and timestamp parses
 *  - an entry may also hold `rich` (a string), which this version writes under schema 3 only,
 *    and `updated` and `noted`, which this version never writes into a file and does not take
 *    from one.
 *    A version from before these fields that runs on storage this one wrote (a device that
 *    went back) exports both under schema 2, and that file is read too
 *  - what the versions of 2025 could write is read as storage of that time is: a note held as a
 *    number or a truth value is its text, an entry without `value` is a bare mark, and an entry
 *    that is only a string is the note itself or the time of a bare mark
 */
const refusal = (payload) => {
    if (!isPlainObject(payload)) return 'Invalid backup file.';
    const topKeys = Object.keys(payload);
    if (topKeys.length !== 3 || topKeys.some(k => !SAFE_KEYS.has(k))) {
        return 'Invalid backup file (unexpected structure).';
    }
    if (payload.schema !== SCHEMA_VERSION && payload.schema !== RICH_SCHEMA_VERSION) {
        return 'Backup schema version is not supported.';
    }
    if (typeof payload.updatedAt !== 'string' || Number.isNaN(Date.parse(payload.updatedAt))) {
        return 'Backup updatedAt is invalid.';
    }
    const bm = payload.bookmarks;
    if (!isPlainObject(bm)) return 'Invalid backup file (bookmarks missing).';
    const bmKeys = Object.keys(bm);
    if (bmKeys.length > MAX_BOOKMARKS) return 'Backup contains too many bookmarks.';

    for (const k of bmKeys) {
        // A key that every object answers to (toString and its kin) is no verse.
        if (typeof k !== 'string' || RESERVED_KEYS.has(k) || k in Object.prototype) return 'Backup contains unsafe or invalid keys.';
        const v = bm[k];
        if (typeof v === 'string' && v.trim()) {
            if (timestampRegex.test(v.trim()) && toEpoch(v.trim()) > Date.now() + AHEAD_MS) return 'Backup entry timestamp is in the future.';
            continue;
        }
        if (!isPlainObject(v)) return 'Backup entry has invalid shape.';
        const vKeys = Object.keys(v);
        if (!vKeys.includes('timestamp') || vKeys.some((name) => !ENTRY_KEYS.has(name))) {
            return 'Backup entry has unexpected fields.';
        }
        const noNote = v.value === null || v.value === undefined;
        if (!noNote && !['string', 'number', 'boolean'].includes(typeof v.value)) {
            return 'Backup entry value type is invalid.';
        }
        if ('rich' in v && (typeof v.rich !== 'string' || !v.rich || v.rich.length > MAX_RICH_LENGTH || noNote)) {
            return 'Backup entry note is invalid.';
        }
        // timestamp must match our dd/mm/yyyy HH:MM:SS and be parseable
        if (typeof v.timestamp !== 'string' || !timestampRegex.test(v.timestamp)) {
            return 'Backup entry timestamp format is invalid.';
        }
        const epoch = toEpoch(v.timestamp);
        if (!Number.isFinite(epoch)) return 'Backup entry timestamp is not parseable.';
        if (epoch > Date.now() + AHEAD_MS) return 'Backup entry timestamp is in the future.';
    }
    return null;
};

// When a file was written, as it says itself, but never later than now (a file cannot come
// from the future) and never before the calendar's first day (a bare note in the file is
// marked with this time, which has to be one that can be written down).
const fileTimeOf = (payload) => Math.max(0, Math.min(Date.parse(payload.updatedAt), Date.now()));

/**
 * Preview an import (SMART merge). No changes applied.
 * Refuses a file that is not one of this app's exports (see `refusal`).
 *
 * Returns:
 *   { ok: true, stats: { totalIncoming, added, updatedNewer, skippedOlder, unchanged } }
 * or:
 *   { ok: false, error: string }
 */
export const previewImportFile = async (file) => {
    let payload;
    try {
        const text = await readText(file);
        payload = JSON.parse(text);
    } catch {
        return { ok: false, error: 'Could not read file.' };
    }
    const error = refusal(payload);
    if (error) return { ok: false, error };
    const bm = payload.bookmarks;
    const bmKeys = Object.keys(bm);

    // ----- compute SMART preview stats against current local state -----
    const fileTime = fileTimeOf(payload);
    const { map: incoming } = normalizeIncoming(bm, fileTime);
    const { map: current } = normalizeMap(bookmarks || {});

    let added = 0, updatedNewer = 0, skippedOlder = 0, unchanged = 0;

    for (const [k, inc] of Object.entries(incoming)) {
        // The same rule the import itself follows.
        const { kind } = settle(own(current, k), inc, fileTime);
        if (kind === 'added') added++;
        else if (kind === 'unchanged') unchanged++;
        else if (kind === 'updated') updatedNewer++;
        else skippedOlder++;
    }

    return {
        ok: true,
        stats: {
            totalIncoming: bmKeys.length,
            added,
            updatedNewer,
            skippedOlder,
            unchanged
        }
    };
};

/**
 * Import bookmarks from a JSON file.
 * Smart merge: adds what is missing, keeps what is not in the file, and decides the rest by
 * `incomingWins`.
 * Returns { ok, stats } and is truthy for simple boolean checks.
 */
export const importFromUserFile = async (file) => {
    try {
        const text = await readText(file);
        const payload = JSON.parse(text);
        // The screen looks at a file before it brings it in; whoever calls this without looking
        // gets the same answer.
        const error = refusal(payload);
        if (error) return { ok: false, error };

        const fileTime = fileTimeOf(payload);
        const { map: incoming } = normalizeIncoming(payload.bookmarks, fileTime);
        // The same entries the look at the file compared with: what memory holds, in the
        // present form.
        const { map: current } = normalizeMap(bookmarks || {});

        const next = { ...current };
        let added = 0, updatedNewer = 0, skippedOlder = 0, unchanged = 0;

        Object.entries(incoming).forEach(([k, inc]) => {
            const { kind, entry } = settle(own(current, k), inc, fileTime);
            if (kind === 'added') { next[k] = entry; added++; }
            else if (kind === 'unchanged') unchanged++;
            else if (kind === 'updated') { next[k] = entry; updatedNewer++; }
            else skippedOlder++;
        });

        const changedKeys = new Set();
        const allKeys = new Set([...Object.keys(current), ...Object.keys(next)]);
        allKeys.forEach((k) => {
            if (!own(current, k) || !own(next, k) || !sameEntry(current[k], next[k])) changedKeys.add(k);
        });

        bookmarks = sortByTimestampDesc(next);
        await persistAll();

        // notify value changes (note: pure reorders won't hit this)
        changedKeys.forEach((k) => notifySubscribers(k));


        return {
            ok: true,
            stats: {
                totalIncoming: Object.keys(incoming).length,
                added, updatedNewer, skippedOlder, unchanged
            }
        };
    } catch {
        return { ok: false, error: 'Could not read file.' };
    }
};

const Bookmarks = {
    subscribe,
    unsubscribe,
    get,
    set,
    write,
    remove,
    all,
    entries,
    entry,
    format,
    init,
    restoreFromBackup,
    exportToUserFile,
    previewImportFile,
    importFromUserFile,
};

export default Bookmarks;
