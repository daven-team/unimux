// @vitest-environment jsdom
// The list of agents over all projects (agent/AgentList.tsx): groups made by dragging and from the menus, the order of the user, and the project a chat works in (agent/ProjectChip.tsx).
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatThread } from '../src/shared/chat';
import type { ConductorChannel } from '../src/shared/conductor';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }) }));

const listeners: Record<string, Array<(...args: any[]) => void>> = {};
const emit = (channel: string, ...args: unknown[]) => act(async () => { for (const cb of listeners[channel] ?? []) cb(...args); });
/** What the app has on the disk. */
let saved: ConductorChannel[] = [];
const save = vi.fn(async (channel: ConductorChannel): Promise<object> => {
  saved = [...saved.filter((c) => c.id !== channel.id), channel];
  return { ok: true, channel };
});
const remove = vi.fn(async (id: string) => { saved = saved.filter((c) => c.id !== id); return { ok: true }; });
const archive = vi.fn(async () => ({ ok: true }));
const start = vi.fn(async (request: any): Promise<object> => ({ ok: true, thread: chat(`new-${request.projectId}`, request) }));
const catalog = vi.fn(async (projectId?: string): Promise<object[]> => (projectId === 'q' ? [{
  agentRef: 'project:q:docs', scope: 'project', projectId: 'q', path: 'C:/q/docs.md', hash: 'h', editable: true, problems: [], def: { name: 'docs', description: 'Writes docs', color: null, unimux: null }, body: '',
}] : []));
const pickFolder = vi.fn(async (): Promise<string | null> => null);

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);
let h: any; let store: any; let ui: any; let directory: any; let parts: any[]; let composer: any; let header: any; let content: any; let channels: any; let toastRows: any; let threads: any;
let mounted: Mounted | null = null;

const chat = (id: string, o: object = {}): ChatThread => ({
  id, agentRef: 'unimux:a', projectId: 'p', cwd: 'C:/p', title: id, titleSource: 'auto', provider: 'claude', model: null, permission: 'ask', status: 'idle',
  createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false, ...o,
}) as ChatThread;
const said = (at: number) => ({ userWrote: true, lastMessage: { from: 'agent', text: 'Gotowe', at }, updatedAt: at });
const agent = (name: string, o: object = {}) => ({ agentRef: `unimux:${name}`, name, provider: 'claude', color: '#dda68c', face: 'cat', builtin: false, ready: true, scope: 'unimux', ...o });
const group = (id: string, lead: string, ...members: string[]): ConductorChannel =>
  ({ id, name: `Team ${id}`, projectId: 'p', leadAgentRef: `unimux:${lead}`, memberAgentRefs: members.map((m) => `unimux:${m}`), maxParallel: 2, maxAutoAssignmentsPerRequest: 8 });

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
const row = (name: string) => q(`agent-item-unimux-${name}`);
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const menuOf = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
const settle = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise((done) => { setTimeout(done, 5); }); });
/** The rows from the top; those of a group stand behind it in brackets. */
const rows = () => [...q('agent-list').querySelectorAll<HTMLElement>('.list-row')].map((el) => {
  const name = el.dataset.testid!.replace('agent-item-unimux-', '').replace('channel-item-', '#');
  return el.getAttribute('aria-level') === '2' ? `(${name})` : name;
}).join(' ');
const order = () => store.getS().settings.agentMode.listOrder;

