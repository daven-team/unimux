import { describe, expect, it } from 'vitest';
import { EMPTY_CWD, parseOsc7, parseOsc99, trackOsc7, trackOsc99 } from '../src/shared/remoteCwd';
import type { TransferItem } from '../src/shared/sftp';
import {
  canRetry, clickSelect, deleteNames, DRIVES, dropRequest, EMPTY_HISTORY, EMPTY_SELECTION, filterEntries, fitColumns, forgetRemotePlace, formatBytes, goBack, goForward,
  itemsText, kindLabel, liveSelection, localBasename, localCrumbs, localJoin, localParent, MAX_REMOTE_PLACES, mergeSnapshot, moveSelect, normalizeSftpPlaces,
  outsideFolder, parseColumns, percentOf, resolveDrop, pushHistory, reenqueueRequest, rememberLocalPath, rememberRemotePath, remoteCrumbs, selectAll, selectedText, sortEntries, toggleColumn, toggleSort, transferRun, transfersText,
  validLocalPath, type PaneEntry,
} from '../src/shared/sftpView';
import { addSshHost, defaultState, normalizeState, removeSshHost } from '../src/shared/state';

const E = (name: string, kind: PaneEntry['kind'] = 'file', patch: Partial<PaneEntry> = {}): PaneEntry => ({ name, path: `/d/${name}`, kind, size: 0, mtime: 0, permissions: '', ...patch });

describe('OSC 7 and OSC 9;9 remote folders', () => {
  it('reads file://host/path with percent escapes and a lowercased host', () => {
    expect(parseOsc7('file://vps/home/alice/site')).toEqual({ host: 'vps', path: '/home/alice/site' });
    expect(parseOsc7('file:///var/www')).toEqual({ host: '', path: '/var/www' });
    expect(parseOsc7('file://vps/home/alice/My%20Files/%C5%BC%C3%B3%C5%82w')?.path).toBe('/home/alice/My Files/żółw');
    expect(parseOsc7('FILE://VPS/tmp/')).toEqual({ host: 'vps', path: '/tmp' });
    expect(parseOsc7('file://vps/a/./b/../c')?.path).toBe('/a/c');
    expect(parseOsc7('file://vps/a?x=1#f')?.path).toBe('/a');
  });

  it('keeps the folder of the cell machine only: another host clears it until the first host reports again', () => {
    let t = trackOsc7(EMPTY_CWD, parseOsc7('file://vps/srv'));
    expect(t).toEqual({ host: 'vps', path: '/srv', foreign: false });
    t = trackOsc7(t, parseOsc7('file://localhost/srv/a'));
    expect(t.path).toBe('/srv/a');
    t = trackOsc7(t, parseOsc7('file://container/app'));
    expect(t).toEqual({ host: 'vps', path: null, foreign: true });
    expect(trackOsc99(t, '/app/x')).toBe(t);
    t = trackOsc7(t, parseOsc7('file://vps/home'));
    expect(t).toEqual({ host: 'vps', path: '/home', foreign: false });
    expect(trackOsc99(t, '/tmp').path).toBe('/tmp');
    expect(trackOsc7(t, null)).toBe(t);
  });

  it('refuses anything that is not an absolute POSIX folder', () => {
    for (const bad of ['', 'file://vps', 'http://vps/a', '/home/alice', 'file://vps/a%ZZ', 'file://vps/a%0Ab', 'file://vps/a%00', 'file://vps/a\\b', 'file://h/' + 'x'.repeat(9000)]) {
      expect(parseOsc7(bad), bad).toBeNull();
    }
  });

  it('takes POSIX paths from OSC 9;9 (quoted or not) and refuses Windows ones', () => {
    expect(parseOsc99('/home/alice')).toBe('/home/alice');
    expect(parseOsc99('"/srv/my app"')).toBe('/srv/my app');
    expect(parseOsc99('C:\\Users\\alice')).toBeNull();
    expect(parseOsc99('relative/dir')).toBeNull();
    expect(parseOsc99('/a\u0007b')).toBeNull();
  });
});

