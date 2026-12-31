// @vitest-environment jsdom
// The Projects panel on the design system (1.3.0, plan 02 DS-6.1): projects, grids and folders are Items of one list, reached and
// moved between with the keyboard, and projects are still dragged into folders. Mounted over the real store and a stub of the bridge.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn(), installErrorReporting: vi.fn() }));

const base = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ `${base}${path}`);
let panel: any; let store: any; let react: any;

beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({
    platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), features: async () => ({}),
  } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  store = await load('store');
  panel = await load('components/ProjectsPanel');
  react = await import('react');
}, 60000);

const grid = (id: string, name: string) => ({ id, name, layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, cells: [] });
const project = (id: string, tabs: unknown[] = []) => ({ id, name: `Project ${id}`, path: `C:\\${id}`, color: '#3b82f6', tabs, archive: [], activeTabId: (tabs[0] as { id: string } | undefined)?.id ?? null });
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const resize = { panel: 'sidebar', width: 280, maxWidth: 400, onResize: () => undefined, onFinish: () => undefined };
let mounted: Mounted | null = null;

async function show(state: Record<string, unknown>) {
  await act(async () => { store.update((s: any) => ({ ...s, projectFolders: [], sidebarOrder: [], activeProjectId: null, ...state, settings: { ...s.settings, language: 'pl' } })); });
  mounted = await mount(react.createElement(panel.ProjectsPanel, { resize }));
  return mounted;
}

/** A drag event React reads: jsdom has no DragEvent, so the transfer and the pointer are put on a plain one. */
async function drag(el: Element, type: string, transfer: unknown, clientY = 0) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, { dataTransfer: { value: transfer }, clientY: { value: clientY }, relatedTarget: { value: null } });
  await act(async () => { el.dispatchEvent(event); });
}

beforeEach(() => { act(() => { store.setUi({ modal: null, missingPaths: {} }); }); });
afterEach(async () => { await mounted?.unmount(); mounted = null; });

describe('the search over the projects', () => {
  const ask = (text: string) => typeInto(get('project-search')!.querySelector('input')!, text);
  const rows = () => [...document.querySelectorAll<HTMLElement>('.projects-list [data-testid^="project-"].ui-item')].map((el) => el.dataset.testid);
  const world = {
    projects: [project('a', [grid('g1', 'Main')]), project('b', ['g2', 'g3', 'g4', 'g5'].map((id) => grid(id, id === 'g2' ? 'Release' : id))), project('c')], activeProjectId: 'a',
    projectFolders: [{ id: 'f', name: 'Klienci', collapsed: true, projectIds: ['b'] }], sidebarOrder: ['f', 'a', 'c'],
  };

  it('shows a grid of a project in a folded folder, also one the project does not list, and leaves the fold as it is', async () => {
    const { container } = await show(world);
    expect(rows()).toEqual(['project-folder-f', 'project-item-a', 'project-grid-g1', 'project-item-c']);
    await ask('release');
    expect(rows()).toEqual(['project-folder-f', 'project-item-b', 'project-grid-g2']);
    expect([get('project-item-b')!, get('project-folder-f')!].map((el) => el.getAttribute('draggable'))).toEqual(['false', 'false']);
    expect(await axeViolations(container)).toEqual([]);
    await act(async () => { get('project-folder-f')!.click(); });
    await ask('');
    expect(store.getS().projectFolders[0].collapsed).toBe(true);
    expect(rows()).toEqual(['project-folder-f', 'project-item-a', 'project-grid-g1', 'project-item-c']);
  });

  it('says when there is nothing', async () => {
    const { container } = await show(world);
    await ask('zzz');
    expect([rows(), container.textContent]).toEqual([[], 'Brak wyników']);
  });

  it('never hides the project that was just opened or made', async () => {
    await show(world);
    await ask('project c');
    expect(rows()).toEqual(['project-item-c']);
    // Opening one that was found changes nothing.
    await act(async () => { get('project-item-c')!.click(); });
    expect(rows()).toEqual(['project-item-c']);
    await act(async () => store.update((s: any) => ({ ...s, projects: [...s.projects, project('n')], activeProjectId: 'n' })));
    expect([get('project-search')!.querySelector('input')!.value, get('project-item-n') !== null]).toEqual(['', true]);
  });
});

