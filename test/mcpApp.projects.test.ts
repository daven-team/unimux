// 1.2.8 MCP app tools, groups `projects` and `grids` (src/renderer/src/mcpApp/projects.ts, grids.ts): each action gives the
// state the same UI action gives (src/shared/state.ts, projectFolders.ts, actions.ts), with a stubbed window (no DOM).
import { existsSync, mkdtempSync, rmSync, statSync } from 'fs';
import { mkdir } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addFolder, moveTreeItem, projectTree, removeFolder, updateFolder } from '../src/shared/projectFolders';
import { addProject, removeProject } from '../src/shared/state';
import type { AppState, Project } from '../src/shared/types';

vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn() }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: { dispose: vi.fn(), focus: vi.fn(), has: () => false },
}));

type Handler = (args: Record<string, unknown>, ctx: { cellId: string; projectId: string | null }) => Promise<any>;
let store: any;
let projects: Record<string, Handler>;
let grids: Record<string, Handler>;
let removeFromPanel: (projectId: string) => Promise<void>;
const killed: string[] = [];
const temp = mkdtempSync(join(tmpdir(), 'unimux-mcp-projects-'));

beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0));
  const kind = (path: string) => { try { return statSync(path).isDirectory() ? 'dir' : 'file'; } catch { return null; } };
  vi.stubGlobal('window', {
    addEventListener: () => undefined,
    mc: {
      platform: process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux',
      applyStateEdit: (edit: { id: string }) => Promise.resolve({ revision: 0, editId: edit.id }),
      loadSnapshot: () => new Promise(() => undefined),
      on: () => () => undefined,
      send: () => undefined,
      killCell: (id: string) => { killed.push(id); },
      pathKinds: async (paths: string[]) => paths.map(kind),
      localFs: { mkdir: async (path: string) => { try { await mkdir(path); return { ok: true, value: null }; } catch { return { ok: false, error: 'failed' }; } } },
      detach: { focus: vi.fn() },
    },
    setTimeout, clearTimeout,
  });
  // The renderer is not part of the node tsconfig: loaded through variables, so tsc does not follow the imports.
  const storePath = '../src/renderer/src/store';
  const projectsPath = '../src/renderer/src/mcpApp/projects';
  const gridsPath = '../src/renderer/src/mcpApp/grids';
  const actionsPath = '../src/renderer/src/actions';
  store = await import(/* @vite-ignore */ storePath);
  projects = (await import(/* @vite-ignore */ projectsPath)).projectsActions;
  grids = (await import(/* @vite-ignore */ gridsPath)).gridsActions;
  removeFromPanel = (await import(/* @vite-ignore */ actionsPath)).removeProject;
});

afterAll(() => rmSync(temp, { recursive: true, force: true }));

const cell = (id: string, extra: Record<string, unknown> = {}) => ({ id, profileId: 'claude', ...extra });
const layout = { cols: 2, rows: 1, areas: [{ col: 0, row: 0 }, { col: 1, row: 0 }] };

function project(id: string, name: string, tabs: Project['tabs'] = [], archive: Project['archive'] = []): Project {
  return { id, name, path: join(temp, name), color: '#3b82f6', tabs, archive, activeTabId: tabs[0]?.id ?? null };
}

/** p1 (the caller's, cell c1), p2 with grid g2 (an agent and an SSH cell) and a grid in History, p3 empty. */
function seed(): AppState {
  const s = store.getS() as AppState;
  const state: AppState = {
    ...s,
    projects: [
      project('p1', 'One', [{ id: 'g1', name: 'Main', layout: layout as any, cells: [cell('c1')] as any }]),
      project('p2', 'Two',
        [{ id: 'g2', name: 'Work', layout: layout as any, cells: [cell('c2', { role: 'worker', name: 'Builder' }), cell('c3', { profileId: 'shell', ssh: { hostId: 'h1' } })] as any }],
        [{ id: 'a1', name: 'Old', layout: layout as any, cells: [cell('c9')] as any, closedAt: 1_700_000_000_000 }]),
      project('p3', 'Three'),
    ],
    activeProjectId: 'p1',
    projectFolders: [],
    sidebarOrder: [],
    sshHosts: [{ id: 'h1', label: 'web', address: '10.0.0.5', port: 22, username: 'root', keyId: 'k1' }] as any,
    automation: {
      ...s.automation,
      tasks: [{ id: 't1', projectId: 'p2', title: 'x', status: 'pending', createdAt: Date.now(), updatedAt: Date.now() }] as any,
      messages: [{ id: 'm1', projectId: 'p2', from: 'c2', to: 'c1', text: 'hi', createdAt: Date.now() }] as any,
    },
  };
  store.useStore.setState({ s: state });
  return state;
}

