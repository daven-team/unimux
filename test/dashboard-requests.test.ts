// @vitest-environment jsdom
// The Dashboard is filled from the page itself (1.3.0): a field and examples that start one chat, the row of what was asked, and "...".
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDashboard, type Card, type Dashboard, type Page } from '../src/shared/dashboard';
import { translate } from '../src/shared/i18n';
import { limitTimeText, RESUME_RESERVE_MS } from '../src/shared/limitReset';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';
import { reachableFrom } from './helpers/modules';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));
const startRequest = vi.fn<(text: string, options: { projectId: string }) => Promise<{ threadId: string }>>();
vi.mock('../src/renderer/src/agent/startRequest', () => ({ startRequest: (text: string, options: { projectId: string }) => startRequest(text, options) }));
const openThread = vi.fn();
vi.mock('../src/renderer/src/agent/agentUi', async (original) => ({ ...await original<object>(), openThread: (id: string) => openThread(id) }));

const get = vi.fn<() => Promise<Dashboard>>();
const pickFolder = vi.fn(async () => null);
const listeners = new Map<string, Set<(value?: unknown) => void>>();
/** What the app does with `set_paused`: its end also takes away the pause that the scripts had in earlier builds. */
const automation = vi.fn(async (_operation: string, { paused }: { paused: boolean }) => {
  store.useStore.setState((st: any) => ({
    s: { ...st.s, automation: { ...st.s.automation, paused }, settings: { ...st.s.settings, ...(paused ? {} : { dashboardScriptsPaused: undefined }) } },
  }));
});
const mc: Record<string, unknown> = {
  automation,
  platform: 'win32', pickFolder,
  dashboard: { get, userChange: async () => ({ ok: true }), refreshNow: async () => ({ ok: false }), scripts: async () => [] },
  chat: { list: async () => threads },
  catalog: { list: async () => [] },
  routines: { list: async () => [] },
  applyStateEdit: () => new Promise(() => undefined),
  loadSnapshot: () => new Promise(() => undefined),
  on: (channel: string, cb: (value?: unknown) => void) => {
    const own = listeners.get(channel) ?? new Set();
    listeners.set(channel, own.add(cb));
    return () => own.delete(cb);
  },
};
let threads: object[] = [];

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let view: any; let ui: any; let store: any; let errors: any; let requests: any; let h: any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  [view, ui, store, errors, requests] = await loadInOrder(load, ['dashboard/DashboardView', 'ui', 'store', 'agent/chatErrors', 'dashboard/dashboardRequests']);
  await load('dashboard/RequestRows');
  await load('dashboard/ScriptsDialog');
  h = (await import('react')).createElement;
}, 60000);

const en = (key: string, params?: Record<string, string>) => translate('en', key as never, params);
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const settle = () => act(async () => { await new Promise((done) => { setTimeout(done, 0); }); });
const click = async (id: string) => { await act(async () => { $(id)!.click(); }); await settle(); };
const field = () => ($('dashboard-add-text')!.matches('textarea') ? $('dashboard-add-text')! : $('dashboard-add-text')!.querySelector('textarea')!) as HTMLTextAreaElement;
const emit = async (channel: string, value?: unknown) => { await act(async () => { for (const cb of listeners.get(channel) ?? []) cb(value); }); await settle(); };
const row = () => document.querySelector<HTMLElement>('.page-request');
const inRow = (part: string) => row()!.querySelector<HTMLElement>(`[data-testid^="dashboard-request-${part}-"]`);
const clickInRow = async (part: string) => { await act(async () => { inRow(part)!.focus(); inRow(part)!.click(); }); await settle(); };
const focused = () => (document.activeElement as HTMLElement).dataset.testid;
const said = () => $('dashboard-status')!.textContent;
const isPaused = (): boolean => store.getS().automation.paused;

const chat = (id: string, more: object = {}) => ({ id, agentRef: 'builtin:claude', projectId: 'p', provider: 'claude', title: id, status: 'working', createdAt: 1, updatedAt: 1, unread: 0, ...more });
const tell = (id: string, more: object = {}) => emit('chat:threads', { upserts: [chat(id, more)], removed: [] });
const by = (threadId: string) => ({ ownerKind: 'thread' as const, ownerId: threadId });
const card = (id: string, more: Partial<Card> = {}): Card => ({ id, ...by('someone'), title: id, request: '', size: 'small', position: 0, body: { kind: 'stat', value: 7 }, updatedAt: 1, ...more });
const page = (id: string, more: Partial<Page> = {}): Page => ({ id, ...by('someone'), title: id, kind: 'markdown', content: 'x', rev: 1, updatedAt: 1, ...more });
let revision = 0;
const has = (part: Partial<Dashboard>): Dashboard => ({ ...emptyDashboard(), revision: ++revision, ...part });
const change = async (part: Partial<Dashboard>) => { get.mockResolvedValue(has(part)); await emit('dashboard:changed', revision); };