/** Every row is 40 high and lies at 0: `at` is a part of it. */
async function drag(from: Element, to: Element, at: number) {
  const data = new Map<string, string>();
  const dataTransfer = { setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type), get types() { return [...data.keys()]; }, effectAllowed: '', dropEffect: '' };
  const fire = (el: Element, type: string) => act(async () => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: at * 40 });
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    el.dispatchEvent(event);
  });
  await fire(from, 'dragstart');
  await fire(to, 'dragover');
  const shown = to.closest('.list-block, .list-drop-space')?.className ?? '';
  await fire(to, 'drop');
  await fire(from, 'dragend');
  await settle();
  return /is-drop-(\w+)/.exec(shown)?.[1];
}

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 40, height: 40, left: 0, right: 200, width: 200, x: 0, y: 0, toJSON: () => ({}) });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32', pickFolder,
      features: async () => ({ agentMode: true }),
      on: (channel: string, cb: () => void) => { (listeners[channel] ??= []).push(cb); return () => { listeners[channel] = listeners[channel].filter((l) => l !== cb); }; },
      chat: {
        visible: vi.fn(), list: async () => [], start, archive, rename: async () => ({ ok: true }), models: async () => ({ source: 'none', models: [] }), holdQueued: async () => ({ ok: true }), setQueue: async () => ({ ok: true }),
        read: async (id: string) => ({ ok: true, page: { threadId: id, cursor: null, hasOlder: false, wireSeq: 0, events: [] } }),
        channels: { list: async () => saved, save, remove, requests: async () => [] },
      },
      providers: { list: async () => [], secretNames: async () => [] },
      ledger: { costs: async () => ({}), report: async () => ({ toDay: '', series: [] }) },
      catalog: { list: catalog, read: async () => ({ ok: false, code: 'notFound' }) },
      workflows: { runs: async () => [], list: async () => [] },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  h = (await import('react')).createElement;
  store = await load('store');
  ui = await load('agent/agentUi');
  directory = await load('agent/agentDirectory');
  content = await load('agent/composerContent');
  channels = await load('agent/channelIndex');
  ({ toastRows } = await load('ui/Toast'));
  await load('agent/mainHost');
  composer = (await load('agent/Composer')).Composer;
  header = (await load('agent/ChatHeader')).ChatHeader;
  parts = [(await load('agent/AgentListHead')).AgentListActions, (await load('agent/AgentList')).AgentList, (await load('ui/ContextMenu')).ContextMenuHost, (await load('ui/ConfirmDialog')).ConfirmHost];
  await load('agent/newChatMenu');
  await (await load('features')).loadFeatures();
  threads = await load('agent/threadIndex');
  await threads.initThreadIndex();
}, 60000);

const known = new Set<string>();
async function have(...chats: ChatThread[]) {
  chats.forEach((c) => known.add(c.id));
  await emit('chat:threads', { upserts: chats, removed: [] });
}
const project = (id: string, name: string) => ({ id, name, path: `C:\\${id}`, color: '#3b82f6', tabs: [], activeTabId: null, archive: [] });
async function show({ groups = [], ...agentMode }: { groups?: ConductorChannel[]; [key: string]: unknown } = {}, ...more: any[]) {
  saved = groups;
  await act(async () => {
    channels.setChannels(() => groups);
    store.update((s: any) => ({
      ...s, projects: [project('p', 'sklep'), project('q', 'blog')], activeProjectId: 'p',
      settings: { ...s.settings, language: 'pl', appMode: 'agent', agentMode: { maxLiveSessions: 2, ...agentMode } },
    }));
  });
  mounted = await mount(h('div', null, ...[...parts, ...more].map((part, i) => h(part, { key: i }))));
  await settle();
}

beforeEach(() => {
  for (const f of [save, remove, archive, start, catalog]) f.mockClear();
  pickFolder.mockReset().mockResolvedValue(null);
  ui.useAgentUi.setState({ visibleThreadId: null, draft: null, selectedAgentRef: null });
  directory.setProviderViews([{ id: 'claude', displayName: 'Claude Code', enabled: true, agentReady: true }]);
  directory.setCatalogAgents(['a', 'b', 'c', 'd'].map((name) => agent(name)));
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  await emit('chat:threads', { upserts: [], removed: [...known, 'new-p', 'new-q'] });
  known.clear();
});