describe('ProjectsPanel', () => {
  it('lists projects, grids and folders as items, the active project and grid current, without accessibility problems', async () => {
    const { container } = await show({
      projects: [project('a', [grid('g1', 'Main'), grid('g2', 'Notes')]), project('b'), project('c')], activeProjectId: 'a',
      projectFolders: [{ id: 'f', name: 'Klienci', collapsed: false, projectIds: ['b'] }], sidebarOrder: ['f', 'a', 'c'],
    });
    const list = container.querySelector('[role="list"]')!;
    expect(list.getAttribute('aria-label')).toBe('Projekty');
    for (const id of ['project-item-a', 'project-item-b', 'project-item-c', 'project-grid-g1', 'project-folder-f']) {
      expect(get(id)!.classList.contains('ui-item'), id).toBe(true);
      expect(get(id)!.getAttribute('role'), id).toBe('listitem');
      expect(list.contains(get(id)), id).toBe(true);
    }
    expect([...container.querySelectorAll('[aria-current="true"]')].map((el) => (el as HTMLElement).dataset.testid)).toEqual(['project-item-a', 'project-grid-g1']);
    // The scripts find a project's grids in the element around its row.
    expect([...get('project-item-a')!.parentElement!.querySelectorAll('[data-testid="grid-name"]')].map((n) => n.textContent)).toEqual(['Main', 'Notes']);
    expect(get('project-item-a')!.getAttribute('draggable')).toBe('true');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('moves between the rows with the arrows and opens the focused one with Enter', async () => {
    await show({ projects: [project('a'), project('b')], activeProjectId: 'a' });
    get('project-item-b')!.focus();
    await press(get('project-item-b')!, 'Enter');
    expect(store.getS().activeProjectId).toBe('b');
    get('project-item-a')!.focus();
    await press(get('project-item-a')!, 'ArrowDown');
    expect(document.activeElement).toBe(get('project-item-b'));
  });

  it('edits a project from its icon without switching to it', async () => {
    await show({ projects: [project('a'), project('b')], activeProjectId: 'a' });
    const avatar = get('project-item-b')!.querySelector('button')!;
    expect(avatar.getAttribute('aria-label')).toBe('Edytuj ikonę projektu Project b');
    // Enter on the icon is the icon's own key, not the row's.
    await press(avatar, 'Enter');
    await act(async () => { avatar.click(); });
    expect(store.getUi().modal).toEqual({ kind: 'project', projectId: 'b' });
    expect(store.getS().activeProjectId).toBe('a');
  });

  it('drops a project into a folder and folds the folder with a click', async () => {
    await show({
      projects: [project('a'), project('b'), project('c')], activeProjectId: 'a',
      projectFolders: [{ id: 'f', name: 'Klienci', collapsed: false, projectIds: ['b'] }], sidebarOrder: ['f', 'a', 'c'],
    });
    const types: string[] = [];
    const transfer = { types, setData: (type: string) => { types.push(type); }, effectAllowed: '', dropEffect: '' };
    const folder = get('project-folder-f')!;
    await drag(get('project-item-c')!, 'dragstart', transfer);
    // Without a layout every box is empty at 0: 0.5 is the middle of the row, which means into the folder.
    await drag(folder, 'dragover', transfer, 0.5);
    expect(folder.closest('.is-drop-into')).not.toBeNull();
    await drag(folder, 'drop', transfer, 0.5);
    expect(store.getS().projectFolders).toEqual([{ id: 'f', name: 'Klienci', collapsed: false, projectIds: ['b', 'c'] }]);
    expect(document.querySelector('.is-drop-into')).toBeNull();
    await act(async () => { get('project-folder-f')!.click(); });
    expect(store.getS().projectFolders[0].collapsed).toBe(true);
    expect(get('project-item-b')).toBeNull();
  });

  it('says with one mark what the cells of a grid, a project and a folded folder need, the numbers in its tooltip', async () => {
    const cells = (...ids: string[]) => ids.map((id) => ({ id, profileId: 'claude' }));
    act(() => store.setUi({ statuses: { a: 'waiting', b: 'waiting', c: 'working' }, waits: { a: { kind: 'done', since: 1 }, b: { kind: 'permission', tool: 'Bash', since: 2 } } }));
    const { container } = await show({
      projects: [project('p', [{ ...grid('g1', 'Main'), cells: cells('a', 'b') }, { ...grid('g2', 'Notes'), cells: cells('c') }]), project('q', [{ ...grid('g3', 'Shop'), cells: cells('d') }])], activeProjectId: 'p',
      projectFolders: [{ id: 'f', name: 'Klienci', collapsed: true, projectIds: ['q'] }], sidebarOrder: ['p', 'f'],
    });
    const mark = (id: string) => [...get(id)!.querySelectorAll<HTMLElement>('[data-testid^="badge-"]')].map((el) => `${el.dataset.testid} ${el.querySelector<HTMLElement>('.smark')!.title}`);
    expect(mark('project-grid-g1')).toEqual(['badge-needsYou Czeka na Ciebie, Gotowe']);
    expect(get('project-grid-g1')!.querySelector<HTMLElement>('.smark')!.dataset.state).toBe('ask');
    expect(mark('project-grid-g2')).toEqual(['badge-working Pracuje']);
    // Its grids are listed and say it themselves.
    expect(mark('project-item-p')).toEqual([]);
    expect(mark('project-folder-f')).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
    // The number of the cells must not read as the number of an error.
    await act(async () => store.setUi({ waits: { a: { kind: 'question', since: 1 }, b: { kind: 'permission', since: 2 }, c: { kind: 'failed', code: 3, since: 2 } }, statuses: { c: 'exited' } }));
    expect([mark('project-grid-g1'), mark('project-grid-g2')]).toEqual([['badge-needsYou Potrzebują Cię (komórki: 2)'], ['badge-failed Błąd']]);
    // The permission is given and its turn ends; the first turn was read.
    await act(async () => store.setUi({ waits: { a: { kind: 'done', since: 1, seenAt: 3 }, b: { kind: 'done', since: 4 }, d: { kind: 'limit', error: 'usage-limit', since: 5 } } }));
    expect(mark('project-grid-g1')).toEqual(['badge-unread Gotowe']);
    expect(get('project-grid-g1')!.querySelector<HTMLElement>('.smark')!.dataset.state).toBe('done');
    expect(mark('project-folder-f')).toEqual(['badge-limit Osiągnięto limit użycia']);
    await act(async () => store.setUi({ statuses: {}, waits: { a: { kind: 'done', since: 1, seenAt: 3 } } }));
    expect(container.querySelector('[data-testid^="badge-"]')).toBeNull();
  });

  it('has a mark on a project only for the grids that are not listed', async () => {
    const tabs = ['g1', 'g2', 'g3', 'g4'].map((id) => ({ ...grid(id, id), cells: [{ id: `c-${id}`, profileId: 'claude' }] }));
    act(() => store.setUi({ statuses: { 'c-g1': 'working', 'c-g4': 'exited' }, waits: { 'c-g4': { kind: 'failed', code: 3, since: 2 } } }));
    await show({ projects: [project('p'), project('q', tabs)], activeProjectId: 'p' });
    const marks = () => [...get('project-item-q')!.querySelectorAll<HTMLElement>('[data-testid^="badge-"]')].map((el) => el.dataset.testid);
    expect([get('project-grid-g1'), !!get('project-grid-g4'), marks()]).toEqual([null, true, ['badge-working']]);
    await act(async () => store.update((s: any) => ({ ...s, activeProjectId: 'q' })));
    expect([!!get('project-grid-g1'), marks()]).toEqual([true, []]);
  });

  it('is empty without a project: the middle asks for one', async () => {
    const { container } = await show({ projects: [] });
    expect(container.querySelector('.projects-scroll')!.textContent).toBe('');
    expect(await axeViolations(container)).toEqual([]);
  });
});