describe('sorting, filtering and kinds', () => {
  const list = [E('b.txt', 'file', { size: 30, mtime: 3 }), E('A', 'dir', { mtime: 9 }), E('a10.txt', 'file', { size: 10, mtime: 1 }), E('a2.txt', 'file', { size: 20, mtime: 2 }), E('link', 'symlink', { target: 'dir' })];
  it('lists folders (and links to folders) first in every order, names in natural order', () => {
    expect(sortEntries(list, { key: 'name', desc: false }).map((e) => e.name)).toEqual(['A', 'link', 'a2.txt', 'a10.txt', 'b.txt']);
    expect(sortEntries(list, { key: 'name', desc: true }).map((e) => e.name)).toEqual(['link', 'A', 'b.txt', 'a10.txt', 'a2.txt']);
    expect(sortEntries(list, { key: 'size', desc: true }).map((e) => e.name).slice(2)).toEqual(['b.txt', 'a2.txt', 'a10.txt']);
    expect(sortEntries(list, { key: 'mtime', desc: false }).map((e) => e.name).slice(2)).toEqual(['a10.txt', 'a2.txt', 'b.txt']);
  });
  it('toggles the direction on the same column and starts ascending on another', () => {
    expect(toggleSort({ key: 'name', desc: false }, 'name')).toEqual({ key: 'name', desc: true });
    expect(toggleSort({ key: 'name', desc: true }, 'size')).toEqual({ key: 'size', desc: false });
  });
  it('filters by a case-insensitive part of the name', () => {
    expect(filterEntries(list, ' A1 ').map((e) => e.name)).toEqual(['a10.txt']);
    expect(filterEntries(list, '')).toHaveLength(5);
  });
  it('names the kind', () => {
    expect(kindLabel(E('x', 'dir'))).toEqual({ key: 'Folder' });
    expect(kindLabel(E('x', 'symlink', { target: 'dir' }))).toEqual({ key: 'Dowiązanie do folderu' });
    expect(kindLabel(E('photo.JPG'))).toEqual({ key: 'Plik {ext}', params: { ext: 'JPG' } });
    expect(kindLabel(E('Makefile'))).toEqual({ key: 'Plik' });
    expect(kindLabel(E('.bashrc'))).toEqual({ key: 'Plik' });
  });
  it('formats sizes', () => {
    expect(formatBytes(12, 'en')).toBe('12 B');
    expect(formatBytes(1536, 'en')).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024 * 1024, 'en')).toBe('5 GB');
    expect(formatBytes(-1, 'en')).toBe('0 B');
  });
});

describe('selection', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  it('selects one row, toggles with Ctrl and spans with Shift from the anchor', () => {
    let s = clickSelect(EMPTY_SELECTION, order, 'b');
    expect(s.paths).toEqual(['b']);
    s = clickSelect(s, order, 'd', { shift: true });
    expect(s.paths).toEqual(['b', 'c', 'd']);
    s = clickSelect(s, order, 'c', { toggle: true });
    expect(s.paths).toEqual(['b', 'd']);
    s = clickSelect(s, order, 'e', { shift: true, toggle: true });
    expect(s.paths).toEqual(['b', 'd', 'c', 'e']);
  });
  it('moves the focus with the keyboard, extending with Shift', () => {
    let s = moveSelect(EMPTY_SELECTION, order, 1);
    expect(s).toEqual({ paths: ['a'], anchor: 'a', focus: 'a' });
    s = moveSelect(s, order, 2, true);
    expect(s.paths).toEqual(['a', 'b', 'c']);
    s = moveSelect(s, order, 'end');
    expect(s.paths).toEqual(['e']);
    expect(moveSelect(s, order, 10).focus).toBe('e');
    expect(moveSelect(EMPTY_SELECTION, [], 1)).toEqual(EMPTY_SELECTION);
    expect(selectAll(order).paths).toEqual(order);
  });
  it('keeps only rows still shown', () => {
    const s = liveSelection({ paths: ['a', 'x'], anchor: 'x', focus: 'a' }, order);
    expect(s).toEqual({ paths: ['a'], anchor: null, focus: 'a' });
    const same = { paths: ['a'], anchor: 'a', focus: 'a' };
    expect(liveSelection(same, order)).toBe(same);
  });
});