describe('dragging', () => {
  it('makes a group of an agent dropped onto another, with its name ready to type', async () => {
    await show();
    expect(rows()).toBe('a b c d');
    expect(await drag(row('c'), row('b'), 0.5)).toBe('into');
    const made = saved[0]!;
    expect(made).toMatchObject({ name: 'b, c', projectId: 'p', leadAgentRef: 'unimux:b', memberAgentRefs: ['unimux:c'], maxParallel: 2, maxAutoAssignmentsPerRequest: 8 });
    expect(rows()).toBe(`a #${made.id} (b) (c) d`);
    const name = q('channel-name') as HTMLInputElement;
    expect([document.activeElement === name, name.value]).toEqual([true, 'b, c']);
    await typeInto(name, 'Sklep 2.4');
    await press(name, 'Enter');
    await settle();
    expect([saved[0]!.name, document.activeElement]).toEqual(['Sklep 2.4', q(`channel-item-${made.id}`)]);
    expect(await axeViolations(q('agent-list'))).toEqual([]);
    // Nothing was moved between the rows, so the last said still comes first.
    expect(order()).toBeUndefined();
  });

  it('adds to a group, puts in order inside it and takes out of it', async () => {
    await show({ groups: [group('g', 'a', 'b')] });
    expect(rows()).toBe('c d #g (a) (b)');
    expect(await drag(row('c'), q('channel-item-g'), 0.5)).toBe('into');
    expect(rows()).toBe('d #g (a) (b) (c)');
    expect(await drag(row('c'), row('b'), 0.1)).toBe('before');
    expect(rows()).toBe('d #g (a) (c) (b)');
    // The one that leads stays the first.
    expect(await drag(row('b'), row('a'), 0.1)).toBe('after');
    expect(rows()).toBe('d #g (a) (b) (c)');
    expect(await drag(row('b'), row('d'), 0.1)).toBe('before');
    expect([rows(), order()]).toEqual(['b d #g (a) (c)', ['unimux:b', 'unimux:d', 'channel:g']]);
    expect(saved).toMatchObject([{ leadAgentRef: 'unimux:a', memberAgentRefs: ['unimux:c'] }]);
    // One left without a chat is no group.
    await drag(row('c'), q('list-drop-space'), 0.5);
    expect([rows(), saved]).toEqual(['b d a c', []]);
  });

  it('puts agents and groups in an order that a new message does not change', async () => {
    await show({ groups: [group('g', 'a', 'b')] });
    expect(await drag(q('channel-item-g'), row('c'), 0.1)).toBe('before');
    expect([rows(), order()]).toEqual(['#g (a) (b) c d', ['channel:g', 'unimux:c', 'unimux:d']]);
    await have(chat('x', { agentRef: 'unimux:d', ...said(9) }));
    expect(rows()).toBe('#g (a) (b) c d');
    expect(save).not.toHaveBeenCalled();
    // A group does not go into a group, and nothing is dragged in a search.
    await typeInto(q('agent-search').querySelector('input')!, 'c');
    expect(row('c').getAttribute('draggable')).toBeNull();
  });

  it('asks before the chats of a group go with the last agent that leaves it', async () => {
    await show({ groups: [group('g', 'a')] });
    expect(q('agent-list').querySelector('.list-group')!.textContent).toContain('Przeciągnij tu agentów');
    await have(chat('t', { channelId: 'g', title: 'Team g', ...said(5) }));
    await drag(row('a'), row('d'), 0.9);
    expect(q('dialog-confirm').textContent).toContain('Rozwiązać grupę „Team g”?');
    await click(q('confirm-cancel'));
    await settle();
    expect([rows(), remove.mock.calls]).toEqual(['#g (a) b c d', []]);
  });

  it('goes back when a group cannot be saved, and says why', async () => {
    await show({ listOrder: ['unimux:a', 'unimux:b', 'unimux:c', 'unimux:d'] });
    save.mockResolvedValueOnce({ ok: false, code: 'refused', message: 'plik jest tylko do odczytu' });
    await drag(row('b'), row('a'), 0.5);
    expect(toastRows().at(-1).text).toBe('Nie udało się zapisać grupy: plik jest tylko do odczytu');
    expect([rows(), order()]).toEqual(['a b c d', ['unimux:a', 'unimux:b', 'unimux:c', 'unimux:d']]);
  });
});

