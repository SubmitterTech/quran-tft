// The bookmark store: what an entry holds, how the list is ordered and searched, and what a
// backup looks like to this version and to the ones before it.

const AT = (day, hour = 21, minute = 14, second = 5) => new Date(2026, 10, day, hour, minute, second);
const stamp = (day, hour = 21, minute = 14, second = 5) => `${String(day).padStart(2, '0')}/11/2026 ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;

const load = (stored) => {
  jest.resetModules();
  localStorage.clear();
  if (stored) {
    localStorage.setItem('bookmarks', JSON.stringify(stored));
  }
  // eslint-disable-next-line global-require
  const module = require('../utils/Bookmarks');
  return { Bookmarks: module.default, ...module };
};

const fileOf = (payload) => ({ text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload)) });
const stored = () => JSON.parse(localStorage.getItem('bookmarks'));
const settle = () => Promise.resolve().then(() => Promise.resolve());

beforeEach(() => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(AT(29));
});

afterEach(() => {
  jest.useRealTimers();
});

describe('an entry', () => {
  it('is the time a verse was marked, and nothing more until a note is written', async () => {
    const { Bookmarks } = load();
    Bookmarks.set('2:255', null);
    await settle();
    expect(stored()).toEqual({ '2:255': { value: null, timestamp: stamp(29) } });
    expect(Bookmarks.entry('2:255')).toEqual({ key: '2:255', value: null, rich: null, created: AT(29).getTime(), edited: 0 });
    expect(Bookmarks.entry('2:256')).toBeNull();
  });

  it('keeps the time it was marked, and notes when a note it already had was changed', async () => {
    const { Bookmarks } = load();
    Bookmarks.set('2:255', null);
    jest.setSystemTime(AT(30, 8, 0, 0));
    Bookmarks.write('2:255', { text: 'Kürsi ayeti' });
    await settle();
    // The first note is what the mark was waiting for: the list does not call it changed. The
    // device still keeps the instant it was written, for the day a file is brought in.
    expect(stored()['2:255']).toEqual({ value: 'Kürsi ayeti', timestamp: stamp(29), noted: AT(30, 8, 0, 0).toISOString() });
    expect(Bookmarks.entry('2:255')).toMatchObject({ created: AT(29).getTime(), edited: 0 });
    jest.setSystemTime(AT(30, 9, 0, 0));
    Bookmarks.write('2:255', { text: 'Kürsi ayeti, ezberlenecek' });
    await settle();
    expect(stored()['2:255']).toEqual({ value: 'Kürsi ayeti, ezberlenecek', timestamp: stamp(29), updated: stamp(30, 9, 0, 0), noted: AT(30, 9, 0, 0).toISOString() });
    expect(Bookmarks.entry('2:255')).toMatchObject({ created: AT(29).getTime(), edited: AT(30, 9, 0, 0).getTime() });
  });

  it('exports a file every version reads as long as no note has formatting, however often notes are changed', async () => {
    const { Bookmarks, buildPayload } = load();
    Bookmarks.set('2:255', null);
    Bookmarks.write('2:255', { text: 'first note' });
    Bookmarks.write('3:18', { text: 'marked and written at once' });
    await settle();
    expect(buildPayload(stored()).schema).toBe(2);
    // A note taken away and written again has a past, and says so on the device...
    Bookmarks.write('2:255', { text: '' });
    Bookmarks.write('2:255', { text: 'second note' });
    await settle();
    expect(stored()['2:255'].updated).toBe(stamp(29));
    // ...but not in the file: it stays exactly what the versions before this one read.
    const payload = buildPayload(stored());
    expect(payload.schema).toBe(2);
    expect(payload.bookmarks['2:255']).toEqual({ value: 'second note', timestamp: stamp(29) });
    Object.values(payload.bookmarks).forEach((entry) => expect(Object.keys(entry)).toEqual(['value', 'timestamp']));
  });

  it('reads its plain text off the formatted note, and keeps no space around a note', async () => {
    const { Bookmarks } = load();
    Bookmarks.write('2:255', { text: 'something else', rich: '<p><b>a</b> b</p><ul><li>c</li></ul>' });
    Bookmarks.write('3:18', { text: '  spaced  \n' });
    await settle();
    expect(stored()['2:255']).toEqual({ value: 'a b\n• c', timestamp: stamp(29), rich: '<p><b>a</b> b</p><ul><li>c</li></ul>' });
    expect(stored()['3:18'].value).toBe('spaced');
  });

  it('is not stamped again when it is saved unchanged', async () => {
    const { Bookmarks } = load();
    Bookmarks.set('2:255', null);
    Bookmarks.write('2:255', { text: 'a' });
    jest.setSystemTime(AT(30, 8, 0, 0));
    Bookmarks.write('2:255', { text: 'a', rich: '<p><b>a</b></p>' });
    jest.setSystemTime(AT(30, 9, 0, 0));
    Bookmarks.write('2:255', { text: 'a', rich: '<p><b>a</b></p>' });
    await settle();
    expect(stored()['2:255'].updated).toBe(stamp(30, 8, 0, 0));
    // An unchanged bookmark without a note stays without the field altogether.
    Bookmarks.set('3:18', null);
    Bookmarks.write('3:18', { text: '' });
    await settle();
    expect(stored()['3:18']).toEqual({ value: null, timestamp: stamp(30, 9, 0, 0) });
  });

  it('holds the formatted note only when the note has formatting', async () => {
    const { Bookmarks } = load();
    Bookmarks.write('2:255', { text: 'plain\nnote', rich: '<p>plain</p><p>note</p>' });
    Bookmarks.write('3:18', { text: 'a b', rich: '<p><b>a</b> b</p>' });
    await settle();
    expect(stored()['2:255']).toEqual({ value: 'plain\nnote', timestamp: stamp(29) });
    expect(stored()['3:18']).toEqual({ value: 'a b', timestamp: stamp(29), rich: '<p><b>a</b> b</p>' });
    expect(Bookmarks.entry('3:18').rich).toBe('<p><b>a</b> b</p>');
  });

  it('stores a formatted note only as it is cleaned', async () => {
    const { Bookmarks } = load();
    Bookmarks.write('2:255', { text: 'a', rich: '<p onclick="x()"><b style="position:fixed">a</b><script>alert(1)</script><img src=x onerror=alert(2)></p>' });
    await settle();
    expect(stored()['2:255'].rich).toBe('<p><b>a</b></p>');
  });

  it('loses its formatted note with its note', async () => {
    const { Bookmarks } = load();
    Bookmarks.write('2:255', { text: 'a', rich: '<p><b>a</b></p>' });
    jest.setSystemTime(AT(30));
    Bookmarks.write('2:255', { text: '  ', rich: '<p><b> </b></p>' });
    await settle();
    expect(stored()['2:255']).toEqual({ value: null, timestamp: stamp(29), updated: stamp(30), noted: AT(30).toISOString() });
  });

  it('is marked and noted at once without anything more than every version reads', async () => {
    const { Bookmarks } = load();
    Bookmarks.write('2:255', { text: 'written while marking' });
    Bookmarks.set('3:18', null);
    await settle();
    expect(stored()).toEqual({ '2:255': { value: 'written while marking', timestamp: stamp(29) }, '3:18': { value: null, timestamp: stamp(29) } });
  });

  it('does not take the time it was marked for a note', async () => {
    const { Bookmarks } = load();
    Bookmarks.set('2:255', null);
    Bookmarks.set('2:255', stamp(29));
    await settle();
    expect(stored()['2:255']).toEqual({ value: null, timestamp: stamp(29) });
  });

  it('answers the older calls as it always did', () => {
    const { Bookmarks } = load({ '2:255': { value: 'note', timestamp: stamp(1) }, '3:18': { value: null, timestamp: stamp(2) } });
    expect(Bookmarks.get('2:255')).toBe('note');
    expect(Bookmarks.get('3:18')).toBe(stamp(2));
    expect(Bookmarks.get('4:1')).toBeNull();
    expect(Bookmarks.all()).toEqual({ '3:18': stamp(2), '2:255': 'note' });
  });

  it('tells a subscriber about the whole entry', async () => {
    const { Bookmarks } = load();
    const seen = [];
    Bookmarks.subscribe('2:255', (value) => seen.push(value));
    Bookmarks.write('2:255', { text: 'a', rich: '<p><b>a</b></p>' });
    await settle();
    expect(seen).toEqual([{ value: 'a', timestamp: stamp(29), rich: '<p><b>a</b></p>' }]);
  });
});

describe('a write the browser does not take', () => {
  it('is told to the reader at once, since in a browser nothing else holds the bookmarks', async () => {
    const { Bookmarks } = load({ '2:255': { value: 'kept', timestamp: stamp(1) } });
    const told = jest.fn();
    window.addEventListener('bookmarks:not-kept', told);
    Bookmarks.write('3:18', { text: 'this one fits' });
    await settle();
    expect(told).not.toHaveBeenCalled();
    // The browser's storage is full: it refuses the next write.
    const full = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    Bookmarks.write('4:1', { text: 'this one does not' });
    await settle();
    expect(told).toHaveBeenCalledTimes(1);
    expect(stored()['4:1']).toBeUndefined();
    full.mockRestore();
    // With room again the next write is kept, and nothing is said.
    Bookmarks.write('4:1', { text: 'written again' });
    await settle();
    expect(told).toHaveBeenCalledTimes(1);
    expect(stored()['4:1'].value).toBe('written again');
    window.removeEventListener('bookmarks:not-kept', told);
  });
});

describe('the list', () => {
  const sample = () => load({
    '3:18': { value: 'Tanrı, melekler', timestamp: stamp(6) },
    '2:255': { value: 'Kürsi ayeti\nBkz. 59:22', timestamp: stamp(29) },
    '17:36': { value: null, timestamp: stamp(14) },
    '2:30': { value: 'İnsan yeryüzünde', timestamp: stamp(14) },
    '12:2': { value: 'arapça', timestamp: stamp(1) },
  });
  const keys = (list) => list.map((item) => item.key);

  it('comes newest first, as it always has', () => {
    const { Bookmarks, sortEntries } = sample();
    expect(keys(Bookmarks.entries())).toEqual(['2:255', '17:36', '2:30', '3:18', '12:2']);
    expect(keys(sortEntries(Bookmarks.entries(), 'newest'))).toEqual(['2:255', '2:30', '17:36', '3:18', '12:2']);
    expect(keys(sortEntries(Bookmarks.entries(), 'something else'))).toEqual(['2:255', '2:30', '17:36', '3:18', '12:2']);
  });

  it('can come oldest first or in the order of the verses', () => {
    const { Bookmarks, sortEntries, BOOKMARK_ORDERS } = sample();
    expect(BOOKMARK_ORDERS).toEqual(['newest', 'oldest', 'verse']);
    expect(keys(sortEntries(Bookmarks.entries(), 'oldest'))).toEqual(['12:2', '3:18', '2:30', '17:36', '2:255']);
    // By number, not by how the keys read: 2:30 before 2:255, sura 12 after sura 3.
    expect(keys(sortEntries(Bookmarks.entries(), 'verse'))).toEqual(['2:30', '2:255', '3:18', '12:2', '17:36']);
  });

  it('is not changed by being sorted', () => {
    const { Bookmarks, sortEntries } = sample();
    const list = Bookmarks.entries();
    const before = keys(list);
    sortEntries(list, 'verse');
    expect(keys(list)).toEqual(before);
  });

  it('is searched by verse number', () => {
    const { Bookmarks, matchesEntry } = sample();
    const find = (query) => keys(Bookmarks.entries().filter((item) => matchesEntry(item, query, 'tr'))).sort();
    expect(find('2:255')).toEqual(['2:255']);
    expect(find('2:')).toEqual(['2:255', '2:30']);
    expect(find('2:3')).toEqual(['2:30']);
    expect(find('2 255')).toEqual(['2:255']);
    expect(find('2.255')).toEqual(['2:255']);
    expect(find(' 17:36 ')).toEqual(['17:36']);
    // A number alone is a sura or a verse of that number, and whatever note mentions it.
    expect(find('2')).toEqual(['12:2', '2:255', '2:30']);
    expect(find('36')).toEqual(['17:36']);
    expect(find('59')).toEqual(['2:255']);
    expect(find('1')).toEqual([]);
  });

  it('is searched by the words of a note, in the letters of the language', () => {
    const { Bookmarks, matchesEntry } = sample();
    const find = (query, lang = 'tr') => keys(Bookmarks.entries().filter((item) => matchesEntry(item, query, lang))).sort();
    expect(find('kürsi')).toEqual(['2:255']);
    expect(find('MELEK')).toEqual(['3:18']);
    expect(find('insan')).toEqual(['2:30']);
    expect(find('INSAN')).toEqual([]);
    expect(find('bkz. 59')).toEqual(['2:255']);
    expect(find('yok')).toEqual([]);
    expect(find('')).toEqual(['12:2', '17:36', '2:255', '2:30', '3:18']);
    expect(find('arapça', 'not a language')).toEqual(['12:2']);
  });

  it('is searched with the digits of a Persian or an Arabic keyboard too', () => {
    const { Bookmarks, matchesEntry } = sample();
    const find = (query) => keys(Bookmarks.entries().filter((item) => matchesEntry(item, query, 'fa'))).sort();
    expect(find('۲:۲۵۵')).toEqual(['2:255']);
    expect(find('٢:٣')).toEqual(['2:30']);
    expect(find('۳۶')).toEqual(['17:36']);
    expect(find('۱۷ ۳۶')).toEqual(['17:36']);
  });

  it('finds a word written with a plain capital I under its small letter in Turkish too', () => {
    const { Bookmarks, matchesEntry } = load({
      '14:35': { value: 'Ibrahim dua etti', timestamp: stamp(3) },
      '2:124': { value: 'İbrahim sınandı', timestamp: stamp(4) },
      '6:74': { value: 'ISSIZ bir yer', timestamp: stamp(5) },
    });
    const find = (query) => keys(Bookmarks.entries().filter((item) => matchesEntry(item, query, 'tr'))).sort();
    expect(find('ibrahim')).toEqual(['14:35', '2:124']);
    expect(find('ıssız')).toEqual(['6:74']);
    expect(find('issiz')).toEqual(['6:74']);
  });
});

describe('a backup', () => {
  it('is written as every version reads it while no entry needs more', () => {
    const { buildPayload } = load();
    const payload = buildPayload({ '2:255': { value: 'note', timestamp: stamp(1) }, '3:18': { value: null, timestamp: stamp(2) } });
    expect(Object.keys(payload)).toEqual(['schema', 'updatedAt', 'bookmarks']);
    expect(payload.schema).toBe(2);
    Object.values(payload.bookmarks).forEach((entry) => {
      expect(Object.keys(entry)).toEqual(['value', 'timestamp']);
    });
  });

  it('is written as schema 3 only once a note has formatting, and never says when a note changed', () => {
    const { buildPayload } = load();
    const formatted = buildPayload({ '2:255': { value: 'a', timestamp: stamp(1), rich: '<p><b>a</b></p>', updated: stamp(4) }, '3:18': { value: 'b', timestamp: stamp(2), updated: stamp(3) }, '4:1': { value: null, timestamp: stamp(2) } });
    expect(formatted.schema).toBe(3);
    expect(formatted.bookmarks).toEqual({ '2:255': { value: 'a', timestamp: stamp(1), rich: '<p><b>a</b></p>' }, '3:18': { value: 'b', timestamp: stamp(2) }, '4:1': { value: null, timestamp: stamp(2) } });
    const changedOnly = buildPayload({ '2:255': { value: 'a', timestamp: stamp(1), updated: stamp(3) } });
    expect(changedOnly.schema).toBe(2);
    expect(changedOnly.bookmarks).toEqual({ '2:255': { value: 'a', timestamp: stamp(1) } });
  });

  it('carries no field it does not know', () => {
    const { buildPayload } = load();
    const payload = buildPayload({ '2:255': { value: 'a', timestamp: stamp(1), rich: '<p><b>a</b></p>', stray: 1 } });
    expect(payload.bookmarks['2:255']).toEqual({ value: 'a', timestamp: stamp(1), rich: '<p><b>a</b></p>' });
  });

  const older = { schema: 2, updatedAt: '2026-11-20T10:00:00.000Z', bookmarks: { '2:255': { value: 'note', timestamp: stamp(1) }, '3:18': { value: null, timestamp: stamp(2) } } };
  const newer = { schema: 3, updatedAt: '2026-11-20T10:00:00.000Z', bookmarks: { '2:255': { value: 'a', timestamp: stamp(1), rich: '<p><b>a</b></p>' }, '3:18': { value: null, timestamp: stamp(2) } } };

  it('of either schema is accepted', async () => {
    const { previewImportFile } = load();
    await expect(previewImportFile(fileOf(older))).resolves.toEqual({ ok: true, stats: { totalIncoming: 2, added: 2, updatedNewer: 0, skippedOlder: 0, unchanged: 0 } });
    await expect(previewImportFile(fileOf(newer))).resolves.toEqual({ ok: true, stats: { totalIncoming: 2, added: 2, updatedNewer: 0, skippedOlder: 0, unchanged: 0 } });
  });

  it('is turned away when it is not what this app writes', async () => {
    const { previewImportFile } = load();
    const refused = async (payload) => (await previewImportFile(fileOf(payload))).ok;
    const withEntry = (schema, entry) => ({ schema, updatedAt: older.updatedAt, bookmarks: { '2:255': entry } });
    await expect(refused('not json')).resolves.toBe(false);
    await expect(refused({ ...older, schema: 4 })).resolves.toBe(false);
    await expect(refused({ ...older, schema: 1 })).resolves.toBe(false);
    await expect(refused({ ...older, extra: true })).resolves.toBe(false);
    await expect(refused(withEntry(2, { value: 'a', timestamp: stamp(1), other: 1 }))).resolves.toBe(false);
    await expect(refused(withEntry(3, { value: 'a', timestamp: stamp(1), other: 1 }))).resolves.toBe(false);
    await expect(refused(withEntry(3, { value: 'a', timestamp: stamp(1), rich: 7 }))).resolves.toBe(false);
    await expect(refused(withEntry(3, { value: 'a', timestamp: stamp(1), rich: '' }))).resolves.toBe(false);
    await expect(refused(withEntry(3, { value: null, timestamp: stamp(1), rich: '<p><b>a</b></p>' }))).resolves.toBe(false);
    await expect(refused(withEntry(3, { value: 'a', timestamp: stamp(1), rich: `<p><b>${'a'.repeat(500001)}</b></p>` }))).resolves.toBe(false);
    await expect(refused(withEntry(3, { value: 'a', timestamp: stamp(1), rich: '<p><b>a</b></p>' }))).resolves.toBe(true);
    await expect(refused(withEntry(2, { value: { text: 'a' }, timestamp: stamp(1) }))).resolves.toBe(false);
    await expect(refused(withEntry(2, { value: 'a' }))).resolves.toBe(false);
    await expect(refused(withEntry(2, ''))).resolves.toBe(false);
    await expect(refused(withEntry(2, 7))).resolves.toBe(false);
    await expect(refused(withEntry(2, ['a']))).resolves.toBe(false);
  });

  it('is not turned away because a verse was marked in another time zone, only when no time zone explains the time', async () => {
    const { previewImportFile } = load();
    const marked = (timestamp) => previewImportFile(fileOf({ schema: 2, updatedAt: '2026-11-20T10:00:00.000Z', bookmarks: { '2:255': { value: 'a', timestamp } } }));
    // It is 21:14 on the 29th here. A reader fourteen hours further east marked this at 11:00 on the 30th.
    await expect(marked('30/11/2026 11:00:00')).resolves.toMatchObject({ ok: true });
    await expect(marked('30/11/2026 23:00:00')).resolves.toMatchObject({ ok: true });
    await expect(marked('01/12/2026 00:00:00')).resolves.toEqual({ ok: false, error: 'Backup entry timestamp is in the future.' });
  });

  it('reads what the versions of 2025 could write into a file, as storage of that time is read', async () => {
    // Before January 2026 an export wrote the entries as they stood: a note kept as a number,
    // an entry without a note field, even a bare string. No version would take such a file back.
    const { importFromUserFile, previewImportFile } = load({ '9:1': { value: 'marked after the file was written', timestamp: stamp(25) } });
    const file = fileOf({
      schema: 2,
      updatedAt: AT(20).toISOString(),
      bookmarks: {
        '5:1': { value: 1700000000000, timestamp: stamp(4) },
        '6:1': { timestamp: stamp(5) },
        '7:1': 'a bare note',
        '8:1': stamp(6),
        '9:1': 'a bare note for a verse marked here since',
      },
    });
    const expected = { ok: true, stats: { totalIncoming: 5, added: 4, updatedNewer: 0, skippedOlder: 1, unchanged: 0 } };
    await expect(previewImportFile(file)).resolves.toEqual(expected);
    await expect(importFromUserFile(file)).resolves.toEqual(expected);
    expect(stored()).toEqual({
      '9:1': { value: 'marked after the file was written', timestamp: stamp(25) },
      // A note without a time of its own was marked no later than the file was written.
      '7:1': { value: 'a bare note', timestamp: stamp(20) },
      '8:1': { value: null, timestamp: stamp(6) },
      '6:1': { value: null, timestamp: stamp(5) },
      '5:1': { value: '1700000000000', timestamp: stamp(4) },
    });
  });

  it('is turned away for a key that is no verse but a name every object answers to', async () => {
    const { importFromUserFile, previewImportFile } = load({ '2:255': { value: 'here', timestamp: stamp(1) } });
    for (const key of ['toString', 'valueOf', 'hasOwnProperty', 'constructor', '__proto__']) {
      const text = `{"schema":2,"updatedAt":"2026-11-20T10:00:00.000Z","bookmarks":{"${key}":{"value":"x","timestamp":"${stamp(2)}"}}}`;
      await expect(previewImportFile(fileOf(text))).resolves.toEqual({ ok: false, error: 'Backup contains unsafe or invalid keys.' });
      await expect(importFromUserFile(fileOf(text))).resolves.toEqual({ ok: false, error: 'Backup contains unsafe or invalid keys.' });
    }
    expect(stored()).toEqual({ '2:255': { value: 'here', timestamp: stamp(1) } });
  });

  it('cannot be made to look newer than it is by a time it gives itself', async () => {
    const { Bookmarks, importFromUserFile, previewImportFile } = load({ '2:255': { value: 'first', timestamp: stamp(1) } });
    jest.setSystemTime(AT(25));
    Bookmarks.write('2:255', { text: 'changed here on the 25th' });
    await settle();
    jest.setSystemTime(AT(29));
    // A bare time of a mark far ahead is refused like any other.
    await expect(previewImportFile(fileOf({ schema: 2, updatedAt: '2026-11-20T10:00:00.000Z', bookmarks: { '9:1': '01/01/2099 00:00:00' } }))).resolves.toEqual({ ok: false, error: 'Backup entry timestamp is in the future.' });
    // A file that says it was written in 2099 was written by now at the latest: a bare note
    // in it is marked now and no later, and a note changed here on the 25th... is older than now.
    const file = fileOf({ schema: 2, updatedAt: '2099-01-01T00:00:00.000Z', bookmarks: { '9:1': 'a bare note', '2:255': { value: 'from the file', timestamp: stamp(1) } } });
    await expect(importFromUserFile(file)).resolves.toMatchObject({ ok: true, stats: { added: 1, updatedNewer: 1 } });
    expect(stored()['9:1']).toEqual({ value: 'a bare note', timestamp: stamp(29) });
  });

  it('gives a bare note a time that can be written down, whatever time the file gives itself', async () => {
    // A file that says it was written before the calendar's first day: a bare note in it used
    // to get a number for its time, and every later sort broke on it.
    const { Bookmarks, importFromUserFile, previewImportFile } = load({ '9:1': { value: 'here', timestamp: stamp(3) } });
    const file = fileOf({ schema: 2, updatedAt: '1969-06-01T00:00:00.000Z', bookmarks: { '2:255': 'bir not', '3:18': 'başka not', '9:1': 'a third' } });
    const expected = { ok: true, stats: { totalIncoming: 3, added: 2, updatedNewer: 0, skippedOlder: 1, unchanged: 0 } };
    await expect(previewImportFile(file)).resolves.toEqual(expected);
    await expect(importFromUserFile(file)).resolves.toEqual(expected);
    Object.values(stored()).forEach((entry) => expect(entry.timestamp).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}$/));
    expect(stored()['2:255'].value).toBe('bir not');
    // And the store goes on working.
    Bookmarks.write('4:1', { text: 'written afterwards' });
    await settle();
    expect(Object.keys(stored())[0]).toBe('4:1');
  });

  it('does not hold a note written by a clock that was years ahead against every file', async () => {
    const { importFromUserFile, previewImportFile } = load({
      '2:255': { value: 'written when the clock said 2031', timestamp: stamp(1), noted: '2031-01-01T00:00:00.000Z' },
      '3:18': { value: 'written a few minutes ago by a clock a little fast', timestamp: stamp(2), noted: new Date(AT(29).getTime() + 5 * 60 * 1000).toISOString() },
    });
    const file = fileOf({
      schema: 2,
      updatedAt: AT(20).toISOString(),
      bookmarks: { '2:255': { value: 'from the file', timestamp: stamp(5) }, '3:18': { value: 'from the file too', timestamp: stamp(6) } },
    });
    const expected = { ok: true, stats: { totalIncoming: 2, added: 0, updatedNewer: 1, skippedOlder: 1, unchanged: 0 } };
    await expect(previewImportFile(file)).resolves.toEqual(expected);
    await expect(importFromUserFile(file)).resolves.toEqual(expected);
    expect(stored()['2:255']).toEqual({ value: 'from the file', timestamp: stamp(5) });
    expect(stored()['3:18'].value).toBe('written a few minutes ago by a clock a little fast');
  });

  it('compares a file with the same entries when it is looked at and when it is brought in', async () => {
    // Memory may hold an entry as it stood in storage, before the start has brought it to the
    // present form: here a time with two spaces in it.
    const { importFromUserFile, previewImportFile } = load({ '2:255': { value: 'a', timestamp: '01/11/2026  21:14:05' } });
    const file = fileOf({ schema: 2, updatedAt: AT(20).toISOString(), bookmarks: { '2:255': { value: 'a', timestamp: stamp(1) } } });
    const expected = { ok: true, stats: { totalIncoming: 1, added: 0, updatedNewer: 0, skippedOlder: 0, unchanged: 1 } };
    await expect(previewImportFile(file)).resolves.toEqual(expected);
    await expect(importFromUserFile(file)).resolves.toEqual(expected);
  });

  it('is turned away by the import itself as by the look at it before', async () => {
    const { importFromUserFile } = load({ '2:255': { value: 'here', timestamp: stamp(1) } });
    await expect(importFromUserFile(fileOf({ schema: 4, updatedAt: '2026-11-20T10:00:00.000Z', bookmarks: { '3:18': { value: 'x', timestamp: stamp(2) } } }))).resolves.toEqual({ ok: false, error: 'Backup schema version is not supported.' });
    await expect(importFromUserFile(fileOf({ bookmarks: { '3:18': { value: 'x', timestamp: stamp(2) } } }))).resolves.toEqual({ ok: false, error: 'Invalid backup file (unexpected structure).' });
    await expect(importFromUserFile(fileOf('not json'))).resolves.toEqual({ ok: false, error: 'Could not read file.' });
    expect(stored()).toEqual({ '2:255': { value: 'here', timestamp: stamp(1) } });
  });

  it('is not turned away for saying when a note changed, and that is not taken from it', async () => {
    // A device that went back to an earlier version: that version exports whatever the entries
    // hold, the newer fields among them, and calls it schema 2. No earlier version reads such a
    // file; this one must. Whatever stands in `updated`, even a time ahead of this device's
    // clock or no time at all, cannot be a reason to refuse a reader's whole file.
    const { importFromUserFile, previewImportFile } = load();
    const hybrid = {
      schema: 2,
      updatedAt: '2026-11-20T10:00:00.000Z',
      bookmarks: {
        '2:255': { value: 'a', timestamp: stamp(1), updated: stamp(5), rich: '<p><b>a</b></p>' },
        '3:18': { value: 'b', timestamp: stamp(2), updated: '29/11/2026 23:30:00' },
        '4:1': { value: null, timestamp: stamp(3), updated: 'yesterday' },
      },
    };
    const expected = { ok: true, stats: { totalIncoming: 3, added: 3, updatedNewer: 0, skippedOlder: 0, unchanged: 0 } };
    await expect(previewImportFile(fileOf(hybrid))).resolves.toEqual(expected);
    await expect(importFromUserFile(fileOf(hybrid))).resolves.toEqual(expected);
    expect(stored()).toEqual({
      '4:1': { value: null, timestamp: stamp(3) },
      '3:18': { value: 'b', timestamp: stamp(2) },
      '2:255': { value: 'a', timestamp: stamp(1), rich: '<p><b>a</b></p>' },
    });
  });

  it('is read where a chosen file cannot hand over its own text, as in the oldest web views the app runs on', async () => {
    const { importFromUserFile, previewImportFile } = load();
    const file = new Blob([JSON.stringify(older)], { type: 'application/json' });
    // The test engine is one of those: its files have no text() of their own.
    expect(typeof file.text).toBe('undefined');
    jest.useRealTimers();
    await expect(previewImportFile(file)).resolves.toMatchObject({ ok: true, stats: { totalIncoming: 2, added: 2 } });
    await expect(importFromUserFile(file)).resolves.toMatchObject({ ok: true, stats: { added: 2 } });
    expect(stored()['2:255']).toEqual({ value: 'note', timestamp: stamp(1) });
    await expect(previewImportFile(new Blob(['not json']))).resolves.toEqual({ ok: false, error: 'Could not read file.' });
  });

  it('is merged entry by entry: the verse marked later wins, and at one moment the file does', async () => {
    const { Bookmarks, importFromUserFile, previewImportFile } = load({
      '2:255': { value: 'marked later here', timestamp: stamp(8) },
      '3:18': { value: 'marked earlier here', timestamp: stamp(2) },
      '4:1': { value: 'only here', timestamp: stamp(3) },
      '6:1': { value: 'same moment, changed here before the file was written', timestamp: stamp(4), updated: stamp(10) },
    });
    const incoming = {
      schema: 3,
      updatedAt: AT(20).toISOString(),
      bookmarks: {
        '2:255': { value: 'a', timestamp: stamp(1), rich: '<p><b>a</b></p>' },
        '3:18': { value: 'written elsewhere', timestamp: stamp(5) },
        '5:1': { value: null, timestamp: stamp(6) },
        '6:1': { value: 'from the file', timestamp: stamp(4) },
      },
    };
    const expected = { totalIncoming: 4, added: 1, updatedNewer: 2, skippedOlder: 1, unchanged: 0 };
    await expect(previewImportFile(fileOf(incoming))).resolves.toEqual({ ok: true, stats: expected });
    await expect(importFromUserFile(fileOf(incoming))).resolves.toEqual({ ok: true, stats: expected });
    expect(stored()).toEqual({
      '2:255': { value: 'marked later here', timestamp: stamp(8) },
      '5:1': { value: null, timestamp: stamp(6) },
      '3:18': { value: 'written elsewhere', timestamp: stamp(5) },
      '6:1': { value: 'from the file', timestamp: stamp(4) },
      '4:1': { value: 'only here', timestamp: stamp(3) },
    });
    expect(Bookmarks.entry('3:18').value).toBe('written elsewhere');
    // The same file a second time changes nothing.
    await expect(previewImportFile(fileOf(incoming))).resolves.toEqual({ ok: true, stats: { totalIncoming: 4, added: 0, updatedNewer: 0, skippedOlder: 1, unchanged: 3 } });
  });

  it('does not take away what was written after the file was made', async () => {
    // The file is a reader's own backup of the 20th. Since then a first note was written on a
    // verse that was only marked, and another note was changed.
    const before = {
      '2:255': { value: 'first note, written on the 25th', timestamp: stamp(1) },
      '3:18': { value: 'changed on the 27th', timestamp: stamp(2), updated: stamp(27) },
      '4:1': { value: 'as it was', timestamp: stamp(3), updated: stamp(12) },
    };
    const { importFromUserFile, previewImportFile } = load(before);
    const backup = {
      schema: 2,
      updatedAt: AT(20).toISOString(),
      bookmarks: {
        '2:255': { value: null, timestamp: stamp(1) },
        '3:18': { value: 'as it was on the 20th', timestamp: stamp(2) },
        '4:1': { value: 'as it was', timestamp: stamp(3) },
      },
    };
    const expected = { ok: true, stats: { totalIncoming: 3, added: 0, updatedNewer: 0, skippedOlder: 2, unchanged: 1 } };
    await expect(previewImportFile(fileOf(backup))).resolves.toEqual(expected);
    await expect(importFromUserFile(fileOf(backup))).resolves.toEqual(expected);
    // Nothing moved, and a note the file agrees with keeps the day it was changed.
    expect(stored()).toEqual({ '4:1': before['4:1'], '3:18': before['3:18'], '2:255': before['2:255'] });
  });

  it('keeps a first note written after the file was made, though the file holds another note for that verse', async () => {
    // Marked on the 1st on two devices that share their bookmarks. The other device wrote its
    // note and exported on the 20th; this one wrote its first note on the 25th.
    const { Bookmarks, importFromUserFile, previewImportFile } = load({ '2:255': { value: null, timestamp: stamp(1) }, '3:18': { value: null, timestamp: stamp(2) } });
    jest.setSystemTime(AT(25));
    Bookmarks.write('2:255', { text: 'written here on the 25th' });
    Bookmarks.write('3:18', { text: 'written here on the 25th too' });
    await settle();
    jest.setSystemTime(AT(29));
    const file = fileOf({
      schema: 2,
      updatedAt: AT(20).toISOString(),
      bookmarks: {
        '2:255': { value: 'written there before the 20th', timestamp: stamp(1) },
        '3:18': { value: 'marked later there, written before the 20th', timestamp: stamp(9) },
      },
    });
    const expected = { ok: true, stats: { totalIncoming: 2, added: 0, updatedNewer: 0, skippedOlder: 2, unchanged: 0 } };
    await expect(previewImportFile(file)).resolves.toEqual(expected);
    await expect(importFromUserFile(file)).resolves.toEqual(expected);
    expect(stored()['2:255'].value).toBe('written here on the 25th');
    expect(stored()['3:18'].value).toBe('written here on the 25th too');
  });

  it('keeps a note taken away here after the file was made', async () => {
    const { Bookmarks, importFromUserFile } = load({ '2:255': { value: 'an old note', timestamp: stamp(1) } });
    jest.setSystemTime(AT(25));
    Bookmarks.write('2:255', { text: '' });
    await settle();
    jest.setSystemTime(AT(29));
    await expect(importFromUserFile(fileOf({ schema: 2, updatedAt: AT(20).toISOString(), bookmarks: { '2:255': { value: 'an old note', timestamp: stamp(1) } } }))).resolves.toMatchObject({ stats: { skippedOlder: 1 } });
    expect(stored()['2:255'].value).toBeNull();
  });

  it('knows a note is newer by the instant it was written, not by a time of day that moves with the time zone', async () => {
    // Written at 14:00 universal time where the clock showed 06:00; the device has since moved
    // east and reads that time of day as 03:00 universal. The file was written at 12:00.
    const here = { value: 'written after the file', timestamp: stamp(1), updated: '11/11/2026 06:00:00', noted: '2026-11-11T14:00:00.000Z' };
    const earlier = { value: 'written before the file', timestamp: stamp(2), updated: '11/11/2026 20:00:00', noted: '2026-11-11T09:00:00.000Z' };
    const { importFromUserFile, previewImportFile } = load({ '2:255': here, '3:18': earlier });
    const file = fileOf({
      schema: 2,
      updatedAt: '2026-11-11T12:00:00.000Z',
      bookmarks: { '2:255': { value: 'older text', timestamp: stamp(1) }, '3:18': { value: 'text of the file', timestamp: stamp(2) } },
    });
    const expected = { ok: true, stats: { totalIncoming: 2, added: 0, updatedNewer: 1, skippedOlder: 1, unchanged: 0 } };
    await expect(previewImportFile(file)).resolves.toEqual(expected);
    await expect(importFromUserFile(file)).resolves.toEqual(expected);
    expect(stored()['2:255']).toEqual(here);
    expect(stored()['3:18']).toEqual({ value: 'text of the file', timestamp: stamp(2) });
  });

  it('keeps a note changed a moment after its own file was written', async () => {
    const { Bookmarks, buildPayload, importFromUserFile } = load({ '2:255': { value: 'as exported', timestamp: stamp(1) } });
    const file = fileOf(buildPayload(stored()));
    jest.setSystemTime(new Date(AT(29).getTime() + 400));
    Bookmarks.write('2:255', { text: 'changed within the same second' });
    await settle();
    await expect(importFromUserFile(file)).resolves.toMatchObject({ stats: { skippedOlder: 1, updatedNewer: 0 } });
    expect(stored()['2:255'].value).toBe('changed within the same second');
  });

  it('does not take the formatting of a note away for a file that has the same words without it', async () => {
    // Any version before formatting writes the words only. The same words in such a file say
    // nothing against the formatting here.
    const mine = {
      '2:255': { value: 'a note', timestamp: stamp(1), rich: '<p><b>a note</b></p>', updated: stamp(3) },
      '3:18': { value: 'another', timestamp: stamp(2), rich: '<p>an<i>other</i></p>' },
      '4:1': { value: 'plain here', timestamp: stamp(4) },
    };
    const { importFromUserFile, previewImportFile } = load(mine);
    const file = fileOf({
      schema: 3,
      updatedAt: AT(20).toISOString(),
      bookmarks: {
        '2:255': { value: 'a note', timestamp: stamp(1) },
        // Marked later there: the mark follows the file, the formatting stays.
        '3:18': { value: 'another', timestamp: stamp(6) },
        // The other way round the formatting comes in.
        '4:1': { value: 'plain here', timestamp: stamp(4), rich: '<p>plain <u>here</u></p>' },
      },
    });
    const expected = { ok: true, stats: { totalIncoming: 3, added: 0, updatedNewer: 2, skippedOlder: 0, unchanged: 1 } };
    await expect(previewImportFile(file)).resolves.toEqual(expected);
    await expect(importFromUserFile(file)).resolves.toEqual(expected);
    expect(stored()['2:255']).toEqual(mine['2:255']);
    expect(stored()['3:18']).toEqual({ value: 'another', timestamp: stamp(6), rich: '<p>an<i>other</i></p>' });
    expect(stored()['4:1']).toEqual({ value: 'plain here', timestamp: stamp(4), rich: '<p>plain <u>here</u></p>' });
  });

  it('keeps them whichever of the two was marked later', async () => {
    const before = {
      '2:255': { value: 'a note on a verse marked on the 1st', timestamp: stamp(1) },
      '3:18': { value: 'changed on the 27th', timestamp: stamp(2), updated: stamp(27) },
    };
    const { importFromUserFile, previewImportFile } = load(before);
    const file = fileOf({
      schema: 2,
      updatedAt: AT(20).toISOString(),
      bookmarks: {
        // Marked later elsewhere, without a note: a bare mark takes no note away.
        '2:255': { value: null, timestamp: stamp(5) },
        // Marked later elsewhere, but the note here was changed after the file was written.
        '3:18': { value: 'older text', timestamp: stamp(6) },
      },
    });
    const expected = { ok: true, stats: { totalIncoming: 2, added: 0, updatedNewer: 0, skippedOlder: 2, unchanged: 0 } };
    await expect(previewImportFile(file)).resolves.toEqual(expected);
    await expect(importFromUserFile(file)).resolves.toEqual(expected);
    expect(stored()).toEqual({ '3:18': before['3:18'], '2:255': before['2:255'] });
  });

  it('still lets a file made later bring a note for a bare mark, or another text', async () => {
    const { importFromUserFile } = load({
      '3:18': { value: 'changed on the 12th', timestamp: stamp(2), updated: stamp(12) },
      '4:1': { value: null, timestamp: stamp(3) },
    });
    await expect(importFromUserFile(fileOf({
      schema: 2,
      updatedAt: AT(20).toISOString(),
      bookmarks: {
        // Written after the change here: nothing says the note here is the newer one.
        '3:18': { value: 'from the file of the 20th', timestamp: stamp(2) },
        '4:1': { value: 'a note for a bare mark', timestamp: stamp(3) },
      },
    }))).resolves.toEqual({ ok: true, stats: { totalIncoming: 2, added: 0, updatedNewer: 2, skippedOlder: 0, unchanged: 0 } });
    expect(stored()).toEqual({ '4:1': { value: 'a note for a bare mark', timestamp: stamp(3) }, '3:18': { value: 'from the file of the 20th', timestamp: stamp(2) } });
  });

  it('gives back unchanged what this device exported, and keeps what the device knows about it', async () => {
    const mine = {
      '2:255': { value: 'a', timestamp: stamp(1), rich: '<p><b>a</b></p>', updated: stamp(9) },
      '3:18': { value: 'b', timestamp: stamp(2), updated: stamp(8) },
      '4:1': { value: null, timestamp: stamp(3) },
    };
    const { buildPayload, importFromUserFile, previewImportFile } = load(mine);
    const file = fileOf(buildPayload(stored()));
    const expected = { ok: true, stats: { totalIncoming: 3, added: 0, updatedNewer: 0, skippedOlder: 0, unchanged: 3 } };
    await expect(previewImportFile(file)).resolves.toEqual(expected);
    await expect(importFromUserFile(file)).resolves.toEqual(expected);
    expect(stored()).toEqual({ '4:1': mine['4:1'], '3:18': mine['3:18'], '2:255': mine['2:255'] });
  });

  it('brings a formatted note in only as it is cleaned', async () => {
    const { importFromUserFile } = load();
    await importFromUserFile(fileOf({
      schema: 3,
      updatedAt: '2026-11-20T10:00:00.000Z',
      bookmarks: {
        '2:255': { value: 'a', timestamp: stamp(1), rich: '<p onclick="x()"><b>a</b><script>alert(1)</script><img src=x onerror=alert(2)></p>' },
        '3:18': { value: 'plain', timestamp: stamp(2), rich: '<div>plain</div>' },
      },
    }));
    expect(stored()).toEqual({ '3:18': { value: 'plain', timestamp: stamp(2) }, '2:255': { value: 'a', timestamp: stamp(1), rich: '<p><b>a</b></p>' } });
  });

  it('reads the plain text of a formatted note off the note, whatever the file says it is', async () => {
    // The list shows the formatted note; the search, the question before a bookmark is removed
    // and every earlier version show the plain text. A file must not make the two differ.
    const { importFromUserFile, previewImportFile } = load({ '4:1': { value: 'bold and plain', timestamp: stamp(3), rich: '<p><b>bold</b> and plain</p>' } });
    const file = fileOf({
      schema: 3,
      updatedAt: '2026-11-20T10:00:00.000Z',
      bookmarks: {
        '2:255': { value: 'harmless', timestamp: stamp(1), rich: '<p><b>something else</b> entirely</p><p>second line</p>' },
        '4:1': { value: 'not the text of the note', timestamp: stamp(3), rich: '<p><b>bold</b> and plain</p>' },
      },
    });
    const expected = { ok: true, stats: { totalIncoming: 2, added: 1, updatedNewer: 0, skippedOlder: 0, unchanged: 1 } };
    await expect(previewImportFile(file)).resolves.toEqual(expected);
    await expect(importFromUserFile(file)).resolves.toEqual(expected);
    expect(stored()['2:255']).toEqual({ value: 'something else entirely\nsecond line', timestamp: stamp(1), rich: '<p><b>something else</b> entirely</p><p>second line</p>' });
  });

  it('of the older kind still comes in as it did', async () => {
    const { importFromUserFile } = load({ '2:255': { value: 'old', timestamp: stamp(1) } });
    await expect(importFromUserFile(fileOf({ ...older, bookmarks: { '2:255': { value: 'newer', timestamp: stamp(3) }, '3:18': { value: null, timestamp: stamp(2) } } }))).resolves.toEqual({ ok: true, stats: { totalIncoming: 2, added: 1, updatedNewer: 1, skippedOlder: 0, unchanged: 0 } });
    expect(stored()).toEqual({ '2:255': { value: 'newer', timestamp: stamp(3) }, '3:18': { value: null, timestamp: stamp(2) } });
  });
});

describe('what was stored before', () => {
  it('is read as it is, and entries in the oldest form are brought to the present one', async () => {
    const { Bookmarks, init } = load({ '2:255': 'a bare note', '3:18': stamp(2), '4:1': { value: 'kept', timestamp: stamp(3) } });
    await init();
    expect(Bookmarks.get('4:1')).toBe('kept');
    expect(stored()['3:18']).toEqual({ value: null, timestamp: stamp(2) });
    expect(stored()['2:255']).toEqual({ value: 'a bare note', timestamp: stamp(29) });
  });

  it('is not taken for bookmarks when it is no set of them: a text, a list, something cut off', async () => {
    const complaints = jest.spyOn(console, 'error').mockImplementation(() => {});
    for (const value of ['"text"', '["a","b"]', '7', 'null', '{"2:255":{"value":"a no']) {
      jest.resetModules();
      localStorage.clear();
      localStorage.setItem('bookmarks', value);
      // eslint-disable-next-line global-require
      const module = require('../utils/Bookmarks');
      await module.init();
      expect(module.default.all()).toEqual({});
      expect(module.default.entries()).toEqual([]);
      // Nothing is written over it either, until the reader marks a verse.
      expect(localStorage.getItem('bookmarks')).toBe(value);
    }
    complaints.mockRestore();
  });

  it('is read and put in order though a time in it is a number, and such a time is written as the others are', async () => {
    const { Bookmarks, init } = load({
      '2:255': { value: 'a', timestamp: AT(5).getTime() },
      '3:18': { value: 'b', timestamp: -18489600000 },
      '4:1': { value: 'c', timestamp: stamp(9) },
    });
    await init();
    expect(stored()['2:255']).toEqual({ value: 'a', timestamp: stamp(5) });
    expect(Bookmarks.entries().map((entry) => entry.key)).toEqual(['4:1', '2:255', '3:18']);
    Bookmarks.write('6:1', { text: 'the store goes on working' });
    await settle();
    expect(Object.keys(stored())[0]).toBe('6:1');
  });

  it('keeps the newer fields only in the shape they are written in', async () => {
    const { init } = load({
      '2:255': { value: 'a', timestamp: stamp(1), rich: '<p><b>a</b></p>', updated: stamp(2) },
      '3:18': { value: 'b', timestamp: stamp(1), rich: 5, updated: 'soon' },
      '4:1': { value: null, timestamp: stamp(1), rich: '<p><b>a</b></p>' },
    });
    await init();
    expect(stored()).toEqual({
      '2:255': { value: 'a', timestamp: stamp(1), rich: '<p><b>a</b></p>', updated: stamp(2) },
      '3:18': { value: 'b', timestamp: stamp(1) },
      '4:1': { value: null, timestamp: stamp(1) },
    });
  });
});

describe('the app\'s own backup file on a phone', () => {
  const files = {};
  let failing = false;
  const native = (stored, fresh = true) => {
    jest.resetModules();
    jest.doMock('../utils/Device', () => ({ isNative: () => true, which: () => 'android' }));
    jest.doMock('@capacitor/share', () => ({ Share: { share: async () => ({}) } }));
    jest.doMock('@capacitor/filesystem', () => ({
      Directory: { Data: 'DATA', Cache: 'CACHE', LibraryNoCloud: 'LNC' },
      Filesystem: {
        readFile: async ({ path, directory }) => {
          if (files[`${directory}/${path}`] === undefined) throw new Error('missing');
          return { data: files[`${directory}/${path}`] };
        },
        writeFile: async ({ path, directory, data }) => {
          if (failing && directory === 'DATA') throw new Error('the app was closed before this was written');
          files[`${directory}/${path}`] = data;
          return {};
        },
        mkdir: async () => ({}),
        getUri: async ({ path, directory }) => ({ uri: `file://${directory}/${path}` }),
      },
    }));
    if (fresh) {
      localStorage.clear();
      if (stored) localStorage.setItem('bookmarks', JSON.stringify(stored));
    }
    // eslint-disable-next-line global-require
    const module = require('../utils/Bookmarks');
    return { Bookmarks: module.default, ...module };
  };
  // The app is started again on the same device: storage and files are as they were left.
  const restart = () => native(null, false);
  const wait = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };
  const backup = () => JSON.parse(files['DATA/backups/bookmarks.json']);

  beforeEach(() => {
    Object.keys(files).forEach((name) => delete files[name]);
    failing = false;
  });
  afterEach(() => {
    jest.dontMock('../utils/Device');
    jest.dontMock('@capacitor/share');
    jest.dontMock('@capacitor/filesystem');
  });

  it('holds every entry whole, the day a note changed too, while the file a reader exports does not', async () => {
    const { Bookmarks, init, exportToUserFile } = native();
    await init();
    jest.setSystemTime(AT(10)); Bookmarks.write('2:255', { text: 'first' }); await wait();
    jest.setSystemTime(AT(12)); Bookmarks.write('2:255', { text: 'changed' }); await wait();
    expect(backup().bookmarks['2:255']).toEqual({ value: 'changed', timestamp: stamp(10), updated: stamp(12), noted: AT(12).toISOString() });
    await exportToUserFile({ fileBaseName: 'out' });
    const exported = JSON.parse(files[Object.keys(files).find((name) => name.startsWith('CACHE/out-'))]);
    expect(exported.schema).toBe(2);
    // Neither the day it changed nor the instant it was written goes into the file.
    expect(exported.bookmarks['2:255']).toEqual({ value: 'changed', timestamp: stamp(10) });
  });

  it('gives the device back what it knew when it takes the place of storage at a start', async () => {
    const whole = { '2:255': { value: 'changed', timestamp: stamp(10), updated: stamp(12), rich: '<p><b>changed</b></p>' } };
    files['DATA/backups/bookmarks.json'] = JSON.stringify({ schema: 3, updatedAt: AT(13).toISOString(), bookmarks: whole });
    const { Bookmarks, init } = native();
    await init();
    await wait();
    expect(stored()).toEqual(whole);
    expect(Bookmarks.entry('2:255')).toMatchObject({ value: 'changed', rich: '<p><b>changed</b></p>' });
  });

  it('does not let an older backup undo what the device wrote last, when the backup could not be written', async () => {
    // A first note and a removed bookmark change no time inside the entries. If the app is
    // closed before the backup file is written, the file is older than storage and must not win.
    let { Bookmarks, init } = native();
    await init();
    jest.setSystemTime(AT(10));
    Bookmarks.set('2:255', '');
    Bookmarks.set('4:1', '');
    await wait();
    expect(Object.keys(backup().bookmarks).sort()).toEqual(['2:255', '4:1']);
    failing = true;
    jest.setSystemTime(AT(12));
    Bookmarks.write('2:255', { text: 'a first note' });
    await wait();
    await Bookmarks.remove('4:1');
    await wait();
    expect(backup().bookmarks['2:255'].value).toBeNull();
    failing = false;
    jest.setSystemTime(AT(13));
    ({ Bookmarks, init } = restart());
    await init();
    await wait();
    const kept = { '2:255': { value: 'a first note', timestamp: stamp(10), noted: AT(12).toISOString() } };
    expect(stored()).toEqual(kept);
    expect(Bookmarks.get('2:255')).toBe('a first note');
    // And the backup file is brought up to what the device holds.
    expect(backup().bookmarks).toEqual(kept);
  });

  it('still takes the backup where it is the newer one: a device set up again, or storage that fell behind', async () => {
    let { Bookmarks, init } = native();
    await init();
    jest.setSystemTime(AT(10));
    Bookmarks.write('2:255', { text: 'kept in the backup' });
    await wait();
    // Storage loses what it held; the file still has it.
    localStorage.removeItem('bookmarks');
    ({ Bookmarks, init } = restart());
    await init();
    await wait();
    expect(Bookmarks.get('2:255')).toBe('kept in the backup');
    // A device that never wrote anything takes the file as before.
    localStorage.clear();
    ({ Bookmarks, init } = restart());
    await init();
    await wait();
    expect(stored()).toEqual({ '2:255': { value: 'kept in the backup', timestamp: stamp(10) } });
  });

  it('takes the backup when what storage holds cannot be read, instead of writing an empty set over it', async () => {
    const good = { '2:255': { value: 'kept in the backup', timestamp: stamp(10) } };
    const complaints = jest.spyOn(console, 'error').mockImplementation(() => {});
    for (const broken of ['{"2:255":{"value":"a no', '[]', 'null', '"text"', '7']) {
      Object.keys(files).forEach((name) => delete files[name]);
      files['DATA/backups/bookmarks.json'] = JSON.stringify({ schema: 2, updatedAt: AT(11).toISOString(), bookmarks: good });
      jest.resetModules();
      localStorage.clear();
      localStorage.setItem('bookmarks', broken);
      // The device wrote later than the backup: only sound storage may make use of that.
      localStorage.setItem('qurantft-bmt', String(AT(20).getTime()));
      const { Bookmarks, init } = restart();
      await init();
      await wait();
      expect(Bookmarks.get('2:255')).toBe('kept in the backup');
      expect(backup().bookmarks).toEqual(good);
      expect(stored()).toEqual(good);
    }
    complaints.mockRestore();
  });

  it('does not let an older backup win because the clock was set back in between', async () => {
    let { Bookmarks, init } = native();
    await init();
    jest.setSystemTime(AT(10, 10, 0, 0));
    Bookmarks.set('2:255', '');
    await wait();
    // The clock goes back by an hour, and the next write does not reach the backup file.
    failing = true;
    jest.setSystemTime(AT(10, 9, 5, 0));
    Bookmarks.write('2:255', { text: 'a first note' });
    await wait();
    failing = false;
    ({ Bookmarks, init } = restart());
    await init();
    await wait();
    expect(Bookmarks.get('2:255')).toBe('a first note');
    expect(backup().bookmarks['2:255'].value).toBe('a first note');
  });

  it('does not let an older backup win after the clock was set back to before the last start', async () => {
    let { Bookmarks, init } = native();
    await init();
    jest.setSystemTime(AT(10, 10, 0, 0));
    Bookmarks.set('2:255', '');
    await wait();
    // Started again two days later: the backup is written again and the device records that.
    jest.setSystemTime(AT(12, 10, 0, 0));
    ({ Bookmarks, init } = restart());
    await init();
    await wait();
    expect(Date.parse(backup().updatedAt)).toBe(Number(localStorage.getItem('qurantft-bmt')));
    // The clock goes back a day, and the next write does not reach the backup file.
    failing = true;
    jest.setSystemTime(AT(11, 10, 0, 0));
    Bookmarks.write('2:255', { text: 'a first note' });
    await wait();
    failing = false;
    ({ Bookmarks, init } = restart());
    await init();
    await wait();
    expect(Bookmarks.get('2:255')).toBe('a first note');
  });
});