describe('columns', () => {
  const names = (extra: Parameters<typeof fitColumns>[0], width: number) => fitColumns(extra, width).columns;
  it('shows name, date and size, and the others only when chosen', () => {
    expect(names([], 600)).toEqual(['name', 'mtime', 'size']);
    expect(names(['owner', 'kind'], 600)).toEqual(['name', 'mtime', 'size', 'kind', 'owner']);
    expect(fitColumns([], 600).tracks).toBe('minmax(0, 1fr) 112px 68px');
  });
  it('gives up the least important ones first where the names have no room, never the name', () => {
    expect(names(['kind', 'permissions', 'owner'], 500)).toEqual(['name', 'mtime', 'size', 'permissions']);
    expect(names(['kind', 'permissions', 'owner'], 330)).toEqual(['name', 'mtime', 'size']);
    expect(names([], 250)).toEqual(['name', 'size']);
    expect(names([], 100)).toEqual(['name']);
    // Not measured yet: nothing is dropped.
    expect(names(['owner'], 0)).toEqual(['name', 'mtime', 'size', 'owner']);
  });
  it('reads the stored choice of a side, and nothing it does not have', () => {
    expect(parseColumns('["owner","kind","junk"]', 'remote')).toEqual(['kind', 'owner']);
    expect(parseColumns('["owner","kind"]', 'local')).toEqual(['kind']);
    for (const raw of [null, '', '{', '7', '{"kind":true}']) expect(parseColumns(raw, 'remote')).toEqual([]);
    expect(toggleColumn(['kind'], 'owner')).toEqual(['kind', 'owner']);
    expect(toggleColumn(['kind', 'owner'], 'kind')).toEqual(['owner']);
  });
});

describe('the foot', () => {
  let count = 0;
  const T = (state: TransferItem['state'], direction: TransferItem['direction'] = 'upload', patch: Partial<TransferItem> = {}) => {
    const id = `t${++count}`;
    return { id, batchId: id, state, direction, name: 'a.txt', target: direction === 'upload' ? '/var/www/a.txt' : 'C:\\dl\\a.txt', ...patch };
  };
  const text = (items: ReturnType<typeof T>[], preparing = 0) => transfersText(items, new Set(items.map((i) => i.id)), preparing, 'win32');
  it('counts in words that fit the number', () => {
    expect([1, 3, 7].map((n) => itemsText(n).key)).toEqual(['{count} element', '{count} elementy', '{count} elementów']);
    expect([1, 2, 5].map((n) => selectedText(n).key)).toEqual(['{count} zaznaczony', '{count} zaznaczone', '{count} zaznaczonych']);
  });
  it('says how far the transfers are, which way they go, and what failed', () => {
    expect(text([])).toBeNull();
    expect(text([T('done'), T('done'), T('running'), T('queued'), T('conflict')])).toEqual({ key: 'Wysyłam {done} z {files}', params: { done: 2, files: 5 }, state: 'active' });
    expect(text([T('done'), T('running', 'download')])?.key).toBe('Pobieram {done} z {files}');
    expect(text([T('running'), T('queued', 'download')])?.key).toBe('Transfery: {done} z {files}');
    expect(text([], 4)).toMatchObject({ params: { count: 4 }, state: 'active' });
    expect(text([T('done'), T('failed')])).toEqual({ key: 'Nieudane: {count}', params: { count: 1 }, state: 'failed' });
    expect(text([T('cancelled')])).toMatchObject({ key: 'Transfery', state: 'done' });
  });
  it('says at the end how much arrived, and in which folder', () => {
    const inFolder = { name: 'site/css/a.css', target: '/var/www/site/css/a.css' };
    expect(text([T('done'), T('done', 'upload', inFolder), T('cancelled')])).toEqual({ key: 'Wysłano {count} do {folder}', params: { count: 2, folder: 'www' }, state: 'done' });
    expect(text([T('done', 'download')])).toMatchObject({ key: 'Pobrano {count} do {folder}', params: { count: 1, folder: 'dl' } });
    expect(text([T('done', 'download', { name: 'x/a.txt', target: 'D:\\x\\a.txt' })])?.params.folder).toBe('D:');
    expect(text([T('done'), T('done', 'upload', { target: '/srv/a.txt' })])?.key).toBe('Wysłano {count}');
    expect(text([T('done'), T('done', 'download')])?.key).toBe('Transfery');
  });
  it('counts only what was queued since nothing was under way', () => {
    const old = [...Array.from({ length: 5 }, () => T('done')), T('failed')];
    const down = T('running', 'download');
    const now = [...old, down];
    const first = transferRun(new Set(old.map((i) => i.id)), old, now);
    expect(transfersText(now, first, 0, 'win32')).toMatchObject({ key: 'Pobieram {done} z {files}', params: { done: 0, files: 1 } });
    // More while it runs joins the run; its end leaves it.
    const both = [...now, T('queued', 'download')];
    const second = transferRun(first, now, both);
    expect(second.size).toBe(2);
    const ended = both.map((i) => (second.has(i.id) ? { ...i, state: 'done' as const } : i));
    expect(transferRun(second, both, ended)).toBe(second);
    expect(transfersText(ended, second, 0, 'win32')).toMatchObject({ key: 'Pobrano {count} do {folder}', params: { count: 2 } });
    // While folders are walked the run goes on, and a failed item that is tried again starts one of its own.
    const late = [...ended, T('queued')];
    expect(transferRun(second, ended, late, { isPreparing: true }).size).toBe(3);
    const retried = ended.map((i) => (i.state === 'failed' ? { ...i, state: 'queued' as const } : i));
    expect([...transferRun(second, ended, retried)]).toEqual([old[5].id]);
  });
  it('after a reload takes the batches under way for the run', () => {
    const list = [T('failed'), T('done', 'upload', { batchId: 'b' }), T('running', 'upload', { batchId: 'b' })];
    expect([...transferRun(new Set(), [], list, { isSnapshot: true })]).toEqual([list[1].id, list[2].id]);
  });
});

