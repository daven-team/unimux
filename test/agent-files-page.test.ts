// @vitest-environment jsdom
// The page Files: finding a file, its preview, what is said of one that is gone, and what a deletion asks (1.3.1).
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentFile, FilePreview, FileQuery, FolderList } from '../src/shared/agentFiles';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

const NOW = new Date(2026, 11, 31, 12).getTime();
const file = (id: string, o: Partial<AgentFile> = {}): AgentFile => ({
  id: `t/${id}`, threadId: 't', threadTitle: 'Spring offer', agentRef: 'builtin:claude', projectId: 'p', name: `${id}.txt`, mime: 'text/plain', size: 2048, kind: 'file', from: 'user', at: NOW - 1000, ...o,
});

const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);
let React: any; let ui: any; let store: any; let parts: any[]; let mounted: Mounted;
let files: AgentFile[] = [];
let hidden = 0;
let folders: FolderList;
let preview: Partial<FilePreview> = {};
const listeners: Array<() => void> = [];
const api = { list: vi.fn(), folders: vi.fn(), saveFolder: vi.fn(), removeFolder: vi.fn(), move: vi.fn(), forget: vi.fn(), preview: vi.fn(), open: vi.fn(), reveal: vi.fn() };
const openExternal = vi.fn();
const chats = vi.fn();

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const click = (testId: string) => act(async () => { q(testId).click(); });
const settle = (ms = 0) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const names = () => [...document.querySelectorAll('.agent-files__open')].map((el) => el.textContent);
const entry = (id: string) => q(`files-entry-t/${id}`).querySelector('button')!;
const lastQuery = (): FileQuery => api.list.mock.calls.at(-1)![0];

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32', openExternal, clipboardWrite: vi.fn(),
      on: (channel: string, cb: () => void) => {
        if (channel !== 'agentFiles:changed') return () => undefined;
        listeners.push(cb);
        return () => { listeners.splice(listeners.indexOf(cb), 1); };
      },
      agentFiles: api,
      catalog: { list: async () => [] },
      chat: { list: chats, media: { removed: async () => ({ ok: true, removed: {} }), saveAs: vi.fn() } },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  React = await import('react');
  store = await load('store');
  ui = await load('agentFiles/filesUi');
  parts = [(await load('agentFiles/AgentFilesPage')).default, (await load('ui/ContextMenu')).ContextMenuHost, (await load('ui/ConfirmDialog')).ConfirmHost, (await load('ui/Toast')).ToastHost];
});

beforeEach(async () => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  for (const f of Object.values(api)) f.mockReset().mockResolvedValue({ ok: true });
  openExternal.mockReset();
  chats.mockReset().mockResolvedValue([]);
  hidden = 0;
  files = [file('offer'), file('report', { id: 't/made/ab', name: 'report.md', from: 'project', path: 'C:\\p\\report.md', at: NOW - 86_400_000 })];
  folders = { folders: [{ id: 'f', name: 'Offers' }], counts: { f: 1 }, agents: { 'builtin:claude': 2 }, loose: 1, total: 2 };
  preview = { kind: 'text', size: 5, text: 'hello' };
  api.list.mockImplementation(async () => ({ files, cursor: null, total: files.length, hidden }));
  api.folders.mockImplementation(async () => folders);
  api.preview.mockImplementation(async () => ({ ok: true, preview }));
  api.open.mockResolvedValue({ ok: true, isCopy: false, revealed: false });
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en' } }));
  ui.useFilesUi.setState({ place: { kind: 'all' }, from: null, text: '', all: false, byName: false, layout: 'list', files: null, folders: null, shownId: null, failure: null });
  mounted = await mount(React.createElement('div', { className: 'shell-rail-view' }, ...parts.map((part, i) => React.createElement(part, { key: i }))));
});
afterEach(async () => { await mounted.unmount(); vi.restoreAllMocks(); });

