// @vitest-environment jsdom
// The right panel with no room beside the work lies over it (shell/rightPanelStore.ts `revealWork`): it goes when something is
// brought to the front of the work, stays beside it where there is room, and an agent never takes the field the user types in.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));

const load = (file: string) => import(/* @vite-ignore */ `../src/renderer/src/${file}`);
const NARROW = 768; const WIDE = 1400;
let store: any; let right: any; let files: any; let homes: any; let mcp: any;
let opens: Record<string, () => unknown>;

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const never = () => new Promise(() => undefined);
  const known: Record<string, unknown> = { platform: 'win32', on: () => () => undefined, pathKinds: async (paths: string[]) => paths.map(() => 'file') };
  const domain = new Proxy({}, { get: () => never });
  vi.stubGlobal('mc', new Proxy(known, { get: (all, key: string) => all[key] ?? new Proxy(never, { get: (_f, name) => Reflect.get(domain, name) }) }));
  store = await load('store');
  right = await load('shell/rightPanelStore');
  files = await load('files');
  homes = await load('shell/homes');
  mcp = await load('mcpApp');
  const actions = await load('actions');
  const db = await load('db/tabs');
  const redis = await load('redis/redisClient');
  const sftp = await load('sftp');
  const forms = await load('shell/formStore');
  const ssh = await load('ssh');
  opens = {
    'a file': () => { void files.openFile('p', 'README.md', 'preview'); },
    'a file that is open and in front already': () => { void files.openFile('p', 'open.md', 'preview'); },
    'a file outside the projects': () => { void files.openLocalFile('D:/other/a.txt'); },
    'a new text file': () => { files.newUntitledFile(); },
    'a change of Git': () => files.openDiffTab('p', { source: 'working', path: 'a.ts' }),
    'a table': () => { db.openTableTab('pg', 'app', 'public', 'users', 'table', 'preview'); },
    'the keys of Redis': () => { redis.openRedisTab('redis', 'keys'); },
    'a cell of the grid in front': () => actions.focusCell('c'),
    'a server in a new cell': () => ssh.openHostInCell('w1', 'cell'),
    'the files of a server': () => sftp.openSftp({ hostId: 'w1' }),
    'the form of a new host': () => forms.openNewForm('sshHost'),
  };
}, 120_000);

const run = (f: () => unknown) => act(async () => { await f(); });
const cell = { id: 'c', profileId: 'shell', number: 1 };
const start = (available: number) => run(async () => {
  store.useStore.setState((st: any) => ({ ready: true, s: {
    ...st.s, activeProjectId: 'p', sidebarCollapsed: false, libraryOpen: false,
    projects: [{ id: 'p', name: 'P', path: 'C:/p', color: '#888', activeTabId: 't', archive: [], tabs: [{ id: 't', name: 'T', layout: { cols: 1, rows: 1, areas: [{ x: 0, y: 0, w: 1, h: 1 }] }, cells: [cell] }] }],
    sshHosts: [{ id: 'w1', label: 'web-1', address: '10.0.0.4', port: 22, username: 'deploy', createdAt: 1, updatedAt: 1 }],
    dbConnections: [{ id: 'pg', kind: 'postgres', name: 'pg', database: 'app' }, { id: 'redis', kind: 'redis', name: 'redis' }],
    settings: { ...st.s.settings, language: 'pl', appMode: 'cli' },
  } }));
  store.setUi({ settingsActive: false, railView: null, pageRight: null, modal: null });
  (await load('sftpStore')).useSftpStore.setState({ isOpen: false, isFront: false });
  (await load('shell/formStore')).useForms.setState({ open: [], front: null });
  files.useFileStore.setState({ documents: [{ id: JSON.stringify(['p', 'open.md']), projectId: 'p', relativePath: 'open.md', name: 'open.md', text: '', savedText: '', diskText: '', status: 'ready' }], activeFileId: JSON.stringify(['p', 'open.md']) });
  right.useRightPanel.setState({ available, tab: null, lastTab: null, hidden: null, details: {}, isChatOpen: false, last: 'left' });
  homes.showTool('files');
});
beforeEach(() => { localStorage.clear(); });
afterEach(() => { document.body.replaceChildren(); });

const NAMES = ['a file', 'a file that is open and in front already', 'a file outside the projects', 'a new text file', 'a change of Git', 'a table', 'the keys of Redis', 'a cell of the grid in front', 'a server in a new cell', 'the files of a server', 'the form of a new host'];

describe('something opened from the panel', () => {
  it.each(NAMES)('%s: is seen where the panel covers the work, and the panel is back at one click', async (name) => {
    await start(NARROW);
    expect(right.frameNow()).toMatchObject({ over: true });
    await run(opens[name]);
    expect(right.frameNow()).toMatchObject({ over: false, right: 0 });
    await run(() => homes.toggleStripTab('files'));
    expect(right.isTabShown(right.frameNow(), 'files')).toBe(true);
  });
  it.each(NAMES)('%s: leaves the panel where it stands beside the work', async (name) => {
    await start(WIDE);
    await run(opens[name]);
    expect([right.isTabShown(right.frameNow(), 'files'), right.frameNow().over]).toEqual([true, false]);
  });
});

it.each([
  ['files', 'open', { path: 'README.md' }], ['databases', 'open', { connectionId: 'pg' }], ['grids', 'open', { gridId: 't' }], ['ssh', 'open', { hostId: 'w1', gridId: 't' }],
])('what an agent opens (%s %s) waits under a panel the user is typing in, and is seen when nothing is typed', async (group, action, args) => {
  const ask = () => mcp.answerOf({ id: 'r', group, action, args, cell: 'c', projectId: 'p' }, mcp.WINDOW_ACTIONS);
  await start(NARROW);
  const panel = document.createElement('div');
  panel.className = 'right-panel';
  const field = document.createElement('textarea');
  panel.append(field);
  document.body.append(panel);
  field.focus();
  await run(() => { void ask(); return new Promise((done) => setTimeout(done)); });
  expect([right.frameNow().over, document.activeElement === field]).toEqual([true, true]);
  field.blur();
  await run(() => { void ask(); return new Promise((done) => setTimeout(done)); });
  expect(right.frameNow().over).toBe(false);
});

it('Enter on an open file moves the keyboard into its editor, which the panel covered a moment ago', async () => {
  await start(NARROW);
  const panel = document.createElement('div');
  panel.className = 'right-panel';
  const row = document.createElement('button');
  panel.append(row);
  const editor = document.createElement('textarea');
  document.body.append(panel, editor);
  row.focus();
  // Covered, the editor is inert: it takes the focus from the next frame on.
  let isCovered = true;
  const id = JSON.stringify(['p', 'open.md']);
  const off = files.registerEditorFocus(id, () => { if (!isCovered) editor.focus(); });
  await run(async () => {
    void files.openFile('p', 'open.md');
    files.focusFileEditor(id);
    isCovered = false;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  off();
  expect(document.activeElement).toBe(editor);
});
