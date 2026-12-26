// @vitest-environment jsdom
// Closing a cell with a worktree: the worktree of an open chat thread is not offered for removal, nor removed when the thread
// was opened while the user was asked.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { layoutForCount } from '../src/shared/layout';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));

const listeners: Record<string, Array<(...args: any[]) => void>> = {};
const list = vi.fn(async (): Promise<object[]> => []);
const saved = vi.fn(async (): Promise<object[]> => []); const features = vi.fn(async () => ({ agentMode: true }));
const inspectWorktree = vi.fn(); const removeWorktree = vi.fn();
const answers: Record<string, unknown> = {
  platform: 'win32', features, chat: { list, saved }, inspectWorktree, removeWorktree,
  on: (channel: string, cb: () => void) => { (listeners[channel] ??= []).push(cb); return () => undefined; },
  applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined),
};

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let store: any; let actions: any; let index: any; let toastRows: any; let clearToasts: any; let loadFeatures: any;
const worktree = { path: 'C:\\p-wt-grid-1', branch: 'mc/grid-1' };
const thread = (more: object) => ({ id: 't', projectId: 'p', cwd: 'C:\\p', updatedAt: 1, archived: false, ...more });
const upsert = (...upserts: object[]) => { for (const cb of listeners['chat:threads'] ?? []) cb({ upserts, removed: [] }); };
const cells = () => store.getS().projects[0].tabs[0].cells.map((c: { id: string }) => c.id);
const inspection = { exists: true, dirty: 0, unmerged: 0, detached: 0, base: 'main', head: 'a', tip: 'a', ignored: 0, ignoredNames: [], submoduleCommits: 0, worktrees: [] };
const lastToast = () => toastRows().at(-1).text;
const asked = () => vi.waitFor(() => { const { dialog } = store.getUi(); if (!dialog) throw new Error('no dialog'); return dialog; });

beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  [store, actions, index] = [await load('store'), await load('actions'), await load('agent/threadIndex')];
  ({ loadFeatures } = await load('features'));
  ({ toastRows, clearToasts } = await load('ui/Toast'));
}, 60000);

beforeEach(() => {
  inspectWorktree.mockResolvedValue({ ok: true, inspection });
  removeWorktree.mockResolvedValue({ ok: true });
  clearToasts();
  store.setUi({ dialog: null });
  store.update((s: any) => ({
    ...s, settings: { ...s.settings, language: 'pl' }, activeProjectId: 'p',
    projects: [{ id: 'p', name: 'P', path: 'C:\\p', color: '#3b82f6', archive: [], activeTabId: 'g', tabs: [{
      id: 'g', name: 'Grid', layout: layoutForCount(2), cells: [{ id: 'c1', profileId: 'shell', worktree }, { id: 'c2', profileId: 'shell' }],
    }] }],
  }));
});
afterEach(() => { inspectWorktree.mockReset(); removeWorktree.mockReset(); });