describe('the page of the files', () => {
  it('has the files under the day they came, and no fault for a screen reader', async () => {
    expect(names()).toEqual(['offer.txt', 'report.md']);
    expect([...document.querySelectorAll('.agent-files__group')].map((el) => el.textContent)).toEqual(['Today', 'Yesterday']);
    expect(await axeViolations(mounted.container)).toEqual([]);
  });

  it('says in an empty one what will be here', async () => {
    files = []; folders = { folders: [], counts: {}, agents: {}, loose: 0, total: 0 };
    await act(async () => { await ui.readFiles(); });
    expect(mounted.container.textContent).toContain('Here you will find the files you send to agents');
    expect(q('files-list')).toBeNull();
  });

  it('asks for the words, the place and the origin the user chose', async () => {
    await typeInto(q('files-search').querySelector('input')!, ' offer ');
    await settle(200);
    expect(lastQuery()).toEqual({ text: 'offer' });
    await click('files-place-agent:builtin:claude');
    expect(lastQuery()).toEqual({ text: 'offer', agentRef: 'builtin:claude' });
    await click('files-place-folder:f');
    expect(lastQuery()).toEqual({ text: 'offer', folderId: 'f' });
  });

  it('tells how much it leaves out, and shows it when asked', async () => {
    hidden = 7;
    await act(async () => { await ui.readFiles(); });
    expect(mounted.container.textContent).toContain('Hidden: 7.');
    await click('files-show-all');
    expect(lastQuery()).toEqual({ all: true });
  });

  it('reads the next page when its end comes near, and keeps what was read after a change', async () => {
    const page = (from: number) => Array.from({ length: 10 }, (_, i) => file(`n${from + i}`));
    api.list.mockImplementation(async ({ cursor }: FileQuery) => (cursor ? { files: page(10), cursor: null, total: 20, hidden: 0 } : { files: page(0), cursor: 'c', total: 20, hidden: 0 }));
    await act(async () => { await ui.readFiles(); });
    await settle();
    expect(ui.useFilesUi.getState().files).toHaveLength(20);
    await act(async () => { for (const cb of listeners) cb(); });
    await settle(300);
    expect(ui.useFilesUi.getState().files).toHaveLength(20);
  });

  it('is walked and used with the keys alone', async () => {
    entry('offer').focus();
    await press(entry('offer'), 'ArrowDown');
    expect(document.activeElement).toBe(entry('made/ab'));
    expect([entry('offer').tabIndex, entry('made/ab').tabIndex]).toEqual([-1, 0]);
    await press(entry('made/ab'), 'F10', { shiftKey: true });
    expect(q('files-menu-remove').textContent).toContain('Remove from list');
  });
});

describe('a file', () => {
  it('is shown, and opened by its id alone', async () => {
    await act(async () => { entry('offer').click(); });
    expect(q('files-preview-content').textContent).toBe('hello');
    await click('files-preview-open');
    expect(api.open).toHaveBeenCalledWith('t/offer');
    expect(await axeViolations(q('files-preview'))).toEqual([]);
    await click('files-preview-next');
    expect(q('files-preview').textContent).toContain('C:\\p\\report.md');
  });

  it('of a page or in Markdown runs and loads nothing', async () => {
    preview = { kind: 'text', size: 9, text: '# Title\n<script>window.bad = 1</script><img src="https://x.example/a.png" onerror="window.bad = 1">\n\n[a](https://x.example) [b](file:///C:/x)' };
    await act(async () => { entry('made/ab').click(); });
    const content = q('files-preview-content');
    expect(content.querySelector('h1')!.textContent).toBe('Title');
    expect(content.querySelectorAll('script, img, iframe')).toHaveLength(0);
    for (const link of content.querySelectorAll('a')) await act(async () => { link.click(); });
    expect(openExternal.mock.calls.every(([url]) => url.startsWith('https://x.example'))).toBe(true);

    files = [file('page', { name: 'page.html' })];
    preview = { kind: 'text', size: 9, text: '<h1>Hi</h1><script>window.bad = 1</script>' };
    await act(async () => { await ui.readFiles(); });
    await act(async () => { entry('page').click(); });
    expect(q('files-preview-content').querySelector('pre')!.textContent).toBe('<h1>Hi</h1><script>window.bad = 1</script>');
    expect(q('files-preview-state').textContent).toContain('Only the code is shown');
    expect((window as any).bad).toBeUndefined();
  });

  it.each([
    [{ from: 'project', isGone: true }, { kind: 'gone', size: 0 }, 'It was moved, renamed or deleted.', true],
    [{ isGone: true, wasSwept: true, path: 'C:\\a' }, { kind: 'gone', size: 0, original: 'same' }, 'unimux deleted the copy to free up space. The original is still on the disk.', false],
    [{ path: 'C:\\a' }, { kind: 'text', size: 5, text: 'x', original: 'changed' }, 'The file on the disk has changed since.', false],
    [{}, { kind: 'text', size: 900_000, text: 'x', isCut: true }, 'Only the beginning is shown.', false],
  ] as [Partial<AgentFile>, FilePreview, string, boolean][])('says what became of it: %j', async (of, shown, text, isNowhere) => {
    files = [file('one', of)];
    preview = shown;
    await act(async () => { await ui.readFiles(); });
    await act(async () => { entry('one').click(); });
    expect(q('files-preview-state').textContent).toContain(text);
    expect((q('files-preview-open') as HTMLButtonElement).disabled).toBe(isNowhere);
  });

  it('is deleted only after a question that says what goes and what stays', async () => {
    files = [file('contract', { path: 'C:\\p\\contract.txt' })];
    await act(async () => { await ui.readFiles(); });
    await press(entry('contract'), 'Delete');
    const words = q('dialog-confirm').textContent!;
    for (const part of ['contract.txt', '2 KB', 'Spring offer', 'unimux will not touch the original: C:\\p\\contract.txt']) expect(words).toContain(part);
    await click('confirm-cancel');
    expect(api.forget).not.toHaveBeenCalled();
    await press(entry('contract'), 'Delete');
    files = [];
    await click('confirm-ok');
    await settle();
    expect(api.forget).toHaveBeenCalledWith(['t/contract']);
  });

  it('of a project only goes from the list', async () => {
    await press(entry('made/ab'), 'Delete');
    await settle();
    expect(q('dialog-confirm')).toBeNull();
    expect(api.forget).toHaveBeenCalledWith(['t/made/ab']);
    expect(document.querySelector('.ui-toast-host')!.textContent).toContain('The file is still in the project.');
  });
});