let mounted: Mounted | null = null;
async function show(part: Partial<Dashboard> = {}, { settings = {}, hasProject = true, isPaused = false }: { settings?: object; hasProject?: boolean; isPaused?: boolean } = {}) {
  get.mockResolvedValue(has(part));
  store.useStore.setState((st: any) => ({
    s: {
      ...st.s, activeProjectId: hasProject ? 'p' : null, automation: { ...st.s.automation, paused: isPaused },
      projects: hasProject ? [{ id: 'p', name: 'Shop', path: 'C:/shop', color: '#888', tabs: [], activeTabId: null, archive: [] }] : [],
      settings: { ...st.s.settings, language: 'en', dashboardScriptsPaused: undefined, ...settings },
    },
  }));
  mounted = await mount(h('div', null, h(view.default), h(ui.ContextMenuHost), h(ui.ConfirmHost)));
  await settle();
}
let lastThread = 0;
/** Asks with an example; answers the id of the chat, which works. */
async function ask(): Promise<string> {
  const id = `t${++lastThread}`;
  startRequest.mockResolvedValueOnce({ threadId: id });
  await tell(id);
  await click('dashboard-example-1');
  return id;
}

beforeEach(() => {
  startRequest.mockReset().mockResolvedValue({ threadId: 'none' });
  openThread.mockReset();
  pickFolder.mockClear();
  threads = [];
});
afterEach(async () => { await mounted?.unmount(); mounted = null; requests.dashboardRequests.setAll([]); requests.dashboardRequests.setDraft(''); });

const COMMITS = 'Show my commits of the last 14 days on a chart';
const ASKED = [`${COMMITS}\n\nAdd this to the unimux Dashboard as a card or a page.`, { projectId: 'p' }];

describe('the empty Dashboard', () => {
  it('has one field and four examples, and only the pause of the scripts beside them', async () => {
    await show();
    expect($('dashboard-view')!.textContent).toContain('What do you want to keep an eye on?');
    expect([...$('dashboard-view')!.querySelectorAll('button')].map((el) => el.dataset.testid)).toEqual(['dashboard-more', 'dashboard-add-send', ...[1, 2, 3, 4].map((n) => `dashboard-example-${n}`)]);
    expect(await axeViolations($('dashboard-view')!)).toEqual([]);
  });

  it('starts one chat with a click, also when it is pressed twice', async () => {
    await show();
    let answer: (value: { threadId: string }) => void = () => undefined;
    startRequest.mockReturnValue(new Promise((done) => { answer = done; }));
    const example = $('dashboard-example-1')!;
    await act(async () => { example.click(); example.click(); });
    await settle();
    expect(startRequest.mock.calls).toEqual([ASKED]);
    expect(row()!.textContent).toContain('is working on it...');
    expect(row()!.textContent).toContain(COMMITS);
    // The keyboard goes with it.
    expect(document.activeElement).toBe(row());
    await act(async () => { answer({ threadId: 'x' }); });
    expect(openThread).not.toHaveBeenCalled();
  });

  it('sends what is typed with Enter, and puts an example into the field with Shift', async () => {
    await show();
    await act(async () => { $('dashboard-example-1')!.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })); });
    expect(field().value).toBe(COMMITS);
    expect(startRequest).not.toHaveBeenCalled();
    await typeInto(field(), 'Open issues');
    await press(field(), 'Enter');
    await settle();
    expect(startRequest.mock.calls[0][0].split('\n')[0]).toBe('Open issues');
  });

  it('never loses what is typed to an example: every way puts it below', async () => {
    await show();
    const example = $('dashboard-example-1')!;
    for (const event of [new MouseEvent('click', { bubbles: true }), new MouseEvent('click', { bubbles: true, shiftKey: true }), new MouseEvent('contextmenu', { bubbles: true, cancelable: true })]) {
      await typeInto(field(), 'My long own words');
      await act(async () => { example.dispatchEvent(event); });
      expect(field().value).toBe(`My long own words\n\n${COMMITS}`);
    }
    expect(startRequest).not.toHaveBeenCalled();
    // Another example takes the place of the first one.
    await click('dashboard-example-2');
    expect(field().value).toBe('My long own words\n\nShow how many PRs are open, and refresh it every hour');
  });

  it('asks for a folder without a project', async () => {
    await show({}, { hasProject: false });
    expect($('dashboard-add-text')).toBeNull();
    expect($('dashboard-view')!.textContent).toContain(en('Wybierz folder, w którym mają pracować agenci'));
    await click('dashboard-open-folder');
    expect(pickFolder).toHaveBeenCalledTimes(1);
  });

  it('keeps the field while the user writes and a card of another agent comes', async () => {
    await show();
    await typeInto(field(), 'Open iss');
    await change({ cards: [card('a')] });
    expect(field().value).toBe('Open iss');
    await typeInto(field(), '');
    expect($('dashboard-card-a')).not.toBeNull();
  });

  it('loads no code of the chat before something is asked', () => {
    const chatOf = (entry: string) => [...reachableFrom(`src/renderer/src/dashboard/${entry}`, { atStart: true }).modules.keys()]
      .filter((path) => /\/agent\/(agentUi|startRequest|firstSend|chatHost|ChatView|Composer|PageRequestRows)\./.test(path));
    expect(chatOf('RequestRows.tsx')).toContain('src/renderer/src/agent/agentUi.ts');
    expect(chatOf('DashboardView.tsx')).toEqual([]);
  });
});