describe('history', () => {
  it('goes back and forward, a new folder drops the forward list', () => {
    let h = pushHistory(EMPTY_HISTORY, '/a', '/b');
    h = pushHistory(h, '/b', '/c');
    const back = goBack(h, '/c')!;
    expect(back.path).toBe('/b');
    const fwd = goForward(back.history, '/b')!;
    expect(fwd.path).toBe('/c');
    expect(pushHistory(back.history, '/b', '/x').forward).toEqual([]);
    expect(goBack(EMPTY_HISTORY, '/a')).toBeNull();
    expect(pushHistory(EMPTY_HISTORY, null, '/a')).toBe(EMPTY_HISTORY);
  });
});

describe('local paths', () => {
  it('goes up on Windows to the drive root, then to the drive list', () => {
    expect(localParent('C:\\Users\\alice', 'win32')).toBe('C:\\Users');
    expect(localParent('C:\\Users', 'win32')).toBe('C:\\');
    expect(localParent('C:\\', 'win32')).toBe(DRIVES);
    expect(localParent(DRIVES, 'win32')).toBeNull();
    expect(localParent('\\\\nas\\share\\x', 'win32')).toBe('\\\\nas\\share');
    expect(localParent('\\\\nas\\share', 'win32')).toBe(DRIVES);
  });
  it('goes up on macOS to "/" and no further', () => {
    expect(localParent('/Users/alice', 'posix')).toBe('/Users');
    expect(localParent('/', 'posix')).toBeNull();
  });
  it('joins names and builds the crumbs', () => {
    expect(localJoin('C:\\', 'a', 'win32')).toBe('C:\\a');
    expect(localJoin('C:\\a', 'b', 'win32')).toBe('C:\\a\\b');
    expect(localJoin('/Users', 'b', 'posix')).toBe('/Users/b');
    expect(localBasename('C:\\a\\b\\', 'win32')).toBe('b');
    expect(localCrumbs('C:\\Users\\alice', 'win32')).toEqual([{ label: 'C:', path: 'C:\\' }, { label: 'Users', path: 'C:\\Users' }, { label: 'alice', path: 'C:\\Users\\alice' }]);
    expect(localCrumbs(DRIVES, 'win32')).toEqual([]);
    expect(remoteCrumbs('/var/www')).toEqual([{ label: '/', path: '/' }, { label: 'var', path: '/var' }, { label: 'www', path: '/var/www' }]);
  });
  it('accepts only absolute local paths without control characters', () => {
    for (const ok of ['C:\\x', '/Users/a', '\\\\nas\\share']) expect(validLocalPath(ok), ok).toBe(true);
    for (const bad of ['', 'x', 'C:', 'C:\\a\nb', 42, null]) expect(validLocalPath(bad), String(bad)).toBe(false);
  });
});