describe('the keyboard', () => {
  it('moves a row with Alt and an arrow, keeps the focus on it and says where it went', async () => {
    await show({ groups: [group('g', 'a', 'b')] });
    row('d').focus();
    await press(row('d'), 'ArrowUp', { altKey: true });
    await settle();
    expect([rows(), document.activeElement, q('list-moved').textContent]).toEqual(['d c #g (a) (b)', row('d'), 'd: miejsce 1 z 3']);
    row('b').focus();
    await press(row('b'), 'ArrowDown', { altKey: true });
    await settle();
    // Past the edge of its group it is out of it.
    expect([rows(), document.activeElement]).toEqual(['d c a b', row('b')]);
    expect(row('b').getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowUp Alt+ArrowDown');
  });

  it('does the same from the menus: into a group, a new one, out of it, who leads, and its end', async () => {
    await show({ groups: [group('g', 'a', 'b')] });
    await menuOf(row('c'));
    await click(q('agent-menu-group'));
    await click(q('agent-group-g'));
    await settle();
    expect(rows()).toBe('d #g (a) (b) (c)');
    await menuOf(q('channel-item-g'));
    expect(q('channel-menu-lead').textContent).toBe('Prowadzi: a');
    await click(q('channel-menu-lead'));
    await click(q('channel-lead-unimux-c'));
    await settle();
    expect(rows()).toBe('d #g (c) (a) (b)');
    await menuOf(q('channel-item-g'));
    await click(q('channel-menu-add'));
    await click(q('channel-add-unimux-d'));
    await settle();
    expect(rows()).toBe('#g (c) (a) (b) (d)');
    // The next one leads when the lead goes.
    await menuOf(row('c'));
    await click(q('agent-menu-ungroup'));
    await settle();
    expect([rows(), toastRows().at(-1).text]).toEqual(['c #g (a) (b) (d)', 'Teraz prowadzi: a']);
    await menuOf(row('d'));
    await click(q('agent-menu-group'));
    await click(q('agent-group-new'));
    await settle();
    const made = saved.find((c) => c.id !== 'g')!;
    expect(rows()).toBe(`c #${made.id} (d) #g (a) (b)`);
    await press(q('channel-name'), 'Escape');
    await menuOf(q('channel-item-g'));
    await click(q('channel-menu-remove'));
    await settle();
    // Nothing was said in it, so nothing is asked.
    expect([rows(), remove.mock.calls]).toEqual([`a b c #${made.id} (d)`, [['g']]]);
  });

  it('begins a group from the plus, also in a search, with its name ready to type', async () => {
    await show();
    await typeInto(q('agent-search').querySelector('input')!, 'zzz');
    await click(q('list-new'));
    await settle();
    await click(q('list-new-group'));
    await click(q('list-new-group-unimux-b'));
    await settle();
    expect(saved).toMatchObject([{ name: 'b', leadAgentRef: 'unimux:b', memberAgentRefs: [] }]);
    expect([rows(), document.activeElement === q('channel-name')]).toEqual([`a #${saved[0]!.id} (b) c d`, true]);
    await press(q('channel-name'), 'Escape');
    expect(document.activeElement).toBe(q(`channel-item-${saved[0]!.id}`));
  });

  it('folds a group with the arrows, and it stays folded', async () => {
    await show({ groups: [group('g', 'a', 'b')] });
    await have(chat('x', { agentRef: 'unimux:b', unread: 2, ...said(5) }));
    await press(q('channel-item-g'), 'ArrowLeft');
    expect([rows(), store.getS().settings.agentMode.listFolded]).toEqual(['#g c d', ['g']]);
    // It speaks for those inside.
    expect(q('channel-item-g').querySelector('[data-testid="list-row-unread"]')!.textContent).toBe('2');
    // An answer to another agent has no number: a dot.
    await have(chat('x', { agentRef: 'unimux:b', unread: 1, ...said(5), userWrote: undefined, spawn: { byThreadId: 'y', depth: 1, at: 1 } }));
    expect([q('list-row-unread'), q('channel-item-g').querySelector('.unseen-dot') !== null]).toEqual([null, true]);
    await click(q('channel-fold-g'));
    expect([q('channel-item-g'), row('b')].map((el) => el.querySelector('.unseen-dot') !== null)).toEqual([false, true]);
    expect([rows(), store.getS().settings.agentMode.listFolded ?? []]).toEqual(['#g (a) (b) c d', []]);
    expect(ui.useAgentUi.getState().visibleThreadId).toBeNull();
  });

  it('never lets an agent of Pi lead', async () => {
    directory.setCatalogAgents([agent('small', { provider: 'pi' }), agent('a')]);
    await show();
    await menuOf(row('small'));
    await click(q('agent-menu-group'));
    expect((q('agent-group-new') as HTMLButtonElement).disabled || q('agent-group-new').getAttribute('aria-disabled') === 'true').toBe(true);
    await act(async () => { (await load('ui/ContextMenu')).closeMenu(); });
    await drag(row('a'), row('small'), 0.5);
    expect(saved[0]).toMatchObject({ leadAgentRef: 'unimux:a', memberAgentRefs: ['unimux:small'] });
  });
});

it('shows in the two faces of a group which of them works or asks', async () => {
  const { FACE_EYES } = await import('../src/shared/faceEyes.gen');
  await show({ groups: [group('g', 'a', 'b')] });
  const looks = (testId = 'channel-item-g') => [...q(testId).querySelectorAll('.agent-avatar--pair .agent-face path')].map((el) => Object.entries(FACE_EYES.cat.looks).find(([, [, outline]]) => outline === el.getAttribute('d'))![0]);
  const turns = () => q('channel-item-g').querySelectorAll('.list-row__second [data-state="working"]').length;
  expect(looks()).toEqual(['open', 'open']);
  await have(chat('lead', { channelId: 'g', status: 'working', ...said(5) }));
  // No arc beside a face that is at work itself.
  expect([looks(), turns()]).toEqual([['open', 'open'], 0]);
  await have(chat('helper', { channelId: 'g', agentRef: 'unimux:b', status: 'needsYou', needsYou: true, spawn: { byThreadId: 'lead' }, ...said(6) }));
  // Who waits for the user stands on top of the list.
  expect(looks('need-channel-g')).toEqual(['open', 'wide']);
});

describe('all projects', () => {
  it('has the chats of every project under one agent, those of another project with its name, and an agent of another project with its own', async () => {
    await have(chat('one', said(9)), chat('two', { projectId: 'q', ...said(5) }), chat('doc', { agentRef: 'project:q:docs', projectId: 'q', ...said(3) }));
    await show();
    // Only the project somebody is of was read.
    expect(catalog.mock.calls).toEqual([['q']]);
    await press(row('a'), 'ArrowRight');
    expect([q('thread-item-one').textContent, q('thread-item-two').textContent].map((t) => t!.includes('blog'))).toEqual([false, true]);
    expect(['one', 'two'].map((id) => q(`thread-item-${id}`).querySelector('[data-testid="list-sub-project"]')?.textContent)).toEqual([undefined, 'blog']);
    const docs = q('agent-item-project-q-docs');
    expect(docs.querySelector('[data-testid="list-row-name"]')!.textContent).toBe('docs blog');
    await click(q('thread-item-two'));
    expect([store.getS().activeProjectId, ui.useAgentUi.getState().visibleThreadId]).toEqual(['q', 'two']);
  });

  it('names no project where there is only one', async () => {
    await have(chat('one', said(9)), chat('two', said(5)));
    await show();
    await press(row('a'), 'ArrowRight');
    expect(q('agent-list').textContent).not.toContain('sklep');
    expect(catalog).not.toHaveBeenCalled();
  });

  it('starts a chat with an agent of a project in that project, whatever is open', async () => {
    await have(chat('doc', { agentRef: 'project:q:docs', projectId: 'q', ...said(3) }));
    await show();
    await act(async () => ui.openDraft('project:q:docs', 'p'));
    expect([ui.useAgentUi.getState().draft.projectId, store.getS().activeProjectId]).toEqual(['q', 'q']);
    await act(async () => ui.openDraft('project:gone:x'));
    expect(toastRows().at(-1).text).toBe('Projektu tego agenta nie ma już w unimuxie');
  });
});

describe('the project of a chat', () => {
  const Chat = () => {
    const { draft, visibleThreadId } = ui.useAgentUi();
    return h('div', null, h(header, { thread: threads.getThread(visibleThreadId) ?? null, draft }), h(composer, { threadId: visibleThreadId, draft, onFirstSend: async () => 'x' }));
  };
  /** What stands in grey behind the name in the head, and the button over the field. */
  const told = () => [document.querySelector('.ui-work-head__detail')?.textContent ?? null, q('chat-project')?.textContent ?? null];

  it('is where the agent worked last, and another one is a click away with the text', async () => {
    await have(chat('two', { projectId: 'q', ...said(5) }));
    await show({}, Chat);
    await act(async () => ui.openDraft('unimux:a'));
    expect([q('chat-project').textContent, store.getS().activeProjectId]).toEqual(['blog', 'q']);
    await act(async () => content.changeContent('draft:unimux:a:q', { text: 'Napisz testy' }));
    await click(q('chat-project'));
    await click(q('chat-project-p'));
    expect(ui.useAgentUi.getState().draft).toMatchObject({ agentRef: 'unimux:a', projectId: 'p' });
    expect([store.getS().activeProjectId, content.contentOf('draft:unimux:a:p').text, content.contentOf('draft:unimux:a:q').text]).toEqual(['p', 'Napisz testy', '']);
    pickFolder.mockResolvedValue('C:\\nowy');
    await click(q('chat-project'));
    await click(q('chat-project-open'));
    await settle();
    const { activeProjectId, projects } = store.getS();
    expect([projects.find((p: any) => p.id === activeProjectId).name, ui.useAgentUi.getState().draft.projectId, q('chat-project').textContent]).toEqual(['nowy', activeProjectId, 'nowy']);
  });

  it('is only told in a chat that runs, and for an agent of a project: in the head, with nothing over the field', async () => {
    await have(chat('one', said(9)), chat('doc', { agentRef: 'project:q:docs', projectId: 'q', ...said(3) }));
    await show({}, Chat);
    await act(async () => ui.openThread('one'));
    expect(told()).toEqual(['one · sklep', null]);
    await act(async () => ui.openDraft('project:q:docs'));
    expect(told()).toEqual(['Główny czat · blog', null]);
    await act(async () => ui.openDraft('unimux:a', 'p'));
    expect(told()).toEqual(['Główny czat', 'sklep']);
  });

  it('can be changed for a group until something was said in it', async () => {
    await show({ groups: [group('g', 'a', 'b')] }, Chat);
    await click(q('channel-item-g'));
    await settle();
    expect(ui.useAgentUi.getState().visibleThreadId).toBe('new-p');
    await act(async () => content.changeContent('new-p', { text: 'Zaczynamy' }));
    await click(q('chat-project'));
    await click(q('chat-project-q'));
    await settle();
    expect(saved).toMatchObject([{ id: 'g', projectId: 'q' }]);
    expect(archive).toHaveBeenCalledWith('new-p', true);
    expect([ui.useAgentUi.getState().visibleThreadId, content.contentOf('new-q').text, store.getS().activeProjectId]).toEqual(['new-q', 'Zaczynamy', 'q']);
    expect(told()[1]).toBe('blog');
    await have(chat('new-q', { channelId: 'g', projectId: 'q', ...said(9) }));
    expect(told()).toEqual(['Team g · blog', null]);
  });
});