describe('the row of a request', () => {
  it('goes when its card is there, and says so to a screen reader', async () => {
    await show();
    const id = await ask();
    expect(row()!.dataset.state).toBe('working');
    await change({ cards: [card('other')] });
    expect(row()).not.toBeNull();
    await change({ cards: [card('other'), card('mine', by(id))] });
    expect([row(), $('dashboard-card-mine') !== null, said()]).toEqual([null, true, 'Done: mine']);
    // The script of the card still needs a yes in the chat.
    await tell(id, { status: 'needsYou', needsYou: true });
    expect(row()!.textContent).toContain('Claude Code is waiting for you');
    await tell(id, { status: 'idle' });
    expect(row()).toBeNull();
    await tell(id, { status: 'needsYou', needsYou: true });
    expect(row()).toBeNull();
  });

  it('is not brought back by a card that the user took away again', async () => {
    await show({ cards: [card('a')] });
    await click('dashboard-add');
    const id = await ask();
    await change({ cards: [card('a'), card('mine', by(id))] });
    await change({ cards: [card('a')] });
    expect([row(), said()]).toEqual([null, 'Done: mine']);
    await tell(id, { status: 'needsYou', needsYou: true });
    expect(row()!.textContent).toContain('is waiting for you');
    await tell(id, { status: 'idle' });
    expect([row(), requests.dashboardRequests.getAll()]).toEqual([null, []]);
  });

  it('leads to a page that was made: it has a tab of its own', async () => {
    await show({ cards: [card('a')] });
    await click('dashboard-add');
    const id = await ask();
    expect($('dialog-dashboard-add')).toBeNull();
    await change({ cards: [card('a')], pages: [page('about', by(id))] });
    expect(row()!.textContent).toContain('Done: about');
    // The agent still works: only its end or the user's look at the page ends the row.
    expect(inRow('close')).toBeNull();
    await clickInRow('show');
    expect([row(), $('dashboard-page-about') !== null, focused()]).toEqual([null, true, 'dashboard-tab-about']);
    await tell(id, { status: 'needsYou', needsYou: true });
    expect(row()!.textContent).toContain('Claude Code is waiting for you');
    await tell(id, { status: 'idle' });
    expect(row()).toBeNull();
  });

  it('does not bring back what the user has seen already', async () => {
    await show({ cards: [card('a')] });
    await click('dashboard-add');
    const id = await ask();
    await change({ cards: [card('a')], pages: [page('about', by(id))] });
    await click('dashboard-tab-about');
    await click('dashboard-tab-cards');
    expect(row()).toBeNull();
    // Nor after the page was left and opened again.
    await mounted!.unmount();
    await show({ cards: [card('a')], pages: [page('about', by(id))] });
    expect([row(), requests.dashboardRequests.getAll().length]).toEqual([null, 1]);
    await tell(id, { status: 'idle' });
    expect(row()).toBeNull();
  });

  it('has the way to the chat that asks, and to the answer of one that made no card', async () => {
    await show();
    const id = await ask();
    threads = [chat(id)];
    const button = () => inRow('open')!;
    expect(button().textContent).toBe('Open the chat');
    await tell(id, { status: 'needsYou', needsYou: true });
    expect([button().textContent, said()]).toEqual(['Reply', 'Claude Code is waiting for you']);
    await act(async () => { button().click(); });
    await settle();
    expect(openThread).toHaveBeenCalledWith(id);
    await tell(id, { status: 'idle' });
    expect([row()!.textContent!.includes('The agent answered but added nothing.'), button().textContent]).toEqual([true, 'See the answer']);
    await clickInRow('close');
    expect([row(), $('dashboard-example-1') !== null]).toEqual([null, true]);
    // The empty page is back, and the keyboard is in its field.
    expect(document.activeElement).toBe(field());
  });

  it('tells why the agent failed or stopped', async () => {
    await show();
    const id = await ask();
    await tell(id, { status: 'error', failure: 'auth' });
    expect(row()!.textContent).toContain(en('Wymagane logowanie u dostawcy'));
    await tell(id, { status: 'error', failure: 'limit' });
    expect(row()!.textContent).toContain(en('Osiągnięto limit użycia'));
    await tell(id, { status: 'idle', standstill: 'cut-off' });
    expect(row()!.textContent).toContain(en('Przerwane'));
    await emit('chat:threads', { upserts: [], removed: [id] });
    expect(row()).toBeNull();
  });

  it('says what the list of the chats says: a permission nobody gave in time, a limit with its end, agents that still work', async () => {
    await show();
    const id = await ask();
    await tell(id, { status: 'idle', missed: { text: 'gh pr list', at: 1 }, lastMessage: { from: 'agent', text: 'I could not look.', at: 1 } });
    expect(row()!.textContent).toContain('No approval in time: gh pr list');
    expect([row()!.querySelector<HTMLElement>('[data-testid="state-mark"]')!.dataset.state, inRow('open')!.textContent]).toEqual(['ask', 'Open the chat']);
    const at = new Date();
    at.setHours(14, 20, 0, 0);
    await tell(id, { status: 'idle', standstill: 'limit', resumeAt: at.getTime() + RESUME_RESERVE_MS });
    expect(row()!.textContent).toContain(en('Limit do {time}', { time: limitTimeText(at.getTime(), Date.now(), 'en') }));
    await tell('helper', { spawn: { byThreadId: id } });
    await tell(id, { status: 'idle' });
    expect(row()!.textContent).toContain('Claude Code is working on it...');
    await tell('helper', { status: 'idle', spawn: { byThreadId: id } });
    expect(row()!.textContent).toContain('The agent answered but added nothing.');
  });

  it('is told to a screen reader once, with the name of who works on it', async () => {
    await show();
    const heard: (string | null)[] = [];
    const observer = new MutationObserver(() => heard.push(said()));
    observer.observe($('dashboard-status')!, { childList: true, characterData: true, subtree: true });
    await ask();
    observer.disconnect();
    expect(heard).toEqual(['Claude Code is working on it...']);
  });

  it('hands the keyboard on when it goes: to the new card, to the next row, to the button of the page', async () => {
    await show();
    const first = await ask();
    expect(document.activeElement).toBe(row());
    await change({ cards: [card('mine', by(first))] });
    expect([row(), focused()]).toEqual([null, 'dashboard-card-mine']);
    await tell(first, { status: 'idle' });
    // Two that made nothing.
    for (const _ of [1, 2]) { await click('dashboard-add'); await tell(await ask(), { status: 'idle' }); }
    const second = document.querySelectorAll<HTMLElement>('.page-request')[1];
    await clickInRow('close');
    expect([document.activeElement, row()]).toEqual([second, second]);
    await clickInRow('close');
    expect([row(), focused()]).toEqual([null, 'dashboard-add']);
  });

  it('tells why nothing started, with the way to put it right and another try', async () => {
    await show();
    startRequest.mockRejectedValueOnce(new errors.ChatRequestError({ code: 'signedOut' }));
    await click('dashboard-example-1');
    expect(row()!.textContent).toContain(en('Zaloguj się u dostawcy'));
    expect(row()!.querySelector('[data-testid^="dashboard-request-fix-"]')!.textContent).toBe(en('Zaloguj się'));
    startRequest.mockReturnValueOnce(new Promise(() => undefined));
    await clickInRow('again');
    expect(startRequest.mock.calls).toEqual([ASKED, ASKED]);
    expect(document.activeElement).toBe(row());
  });
});