describe('drag between the panes', () => {
  it('takes the entries only from the drag that started in this window (the drag data is never trusted)', () => {
    const active = { side: 'local' as const, paths: ['C:\\a.txt'], nonce: 'n-1' };
    expect(resolveDrop(active, 'n-1', 'remote')).toEqual({ side: 'local', paths: ['C:\\a.txt'] });
    // A payload from another app (a web page) without an in-app drag behind it, or with a wrong nonce, carries nothing.
    expect(resolveDrop(null, JSON.stringify({ side: 'local', paths: ['C:\\Users\\me\\.ssh\\id_ed25519'] }), 'remote')).toBeNull();
    expect(resolveDrop(null, 'n-1', 'remote')).toBeNull();
    expect(resolveDrop(active, JSON.stringify({ side: 'local', paths: ['\\\\attacker\\share\\x'] }), 'remote')).toBeNull();
    expect(resolveDrop(active, 'n-2', 'remote')).toBeNull();
    expect(resolveDrop(active, '', 'remote')).toBeNull();
    // Onto the pane it came from: nothing.
    expect(resolveDrop(active, 'n-1', 'local')).toBeNull();
  });
  it('leaves out OS files dropped onto the folder they already live in', () => {
    expect(outsideFolder(['C:\\Work\\a.txt', 'D:\\b.txt'], 'c:\\work\\', 'win32')).toEqual(['D:\\b.txt']);
    expect(outsideFolder(['C:\\a.txt'], 'C:\\', 'win32')).toEqual([]);
    expect(outsideFolder(['/Users/a/x', '/tmp/y'], '/Users/a', 'posix')).toEqual(['/tmp/y']);
    expect(outsideFolder(['/x'], '/', 'posix')).toEqual([]);
  });
  it('uploads onto the remote pane, downloads onto the local one, nothing onto its own pane', () => {
    expect(dropRequest({ side: 'local', paths: ['C:\\a'] }, 'remote', '/srv')).toEqual({ direction: 'upload', sources: ['C:\\a'], targetDir: '/srv' });
    expect(dropRequest({ side: 'remote', paths: ['/a'] }, 'local', 'C:\\x')).toEqual({ direction: 'download', sources: ['/a'], targetDir: 'C:\\x' });
    expect(dropRequest({ side: 'remote', paths: ['/a'] }, 'remote', '/b')).toBeNull();
  });
});

