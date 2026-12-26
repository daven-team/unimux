// @vitest-environment jsdom
// The Dashboard is filled from the page itself (1.3.0): a field and examples that start one chat, the row of what was asked, and "...".
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDashboard, type Card, type Dashboard, type Page } from '../src/shared/dashboard';
import { translate } from '../src/shared/i18n';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';
import { reachableFrom } from './helpers/modules';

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
const mc: Record<string, unknown> = {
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
  [view, ui, store, errors, requests] = await Promise.all([load('dashboard/DashboardView'), load('ui'), load('store'), load('agent/chatErrors'), load('dashboard/dashboardRequests')]);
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
const said = () => $('dashboard-status')!.textContent;

const chat = (id: string, more: object = {}) => ({ id, agentRef: 'builtin:claude', projectId: 'p', provider: 'claude', title: id, status: 'working', createdAt: 1, updatedAt: 1, unread: 0, ...more });
const tell = (id: string, more: object = {}) => emit('chat:threads', { upserts: [chat(id, more)], removed: [] });
const by = (threadId: string) => ({ ownerKind: 'thread' as const, ownerId: threadId });
const card = (id: string, more: Partial<Card> = {}): Card => ({ id, ...by('someone'), title: id, request: '', size: 'small', position: 0, body: { kind: 'stat', value: 7 }, updatedAt: 1, ...more });
const page = (id: string, more: Partial<Page> = {}): Page => ({ id, ...by('someone'), title: id, kind: 'markdown', content: 'x', rev: 1, updatedAt: 1, ...more });
let revision = 0;
const has = (part: Partial<Dashboard>): Dashboard => ({ ...emptyDashboard(), revision: ++revision, ...part });
const change = async (part: Partial<Dashboard>) => { get.mockResolvedValue(has(part)); await emit('dashboard:changed', revision); };

let mounted: Mounted | null = null;
async function show(part: Partial<Dashboard> = {}, { settings = {}, hasProject = true }: { settings?: object; hasProject?: boolean } = {}) {
  get.mockResolvedValue(has(part));
  store.useStore.setState((st: any) => ({
    s: {
      ...st.s, activeProjectId: hasProject ? 'p' : null,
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
  it('has one field and four examples, and nothing else to press', async () => {
    await show();
    expect($('dashboard-view')!.textContent).toContain('What do you want to keep an eye on?');
    expect([...$('dashboard-view')!.querySelectorAll('button')].map((el) => el.dataset.testid)).toEqual(['dashboard-add-send', ...[1, 2, 3, 4].map((n) => `dashboard-example-${n}`)]);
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
    expect(row()!.textContent).toContain('is making the card...');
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

  it('asks for a folder without a project', async () => {
    await show({}, { hasProject: false });
    expect($('dashboard-add-text')).toBeNull();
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

  it('leads to a page that was made: it has a tab of its own', async () => {
    await show({ cards: [card('a')] });
    await click('dashboard-add');
    const id = await ask();
    expect($('dialog-dashboard-add')).toBeNull();
    await change({ cards: [card('a')], pages: [page('about', by(id))] });
    expect(row()!.textContent).toContain('Done: about');
    await act(async () => { row()!.querySelector<HTMLElement>('[data-testid^="dashboard-request-show-"]')!.click(); });
    expect([row(), $('dashboard-page-about') !== null]).toEqual([null, true]);
  });

  it('does not bring back what the user has seen already', async () => {
    await show({ cards: [card('a')] });
    await click('dashboard-add');
    const id = await ask();
    await change({ cards: [card('a')], pages: [page('about', by(id))] });
    await click('dashboard-tab-about');
    await click('dashboard-tab-cards');
    expect(row()).toBeNull();
    await tell(id, { status: 'idle' });
    expect(row()).toBeNull();
  });

  it('has the way to the chat that asks, and to the answer of one that made no card', async () => {
    await show();
    const id = await ask();
    threads = [chat(id)];
    const button = () => row()!.querySelector<HTMLElement>('[data-testid^="dashboard-request-open-"]')!;
    expect(button().textContent).toBe('Open the chat');
    await tell(id, { status: 'needsYou', needsYou: true });
    expect([button().textContent, said()]).toEqual(['Answer', 'Claude Code is waiting for you']);
    await act(async () => { button().click(); });
    await settle();
    expect(openThread).toHaveBeenCalledWith(id);
    await tell(id, { status: 'idle' });
    expect([row()!.textContent!.includes('The agent answered without a card.'), button().textContent]).toEqual([true, 'See the answer']);
    await act(async () => { row()!.querySelector<HTMLElement>('[data-testid^="dashboard-request-close-"]')!.click(); });
    expect([row(), $('dashboard-example-1') !== null]).toEqual([null, true]);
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

  it('tells why nothing started, with the way to put it right and another try', async () => {
    await show();
    startRequest.mockRejectedValueOnce(new errors.ChatRequestError({ code: 'signedOut' }));
    await click('dashboard-example-1');
    expect(row()!.textContent).toContain(en('Zaloguj się u dostawcy'));
    expect(row()!.querySelector('[data-testid^="dashboard-request-fix-"]')!.textContent).toBe(en('Zaloguj się'));
    await act(async () => { row()!.querySelector<HTMLElement>('[data-testid^="dashboard-request-again-"]')!.click(); });
    await settle();
    expect(startRequest.mock.calls).toEqual([ASKED, ASKED]);
  });
});

describe('a Dashboard with cards', () => {
  const refresh = { argv: ['node', 'a.js'], everySeconds: 900, parse: 'auto' as const };

  it('adds with the same field and examples in a dialog, and has no "..." without scripts', async () => {
    await show({ cards: [card('a')] });
    expect([$('dashboard-more'), $('dashboard-tab-cards')]).toEqual([null, null]);
    await click('dashboard-add');
    expect(document.querySelectorAll('[data-testid="dialog-dashboard-add"] [data-testid^="dashboard-example-"]')).toHaveLength(4);
    expect(await axeViolations($('dialog-dashboard-add')!)).toEqual([]);
  });

  it('has the scripts and their pause in "...", and one line while they are paused', async () => {
    await show({ cards: [card('a', { refresh })] });
    expect($('dashboard-paused')).toBeNull();
    await click('dashboard-more');
    await click('dashboard-pause-all');
    expect(store.getS().settings.dashboardScriptsPaused).toBe(true);
    expect($('dashboard-paused')!.textContent).toContain('The refresh of the cards and the scripts of automations are paused.');
    expect(said()).toContain('are paused.');
    await act(async () => { $('dashboard-resume')!.focus(); });
    await click('dashboard-resume');
    expect([store.getS().settings.dashboardScriptsPaused, $('dashboard-paused'), said()]).toEqual([undefined, null, 'The cards refresh again.']);
    expect($('dashboard-view')!.contains(document.activeElement)).toBe(true);
    await click('dashboard-more');
    await click('dashboard-scripts');
    await vi.waitFor(() => expect($('dialog-dashboard-scripts')).not.toBeNull(), { timeout: 20_000 });
  });

  it('can be resumed without cards too: the pause also holds the scripts of the automations', async () => {
    await show({}, { settings: { dashboardScriptsPaused: true } });
    await click('dashboard-more');
    expect([$('dashboard-scripts'), $('dashboard-pause-all')]).toEqual([null, null]);
    await click('dashboard-resume-all');
    expect(store.getS().settings.dashboardScriptsPaused).toBeUndefined();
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