describe('a Dashboard with cards', () => {
  const refresh = { argv: ['node', 'a.js'], everySeconds: 900, parse: 'auto' as const };

  it('adds with the same field and examples in a dialog', async () => {
    await show({ cards: [card('a')] });
    expect($('dashboard-tab-cards')).toBeNull();
    await click('dashboard-add');
    expect(document.querySelectorAll('[data-testid="dialog-dashboard-add"] [data-testid^="dashboard-example-"]')).toHaveLength(4);
    expect(await axeViolations($('dialog-dashboard-add')!)).toEqual([]);
  });

  it('has the scripts and the pause of everything in "...", and one line while it lasts', async () => {
    await show({ cards: [card('a', { refresh })] });
    expect($('dashboard-paused')).toBeNull();
    await click('dashboard-more');
    expect($('dashboard-pause-all')!.textContent).toBe('Pause all');
    await click('dashboard-pause-all');
    // One pause: the one of the automations and the tasks, and none of its own.
    expect([isPaused(), store.getS().settings.dashboardScriptsPaused]).toEqual([true, undefined]);
    expect($('dashboard-paused')!.textContent).toBe('Automations are paused.Resume');
    expect([said(), focused()]).toEqual(['Automations are paused.', 'dashboard-resume']);
    await click('dashboard-resume');
    expect([isPaused(), $('dashboard-paused'), said(), focused()]).toEqual([false, null, 'Automations are running again.', 'dashboard-more']);
    await click('dashboard-more');
    await click('dashboard-scripts');
    await vi.waitFor(() => expect($('dialog-dashboard-scripts')).not.toBeNull(), { timeout: 20_000 });
  });

  it('says that everything is paused with nothing on it too, and without a project', async () => {
    for (const how of [{}, { hasProject: false }]) {
      await show({}, { isPaused: true, ...how });
      expect($('dashboard-view')!.dataset.pageState).toBe('hasProject' in how ? 'noProject' : 'empty');
      expect($('dashboard-more'), 'the line has the way back').toBeNull();
      await click('dashboard-resume');
      expect([isPaused(), $('dashboard-paused')]).toEqual([false, null]);
      await mounted!.unmount();
    }
  });

  it('ends the pause that the scripts had of their own in an earlier build', async () => {
    await show({ cards: [card('a')] }, { settings: { dashboardScriptsPaused: true } });
    expect($('dashboard-paused')!.textContent).toContain('Automations are paused.');
    await click('dashboard-resume');
    expect([store.getS().settings.dashboardScriptsPaused, $('dashboard-paused')]).toEqual([undefined, null]);
  });

  it('keeps the line when the pause could not be ended', async () => {
    await show({}, { isPaused: true });
    automation.mockRejectedValueOnce(new Error('Nie udało się zapisać danych.'));
    await click('dashboard-resume');
    expect([isPaused(), $('dashboard-paused') !== null, said()]).toEqual([true, true, '']);
  });

  it('can be paused and resumed while the Dashboard cannot be read', async () => {
    await show({}, { isPaused: true });
    await mounted!.unmount();
    get.mockRejectedValue(new Error('no'));
    mounted = await mount(h('div', null, h(view.default), h(ui.ContextMenuHost)));
    await settle();
    expect($('dashboard-view')!.dataset.pageState).toBe('error');
    await click('dashboard-resume');
    expect([isPaused(), $('dashboard-paused'), said(), focused()]).toEqual([false, null, 'Automations are running again.', 'dashboard-more']);
    await click('dashboard-more');
    await click('dashboard-pause-all');
    expect([isPaused(), $('dashboard-paused') !== null]).toEqual([true, true]);
  });

  it('offers nothing new while it is read-only', async () => {
    await show({ cards: [card('a')], readOnly: true, readOnlyCause: 'newerVersion' });
    expect($('dashboard-add')).toBeNull();
    await mounted!.unmount();
    await show({ readOnly: true, readOnlyCause: 'newerVersion' });
    expect([$('dashboard-add-text'), $('dashboard-example-1')]).toEqual([null, null]);
    expect($('dashboard-view')!.textContent).toContain(en('Pulpit jest pusty'));
  });
});