const ctx = { cellId: 'c1', projectId: 'p1' };
const run = (h: Handler, args: Record<string, unknown>) => h(args, ctx);

beforeEach(() => { killed.length = 0; seed(); });

describe('projects', () => {
  it('create_adds_project_like_the_ui', async () => {
    const before = store.getS() as AppState;
    const path = join(temp, 'shop');
    await mkdir(path, { recursive: true });
    const result = await run(projects.create, { action: 'create', name: 'Shop', path });
    expect(result.projectId).toBeTruthy();
    const after = store.getS() as AppState;
    // The same project addProject makes (with its id), the user's active project kept.
    const expected = addProject(before, { name: 'Shop', path });
    const made = expected.projects.at(-1)!;
    expect(after.projects.at(-1)).toEqual({ ...made, id: result.projectId });
    expect(after.projects.slice(0, -1)).toEqual(before.projects);
    expect(after.activeProjectId).toBe('p1');
    // The same folder again is the same project.
    expect(await run(projects.create, { action: 'create', name: 'Shop 2', path })).toMatchObject({ projectId: result.projectId, existing: true });
    // A relative path is the caller's project root; colour and emoji icon as the editor sets them.
    await mkdir(join(temp, 'One', 'sub'), { recursive: true });
    const sub = await run(projects.create, { action: 'create', name: 'Sub', path: 'sub', color: '#ff0000', icon: '🚀' });
    const p = (store.getS() as AppState).projects.find((x) => x.id === sub.projectId)!;
    expect(p.path).toBe(join(temp, 'One', 'sub'));
    expect(p.color).toBe('#ff0000');
    expect(p.icon).toEqual({ kind: 'emoji', value: '🚀' });
  });

  it('create_with_createFolder_makes_the_folder', async () => {
    const path = join(temp, 'new', 'deep');
    await expect(run(projects.create, { action: 'create', name: 'New', path })).rejects.toThrow(/does not exist.*createFolder/);
    expect(existsSync(path)).toBe(false);
    const result = await run(projects.create, { action: 'create', name: 'New', path, createFolder: true });
    expect(statSync(path).isDirectory()).toBe(true);
    expect((store.getS() as AppState).projects.find((p) => p.id === result.projectId)?.path).toBe(path);
  });

  it('remove_own_project_refused', async () => {
    await expect(run(projects.remove, { action: 'remove', projectId: 'p1' })).rejects.toThrow('An agent cannot remove its own project.');
    // Also when the request names no project of the caller but its cell lives there.
    await expect(projects.remove({ action: 'remove', projectId: 'p1' }, { cellId: 'c1', projectId: null })).rejects.toThrow('own project');
    expect((store.getS() as AppState).projects.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
    expect(killed).toEqual([]);
  });

  it('the question of the panel names the threads and runs that end with the project', async () => {
    const chat = {
      threads: [{ id: 't1', projectId: 'p2', label: 'Refactor' }, { id: 't2', projectId: 'p2', label: 'Asks', askingSince: 5 }, { id: 't3', projectId: 'p3', label: 'Other' }],
      runs: [{ id: 'r1', projectId: 'p2', label: 'Release', worker: 't1' }, { id: 'r2', projectId: 'p2', label: 'Nightly' },
        { id: 'r3', projectId: 'p2', label: 'Release notes', waits: true }, { id: 'r4', projectId: 'p3', label: 'Elsewhere', waits: true }],
    };
    const mc = (window as any).mc;
    const question = async () => {
      const removed = removeFromPanel('p2');
      await vi.waitFor(() => expect(store.getUi().dialog).not.toBeNull());
      return { removed, dialog: store.getUi().dialog };
    };
    mc.updateBusy = async () => ({ swap: false, login: false, chat });
    const asked = await question();
    expect(asked.dialog.body).toContain('Working agents (3): Refactor, Nightly, Asks.');
    expect(asked.dialog.body).toContain('Waiting workflows (1): Release notes. They will be cancelled.');
    asked.dialog.onChoose(null);
    await asked.removed;
    expect((store.getS() as AppState).projects).toHaveLength(3);
    // Main does not answer: the question comes all the same.
    mc.updateBusy = async () => { throw new Error('gone'); };
    const plain = await question();
    expect(plain.dialog.body).not.toContain('Working agents');
    plain.dialog.onChoose('yes');
    await plain.removed;
    expect((store.getS() as AppState).projects.map((p) => p.id)).toEqual(['p1', 'p3']);
  });

  it('remove_other_project_runs_ui_removal', async () => {
    const before = store.getS() as AppState;
    const result = await run(projects.remove, { action: 'remove', projectId: 'p2' });
    expect(result).toMatchObject({ removed: true, projectId: 'p2', closedCells: 2 });
    // Its cells are stopped, the state is what state.ts removeProject gives (tasks and messages of the project dropped).
    expect(killed.sort()).toEqual(['c2', 'c3']);
    const after = store.getS() as AppState;
    expect(after.projects).toEqual(removeProject(before, 'p2').projects);
    expect(after.automation.tasks).toEqual([]);
    expect(after.automation.messages).toEqual([]);
    await expect(run(projects.remove, { action: 'remove', projectId: 'p2' })).rejects.toThrow('Project not found');
  });

  it('folder_actions_match_projectFolders_ts', async () => {
    const s0 = store.getS() as AppState;
    const { folderId } = await run(projects.folderCreate, { action: 'folderCreate', name: 'Clients' });
    const viaUi = addFolder(s0, 'Clients');
    expect(projectTree(store.getS())).toEqual(projectTree({ ...viaUi.state, projectFolders: viaUi.state.projectFolders!.map((f) => ({ ...f, id: folderId })), sidebarOrder: viaUi.state.sidebarOrder!.map((id) => (id === viaUi.folderId ? folderId : id)) }));

    // Into the folder, then a second one before it.
    let s1 = store.getS() as AppState;
    expect(await run(projects.move, { action: 'move', projectId: 'p3', folderId })).toEqual({ projectId: 'p3', folderId, index: 0 });
    expect(store.getS().projects).toEqual(moveTreeItem(s1, 'p3', { kind: 'into', folderId }).projects);
    s1 = store.getS();
    expect(await run(projects.move, { action: 'move', projectId: 'p2', folderId, index: 0 })).toEqual({ projectId: 'p2', folderId, index: 0 });
    expect(projectTree(store.getS())).toEqual(projectTree(moveTreeItem(s1, 'p2', { kind: 'before', id: 'p3' })));

    s1 = store.getS();
    await run(projects.folderRename, { action: 'folderRename', folderId, name: 'Customers' });
    expect(store.getS().projectFolders).toEqual(updateFolder(s1, folderId, { name: 'Customers' }).projectFolders);

    // Out to the top level at the front.
    s1 = store.getS();
    expect(await run(projects.move, { action: 'move', projectId: 'p2', folderId: '', index: 0 })).toEqual({ projectId: 'p2', folderId: null, index: 0 });
    expect(projectTree(store.getS())).toEqual(projectTree(moveTreeItem(s1, 'p2', { kind: 'before', id: 'p1' })));

    const listed = await run(projects.list, { action: 'list' });
    expect(listed.folders).toEqual([{ folderId, name: 'Customers', projectIds: ['p3'] }]);
    expect(listed.projects.map((p: any) => [p.projectId, p.folderId])).toEqual([['p2', undefined], ['p1', undefined], ['p3', folderId]]);
    expect(listed.projects.find((p: any) => p.projectId === 'p1')).toMatchObject({ yours: true, active: true });

    s1 = store.getS();
    expect(await run(projects.folderRemove, { action: 'folderRemove', folderId })).toEqual({ removed: true, folderId, projectsKept: ['p3'] });
    expect(store.getS().projects).toEqual(removeFolder(s1, folderId).projects);
    expect(store.getS().projectFolders).toEqual([]);
    await expect(run(projects.folderRename, { action: 'folderRename', folderId, name: 'X' })).rejects.toThrow('Folder not found');
  });

  it('update changes what the project editor changes and open switches to it', async () => {
    const result = await run(projects.update, { action: 'update', projectId: 'p3', name: 'Tri', color: '#00ff00', icon: '🧪' });
    expect(result).toMatchObject({ projectId: 'p3', name: 'Tri', color: '#00ff00', icon: '🧪' });
    await run(projects.update, { action: 'update', projectId: 'p3', icon: '' });
    expect(store.getS().projects[2].icon).toBeUndefined();
    await expect(run(projects.update, { action: 'update', projectId: 'p3', path: join(temp, 'nope') })).rejects.toThrow('does not exist');
    await expect(run(projects.update, { action: 'update', projectId: 'p3' })).rejects.toThrow('Nothing to change');
    expect(await run(projects.open, { action: 'open', projectId: 'p2' })).toEqual({ projectId: 'p2', shown: true });
    expect(store.getS().activeProjectId).toBe('p2');
    expect((await run(projects.get, { action: 'get', projectId: 'current' })).projectId).toBe('p1');
  });
});

describe('grids', () => {
  it('grids_list_shows_ssh_host_label_without_secrets', async () => {
    const listed = await run(grids.list, { action: 'list' });
    expect(listed.grids.map((g: any) => g.gridId)).toEqual(['g1', 'g2']);
    const work = listed.grids.find((g: any) => g.gridId === 'g2');
    expect(work.cells).toEqual([
      { cellId: 'c2', name: 'Builder', profileId: 'claude', role: 'worker' },
      expect.objectContaining({ cellId: 'c3', profileId: 'shell', sshHostId: 'h1', hostLabel: 'web' }),
    ]);
    const text = JSON.stringify(listed);
    for (const hidden of ['10.0.0.5', 'root', 'k1']) expect(text).not.toContain(hidden);
    expect(listed.archived).toEqual([{ archivedId: 'a1', projectId: 'p2', name: 'Old', cells: 1, closedAt: new Date(1_700_000_000_000).toISOString() }]);
    expect((await run(grids.list, { action: 'list', projectId: 'p1' })).grids.map((g: any) => g.gridId)).toEqual(['g1']);
  });

  it('restore_from_history_opens_archived_grid', async () => {
    await expect(run(grids.open, { action: 'open', gridId: 'a1' })).rejects.toThrow(/History.*grids restore/);
    const restored = await run(grids.restore, { action: 'restore', archivedId: 'a1' });
    expect(restored).toMatchObject({ gridId: 'a1', projectId: 'p2', name: 'Old', active: true });
    const s = store.getS() as AppState;
    const p2 = s.projects.find((p) => p.id === 'p2')!;
    expect(p2.archive).toEqual([]);
    expect(p2.tabs.map((t) => t.id)).toEqual(['g2', 'a1']);
    expect(p2.activeTabId).toBe('a1');
    expect(s.activeProjectId).toBe('p2');
    await expect(run(grids.restore, { action: 'restore', archivedId: 'a1' })).rejects.toThrow('already open');

    // grids open is the strip's click: the grid's project and the grid come to the front.
    expect(await run(grids.open, { action: 'open', gridId: 'g1' })).toEqual({ gridId: 'g1', projectId: 'p1', shown: true });
    expect(store.getS().activeProjectId).toBe('p1');
    await expect(run(grids.open, { action: 'open', gridId: 'zz' })).rejects.toThrow('Grid not found');
  });
});