describe('transfers', () => {
  const item = (id: string, patch: Partial<TransferItem> = {}): TransferItem => ({ id, batchId: 'b', sessionId: 'local', direction: 'upload', source: 'C:\\a.txt', target: '/srv/a.txt', name: 'a.txt', bytesDone: 0, bytesTotal: 100, speed: 0, state: 'queued', ...patch });
  it('computes the percent', () => {
    expect(percentOf(item('1', { bytesDone: 50 }))).toBe(50);
    expect(percentOf(item('1', { bytesTotal: 0, state: 'done' }))).toBe(100);
    expect(percentOf(item('1', { bytesTotal: 0 }))).toBe(0);
  });
  it('keeps items failed by an SFTP Host crash when the new host sends an empty snapshot', () => {
    const crashed = item('1', { state: 'failed', error: 'sftpHostCrashed' });
    const merged = mergeSnapshot([crashed, item('2', { state: 'running' })], [item('3')]);
    expect(merged.map((i) => i.id)).toEqual(['1', '3']);
  });
  it('re-enqueues a crashed item into the folder of its target', () => {
    expect(reenqueueRequest(item('1'), 'win32')).toEqual({ direction: 'upload', sources: ['C:\\a.txt'], targetDir: '/srv' });
    expect(reenqueueRequest(item('1', { direction: 'download', source: '/srv/a.txt', target: 'C:\\x\\a.txt' }), 'win32')).toEqual({ direction: 'download', sources: ['/srv/a.txt'], targetDir: 'C:\\x' });
  });
  it('offers Retry for failed and cancelled items, never for unsafe names', () => {
    expect(canRetry(item('1', { state: 'failed', error: 'permission' }))).toBe(true);
    expect(canRetry(item('1', { state: 'cancelled' }))).toBe(true);
    expect(canRetry(item('1', { state: 'failed', error: 'invalidName' }))).toBe(false);
    expect(canRetry(item('1', { state: 'failed', error: 'linkFolder' }))).toBe(false);
    expect(canRetry(item('1', { state: 'failed', error: 'linkOutside' }))).toBe(false);
    expect(canRetry(item('1', { state: 'done' }))).toBe(false);
  });
  it('lists at most five names in the delete question', () => {
    expect(deleteNames(['a', 'b'])).toEqual({ shown: ['a', 'b'], more: 0 });
    expect(deleteNames(['1', '2', '3', '4', '5', '6', '7'])).toEqual({ shown: ['1', '2', '3', '4', '5'], more: 2 });
  });
});

describe('remembered SFTP folders in the app state', () => {
  const HOST = '11111111-2222-4333-8444-555555555555';
  it('defaults to no folders and normalizes junk away', () => {
    expect(defaultState().sftp).toEqual({ remotePaths: {} });
    expect(normalizeSftpPlaces(null)).toEqual({ remotePaths: {} });
    const raw = JSON.parse(`{"localPath":"relative","remotePaths":{"${HOST}":"/srv//www/","bad":"relative","x y":"/a","__proto__":"/p"}}`);
    expect(normalizeSftpPlaces(raw)).toEqual({ remotePaths: { [HOST]: '/srv/www' } });
    expect(normalizeSftpPlaces({ localPath: 'C:\\Users\\a', remotePaths: [] })).toEqual({ localPath: 'C:\\Users\\a', remotePaths: {} });
  });
  it('survives a state round trip and an old state without it', () => {
    let s = defaultState();
    s = { ...s, sftp: rememberRemotePath(rememberLocalPath(s.sftp, 'C:\\work'), HOST, '/var/www') };
    const back = normalizeState(JSON.parse(JSON.stringify(s)))!;
    expect(back.sftp).toEqual({ localPath: 'C:\\work', remotePaths: { [HOST]: '/var/www' } });
    const { sftp: _gone, ...old } = defaultState();
    expect(normalizeState(old)!.sftp).toEqual({ remotePaths: {} });
  });
  it('keeps the newest hosts up to the cap and forgets a removed host', () => {
    let places = normalizeSftpPlaces({});
    for (let i = 0; i < MAX_REMOTE_PLACES + 5; i++) places = rememberRemotePath(places, `h${i}`, `/p${i}`);
    expect(Object.keys(places.remotePaths)).toHaveLength(MAX_REMOTE_PLACES);
    expect(places.remotePaths.h0).toBeUndefined();
    expect(rememberRemotePath(places, 'h1', 'relative')).toBe(places);
    expect(forgetRemotePlace(places, `h${MAX_REMOTE_PLACES + 4}`).remotePaths[`h${MAX_REMOTE_PLACES + 4}`]).toBeUndefined();
    let s = addSshHost(defaultState(), { id: HOST, label: 'vps', address: 'vps', port: 22, username: 'a', createdAt: 0, updatedAt: 0 });
    s = { ...s, sftp: rememberRemotePath(s.sftp, HOST, '/srv') };
    expect(removeSshHost(s, HOST).sftp.remotePaths).toEqual({});
  });
});