it('opens the chat of a file, and says why when it cannot', async () => {
  const toasts = () => document.querySelector('.ui-toast-host')!.textContent;
  const agentUi = (await load('agent/agentUi')).useAgentUi;
  const show = async () => { await click('files-preview-chat'); await settle(); };
  store.update((s: any) => ({ ...s, projects: [], settings: { ...s.settings, appMode: 'cli' } }));
  await act(async () => entry('offer').click());
  await settle();
  chats.mockRejectedValueOnce(new Error('broken'));
  await show();
  expect(toasts()).toContain('The chats could not be loaded');
  chats.mockResolvedValue([{ id: 't', projectId: 'p', agentRef: 'builtin:claude', title: 'Spring offer', status: 'idle', updatedAt: 1, createdAt: 1 }]);
  await show();
  expect([toasts(), store.getS().settings.appMode]).toEqual([expect.stringContaining('project'), 'cli']);
  store.update((s: any) => ({ ...s, projects: [{ id: 'p', name: 'P', path: 'C:\\p', color: '#3b82f6', tabs: [], activeTabId: null, archive: [] }], activeProjectId: 'p' }));
  await show();
  expect([store.getS().settings.appMode, agentUi.getState().visibleThreadId, store.getUi().railView]).toEqual(['agent', 't', null]);
});

it('comes from the panel of an agent with the files of that agent', async () => {
  await act(async () => ui.openAgentFiles('builtin:claude'));
  await settle();
  expect([lastQuery().agentRef, store.getUi().railView]).toEqual(['builtin:claude', 'agentFiles']);
});

it('a new folder keeps its window open with the reason when it is refused', async () => {
  api.saveFolder.mockResolvedValueOnce({ ok: false, error: 'W tym miejscu jest już folder o tej nazwie.' }).mockResolvedValue({ ok: true, folder: { id: 'g', name: 'New' } });
  await click('files-new-folder');
  await click('files-folder-save');
  expect(q('files-folder-dialog').textContent).toContain('Enter a folder name.');
  await typeInto(q('files-folder-name') as HTMLInputElement, 'Offers');
  await click('files-folder-save');
  expect(q('files-folder-dialog').textContent).toContain('There is already a folder with this name here.');
  await click('files-folder-save');
  await settle();
  expect(q('files-folder-dialog')).toBeNull();
});