describe('closing a cell whose worktree a chat thread uses', () => {
  it('keeps the worktree without a question while the threads cannot be read', async () => {
    list.mockRejectedValueOnce(new Error('closing'));
    await actions.removeCell('c1');
    expect([cells(), inspectWorktree.mock.calls.length, removeWorktree.mock.calls.length]).toEqual([['c2'], 0, 0]);
    expect(lastToast()).toBe('Nie udało się sprawdzić kopii plików: closing');
  });

  it('keeps the worktree of an open thread without a question', async () => {
    // Not read before: the cell is closed before Agent mode was ever opened.
    list.mockResolvedValueOnce([thread({ worktree })]);
    await actions.removeCell('c1');
    expect([cells(), inspectWorktree.mock.calls.length, removeWorktree.mock.calls.length]).toEqual([['c2'], 0, 0]);
    expect(lastToast()).toBe('Kopia zostaje: pracuje w niej otwarty czat.');
  });

  it('counts the threads of the file while Agent mode is off, when the index lists none', async () => {
    features.mockResolvedValueOnce({ agentMode: false });
    await loadFeatures();
    try {
      saved.mockResolvedValueOnce([thread({ cwd: 'C:/p-wt-grid-1/src' })]);
      await actions.removeCell('c1');
      expect([cells(), inspectWorktree.mock.calls.length, removeWorktree.mock.calls.length]).toEqual([['c2'], 0, 0]);
      expect(lastToast()).toBe('Kopia zostaje: pracuje w niej otwarty czat.');
    } finally { await loadFeatures(); }
  });

  it('asks and removes it for an archived one, unless one was opened meanwhile', async () => {
    await index.initThreadIndex();
    upsert(thread({ worktree, archived: true }));
    let closed = actions.removeCell('c1');
    (await asked()).onChoose('remove');
    await closed;
    expect(removeWorktree.mock.calls).toHaveLength(1);

    store.update((s: any) => ({ ...s, projects: [{ ...s.projects[0], tabs: [{ ...s.projects[0].tabs[0], layout: layoutForCount(2), cells: [{ id: 'c1', profileId: 'shell', worktree }, { id: 'c2', profileId: 'shell' }] }] }] }));
    closed = actions.removeCell('c1');
    const dialog = await asked();
    upsert(thread({ cwd: 'C:/p-wt-grid-1/src' }));
    dialog.onChoose('remove');
    await closed;
    expect([cells(), removeWorktree.mock.calls.length]).toEqual([['c2'], 1]);
    expect(lastToast()).toBe('Kopia zostaje: pracuje w niej otwarty czat.');
  });
});

describe('what the question about the worktree of a cell says', () => {
  // Nobody else works in the worktree.
  beforeEach(() => upsert(thread({ archived: true })));

  it('names the ignored files and the commits of submodules, and asks twice before they go', async () => {
    const lost = { ...inspection, ignored: 6, ignoredNames: ['.env', 'out', 'a', 'b', 'c'], submoduleCommits: 2 };
    inspectWorktree.mockResolvedValue({ ok: true, inspection: lost });
    const closed = actions.removeCell('c1');
    const first = await asked();
    expect(first.body).toContain('Pliki i foldery pomijane przez gita: 6 (.env, out, a, b, c, ...)');
    expect(first.body).toContain('Commity w submodułach, których nie ma na żadnym serwerze: 2');
    expect(first.body).not.toContain('Brak niezatwierdzonych');
    first.onChoose('remove');
    const second = await vi.waitFor(async () => { const d = await asked(); if (d === first) throw new Error('the first one'); return d; });
    expect(JSON.stringify(second)).toContain('przepadną pliki (6) i commity (2)');
    second.onChoose('force');
    await closed;
    expect(removeWorktree.mock.calls).toEqual([['C:\\p', worktree, true, lost]]);
  });

  it('keeps one that holds others or cannot be checked, and only says so: there is nothing to choose', async () => {
    inspectWorktree.mockResolvedValue({ ok: true, inspection: { ...inspection, worktrees: ['C:/p-wt-grid-1/.claude/worktrees/x'] } });
    await actions.removeCell('c1');
    expect([cells(), removeWorktree.mock.calls.length, store.getUi().dialog]).toEqual([['c2'], 0, null]);
    expect(lastToast()).toBe('Kopia zostanie na dysku. W tej kopii są inne. Najpierw usuń: C:/p-wt-grid-1/.claude/worktrees/x');
    store.update((s: any) => ({ ...s, projects: [{ ...s.projects[0], tabs: [{ ...s.projects[0].tabs[0], layout: layoutForCount(2), cells: [{ id: 'c1', profileId: 'shell', worktree }, { id: 'c2', profileId: 'shell' }] }] }] }));
    inspectWorktree.mockResolvedValue({ ok: false, error: 'git is gone' });
    await actions.removeCell('c1');
    expect([cells(), removeWorktree.mock.calls.length, store.getUi().dialog]).toEqual([['c2'], 0, null]);
    expect(lastToast()).toBe('Kopia zostanie na dysku. Nie udało się sprawdzić kopii plików: git is gone');
  });

  it('says that only the folder stayed', async () => {
    removeWorktree.mockResolvedValue({ ok: false, code: 'folder', error: 'in use' });
    const closed = actions.removeCell('c1');
    (await asked()).onChoose('remove');
    await closed;
    expect(lastToast()).toBe('Usunięto kopię plików, ale jej folder został na dysku: p-wt-grid-1');
  });
});
