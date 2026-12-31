// @vitest-environment jsdom
// The page of the automations: its tasks with a clock, the first one that turns them on, and the form of a task in the right panel (1.3.1).
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEntry } from '../src/shared/catalog';
import { translate } from '../src/shared/i18n';
import type { CalendarEntry, HookAnswer, Routine, RoutineRun, RoutineView, Wait } from '../src/shared/routines';
import type { Workflow, WorkflowRunState } from '../src/shared/workflows';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));

type Answer = { ok: boolean; error?: string; routine?: Routine };
const routines = {
  list: vi.fn<() => Promise<RoutineView[]>>(),
  save: vi.fn<(routine: Routine) => Promise<Answer>>(),
  remove: vi.fn<(id: string) => Promise<Answer>>(),
  runNow: vi.fn<(id: string) => Promise<Answer>>(),
  history: vi.fn<(id: string) => Promise<RoutineRun[]>>(),
  calendar: vi.fn<(from: number, to: number) => Promise<CalendarEntry[]>>(),
  hook: vi.fn<(id: string, renew?: boolean) => Promise<HookAnswer>>(),
};
const workflows = {
  list: vi.fn<() => Promise<Workflow[]>>(),
  runs: vi.fn<() => Promise<WorkflowRunState[]>>(),
  save: vi.fn<(workflow: Workflow) => Promise<Answer>>(),
};
const listeners = new Map<string, Set<(value?: unknown) => void>>();
const automation = vi.fn<(operation: string, input: object) => Promise<unknown>>();
const entry = (agentRef: string, more: object = {}): AgentEntry =>
  ({ agentRef, scope: 'builtin', editable: false, def: { name: agentRef.split(':')[1] }, ...more }) as unknown as AgentEntry;
const agents = [
  entry('builtin:claude'),
  entry('builtin:codex', { def: { name: 'codex', unimux: { provider: 'codex' } } }),
  entry('builtin:antigravity', { def: { name: 'antigravity', unimux: { provider: 'antigravity' } } }),
];
let threads: object[] = [];
const waits = vi.fn<() => Promise<Wait[]>>();
const startRequest = vi.fn<(text: string, options: { projectId: string }) => Promise<{ threadId: string }>>();
vi.mock('../src/renderer/src/agent/startRequest', () => ({ startRequest: (text: string, options: { projectId: string }) => startRequest(text, options) }));
const mc: Record<string, unknown> = {
  platform: 'win32',
  routines,
  workflows,
  waits: { list: () => waits(), close: async () => ({ ok: true }) },
  chat: { list: async () => threads },
  catalog: { list: async () => agents },
  applyStateEdit: () => new Promise(() => undefined),
  loadSnapshot: () => new Promise(() => undefined),
  providers: { list: async () => [], models: async () => ({ models: [] }), refresh: async () => [] },
  clipboardWrite: vi.fn(),
  automation: (operation: string, input: object) => automation(operation, input),
  on: (channel: string, cb: (value?: unknown) => void) => {
    const set = listeners.get(channel) ?? new Set();
    listeners.set(channel, set.add(cb));
    return () => set.delete(cb);
  },
};

const flow = (id: string, more: Partial<Workflow> = {}): Workflow =>
  ({ id, name: id, projectId: 'p', version: 1, steps: [], trigger: 'manual', inputs: [], updatedAt: 1, ...more });
const HOUR = 3_600_000;
/** What watches a size; the tests tell them of a new one. */
const resizes = new Set<(all: unknown[]) => void>();
const view = (id: string, more: Partial<RoutineView> = {}): RoutineView => ({
  id, name: id, enabled: true, target: { kind: 'agent', agentRef: 'builtin:claude', projectId: 'p' }, prompt: 'Check the build.',
  schedule: { kind: 'daily', time: '09:00' }, timezone: 'local', missedPolicy: 'skip', limitPolicy: 'waitForReset', quiet: false, maxRunsPerDay: 24,
  createdAt: 1, updatedAt: 1, nextRuns: [], lastRun: null, ...more,
});
const en = (key: string, params?: Record<string, string | number>) => translate('en', key as never, params);

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let page: any; let ui: any; let store: any; let toasts: any; let h: any; let panel: any; let panelStore: any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  Element.prototype.scrollIntoView = () => {};
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  vi.stubGlobal('ResizeObserver', class { constructor(private readonly tell: (all: unknown[]) => void) {} observe() { resizes.add(this.tell); this.tell([]); } unobserve() {} disconnect() { resizes.delete(this.tell); } });
  [page, ui, store, toasts, panel, panelStore] = await loadInOrder(load, ['routines/AutomationsPage', 'ui', 'store', 'ui/Toast', 'shell/RightPanel', 'shell/rightPanelStore']);
  h = (await import('react')).createElement;
}, 60000);

let mounted: Mounted | null = null;
beforeEach(() => {
  routines.list.mockReset().mockResolvedValue([]);
  routines.history.mockReset().mockResolvedValue([]);
  routines.calendar.mockReset().mockResolvedValue([]);
  routines.hook.mockReset().mockResolvedValue({ ok: true, url: 'http://127.0.0.1:47615/run/r', command: 'unimux --run r', token: 'secret-token', port: 47615 });
  localStorage.clear();
  store.setUi({ railView: 'workflows' });
  workflows.list.mockReset().mockResolvedValue([]);
  workflows.runs.mockReset().mockResolvedValue([]);
  workflows.save.mockReset().mockResolvedValue({ ok: true });
  waits.mockReset().mockResolvedValue([]);
  startRequest.mockReset().mockResolvedValue({ threadId: 't9' });
  threads = [];
  automation.mockReset().mockImplementation(async (_operation, input) => { setHeld((input as { paused: boolean }).paused); });
  setHeld(false);
  for (const call of [routines.save, routines.remove, routines.runNow]) call.mockReset().mockResolvedValue({ ok: true });
});
afterEach(async () => { await mounted?.unmount(); mounted = null; toasts.clearToasts(); });

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const click = (id: string) => act(async () => { $(id)!.click(); });
const field = (id: string) => ($(id)!.matches('input, textarea') ? $(id)! : $(id)!.querySelector('input, textarea')!) as HTMLInputElement;
const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });

const emit = async (channel: string, value?: unknown) => { await act(async () => { for (const cb of listeners.get(channel) ?? []) cb(value); }); await settle(); };
const requests = () => [...document.querySelectorAll<HTMLElement>('.page-request')].map((el) => el.querySelector('.page-request__words')!.textContent);
const said = () => $('automations-status')!.textContent;
const setHeld = (paused: boolean): void => { store.useStore.setState((st: any) => ({ s: { ...st.s, automation: { ...st.s.automation, paused } } })); };
const setPaused = (paused: boolean) => act(async () => { setHeld(paused); });
const isHeld = (): boolean => store.getS().automation.paused;

/** The pages of the rail need the feature. */
async function enableAgentMode() {
  mc.features = async () => ({ agentMode: true });
  await (await import(/* @vite-ignore */ `${base}features`)).loadFeatures();
}

async function show(list: RoutineView[], settings: object = { routinesEnabled: true }, hasOther = false) {
  routines.list.mockResolvedValue(list);
  store.useStore.setState((st: any) => ({
    s: {
      ...st.s,
      activeProjectId: 'p',
      projects: [{ id: 'p', name: 'Shop', path: 'C:/shop', color: '#888', tabs: [], activeTabId: null, archive: [] }, ...(hasOther ? [{ id: 'q', name: 'Site', path: 'C:/site', color: '#888', tabs: [], activeTabId: null, archive: [] }] : [])],
      profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888' }, { id: 'c1', name: 'Claude CLI', cli: 'claude', args: '', color: '#888' }],
      settings: { ...st.s.settings, language: 'en', routinesEnabled: undefined, ...settings },
    },
  }));
  mounted = await mount(h('div', null, h(page.AutomationsPage), h(panel.RightPanel), h(ui.ContextMenuHost), h(ui.ConfirmHost)));
  await settle();
}
const WAKES = 'unimux will start the agent by itself while it is running. This uses your subscription.';
const isOn = () => store.getS().settings.routinesEnabled === true;
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-testid^="routine-row-"], [data-testid^="workflow-row-"]')].map((el) => el.dataset.testid!.replace(/^(routine|workflow)-row-/, ''));
/** The form of a new task, from the menu of the page. */
async function openTask() {
  await click('automation-new');
  await vi.waitFor(() => expect($('automation-new-task')).not.toBeNull(), { timeout: 20_000 });
  await click('automation-new-task');
  // The panel gives the keyboard to its form a few frames later.
  await vi.waitFor(() => expect($('dialog-routine')!.contains(document.activeElement)).toBe(true));
}
const more = () => click('routine-more');
const asked = () => store.getUi().dialog;
const answer = async (value: string) => { await act(async () => asked().onChoose(value || null)); await settle(); };
/** Chooses an option of a `Select` as the user does. */
async function choose(id: string, value: string) {
  await click(id);
  await click(`select-option-${value}`);
}

describe('page of the automations', () => {
  it('offers one field with three examples while there is nothing, and the other ways in its plus', async () => {
    await show([], {});
    const page = $('automations-page')!;
    expect(page.dataset.pageState).toBe('empty');
    expect(page.querySelector('h1')!.textContent).toBe('Automations');
    expect($('automation-art')!.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(document.querySelectorAll('[data-testid^="automation-example-"]')).toHaveLength(3);
    expect(page.textContent).not.toContain(en('Ustaw porę samodzielnie'));
    expect(await axeViolations(mounted!.container)).toEqual([]);
    await click('automation-new');
    // The ready flows load with the menu.
    await vi.waitFor(() => expect($('automation-new-steps')).not.toBeNull(), { timeout: 20_000 });
    expect($('automation-new-ask')).toBeNull();
    expect([...document.querySelectorAll('[data-testid^="automation-new-"]')]).toHaveLength(5);
    await click('automation-new-steps');
    expect($('flow-page')).not.toBeNull();
  });

  it('asks for a folder without a project', async () => {
    store.useStore.setState((st: any) => ({ s: { ...st.s, activeProjectId: null, projects: [] } }));
    mounted = await mount(h(page.AutomationsPage));
    await settle();
    expect($('automations-page')!.dataset.pageState).toBe('noProject');
    expect($('automations-open-folder')).not.toBeNull();
    expect($('automation-ask')).toBeNull();
  });

  it('sends a request in the background once and shows it until its automation is there', async () => {
    let answer: (value: { threadId: string }) => void = () => undefined;
    startRequest.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await show([], {});
    await typeInto(field('automation-ask'), 'Sum up my day');
    await click('automation-ask-send');
    await settle();
    expect(startRequest.mock.calls).toEqual([['Make an automation in unimux: Sum up my day', { projectId: 'p' }]]);
    expect(document.querySelector('[data-testid^="automation-request-"]')!.textContent).toContain('is putting the automation together...');
    await act(async () => answer({ threadId: 't9' }));
    routines.list.mockResolvedValue([view('made')]);
    await act(async () => { for (const cb of listeners.get('routines:changed') ?? []) cb(); });
    await settle();
    expect(rows()).toEqual(['made']);
    expect(document.querySelector('[data-testid^="automation-request-"]')).toBeNull();
    // What the agent made woke nothing by itself.
    expect(isOn()).toBe(false);
  });

  it('takes the keyboard from the row of a request to its automation, and an example goes below what is typed', async () => {
    startRequest.mockResolvedValue({ threadId: 't8' });
    await show([], {});
    await typeInto(field('automation-ask'), 'Sum up my day');
    await click('automation-example-0');
    expect(field('automation-ask').value).toBe('Sum up my day\n\nEvery morning, sum up yesterday’s changes');
    expect(startRequest).not.toHaveBeenCalled();
    const thread = { id: 't8', agentRef: 'builtin:claude', projectId: 'p', provider: 'claude', title: 't8', status: 'working', createdAt: 1, updatedAt: 1, unread: 0 };
    threads = [thread];
    await act(async () => { for (const cb of listeners.get('chat:threads') ?? []) cb({ upserts: [thread], removed: [] }); });
    await click('automation-ask-send');
    await settle();
    expect(document.activeElement).toBe(document.querySelector('.page-request'));
    routines.list.mockResolvedValue([view('made')]);
    await act(async () => { for (const cb of listeners.get('routines:changed') ?? []) cb({ id: 'made', threadId: 't8' }); });
    await settle();
    expect([document.querySelector('.page-request'), document.activeElement]).toEqual([null, $('routine-open-made')]);
  });

  it('tells why no agent started, and tries again', async () => {
    startRequest.mockRejectedValueOnce(new Error('offline'));
    await show([], {});
    await click('automation-example-0');
    await settle();
    const again = document.querySelector<HTMLElement>('[data-testid^="automation-request-again-"]')!;
    await act(async () => again.click());
    await settle();
    expect(startRequest).toHaveBeenCalledTimes(2);
    expect(startRequest.mock.calls[1]).toEqual(startRequest.mock.calls[0]);
  });

  it('shows both kinds in one list: what waits first, then this project, then the others by name', async () => {
    const run = { runId: 'run1', workflowId: 'ask', projectId: 'q', workflowVersion: 1, status: 'waitingApproval', currentStep: 's', startedAt: Date.now(), steps: [{ id: 's', kind: 'approval', title: '', text: 'Go on?' }], log: [], vars: {}, threadIds: {} } as unknown as WorkflowRunState;
    workflows.list.mockResolvedValue([flow('mine'), flow('ask', { projectId: 'q' })]);
    workflows.runs.mockResolvedValue([run]);
    const lastRun: RoutineRun = { id: 'x', routineId: 'busy', dueAt: Date.now() - 1000, status: 'completed' };
    await show([
      view('daily', { lastRun }),
      view('gone', { target: { kind: 'cell', projectId: 'gone', profileId: 'c1', cellMode: 'reuse' } }),
      view('paused', { enabled: false, target: { kind: 'agent', agentRef: 'builtin:claude', projectId: 'q' } }),
    ], { routinesEnabled: true }, true);
    expect(rows()).toEqual(['ask', 'daily', 'mine', 'paused', 'gone']);
    expect([...document.querySelectorAll('.automation-group__title')].map((el) => el.textContent)).toEqual(['Site', en('Usunięty projekt')]);
    // The question is there without a click; the row of another project says which one.
    expect($('workflow-open-ask')!.getAttribute('aria-expanded')).toBe('true');
    expect($('workflow-approve-run1-s')).not.toBeNull();
    // The one filled button of the page.
    expect([...document.querySelectorAll('.ui-button--primary')]).toEqual([$('workflow-approve-run1-s')]);
    expect($('automation-new')).not.toBeNull();
    expect($('workflow-open-ask')!.textContent).toContain('Site');
    expect($('routine-open-daily')!.textContent).toContain('Every day at 09:00');
    expect($('routine-status-daily')!.textContent).toContain(en('Gotowe'));
    expect($('routine-row-paused')!.textContent).toContain(en('Wstrzymane'));
    expect($('routine-row-gone')!.textContent).toContain('Claude CLI');
    expect(await axeViolations(mounted!.container)).toEqual([]);
    // After the answer the row stays where it was, open.
    workflows.runs.mockResolvedValue([{ ...run, status: 'completed' }]);
    await act(async () => { for (const cb of listeners.get('workflows:run') ?? []) cb(); });
    await settle();
    expect(rows()[0]).toBe('ask');
    expect($('workflow-open-ask')!.getAttribute('aria-expanded')).toBe('true');
    expect($('automation-new')!.className).toContain('ui-button--primary');
  });

  it('has the agents that wait for an event only when there is one', async () => {
    await show([view('r')]);
    expect($('waits-list')).toBeNull();
    await mounted!.unmount();
    waits.mockResolvedValue([{ id: 'w', name: 'deploy', status: 'open', projectId: 'p', createdAt: 0, timeoutAt: Date.now() + HOUR, owner: { kind: 'cell', cellId: 'gone' } }]);
    await show([]);
    expect($('automations-page')!.dataset.pageState).toBe('ready');
    expect($('wait-row-w')).not.toBeNull();
  });

  it('opens on the routine of a clicked notification', async () => {
    const { openNotice } = await import(/* @vite-ignore */ `${base}openNotice`);
    const { forgetWanted } = await import(/* @vite-ignore */ `${base}routines/openRuns`);
    await enableAgentMode();
    openNotice({ kind: 'routine', routineId: 'b' });
    expect(store.getUi().railView).toBe('workflows');
    await show([view('a'), view('b')]);
    expect($('routine-history-b')).not.toBeNull();
    expect($('routine-history-a')).toBeNull();
    expect(document.activeElement).toBe($('routine-open-b'));
    // It was brought up once: the user may close it.
    await click('routine-open-b');
    expect($('routine-history-b')).toBeNull();
    await act(async () => { openNotice({ kind: 'routine', routineId: 'gone' });
      openNotice({ kind: 'thread', threadId: 'gone' }); });
    await settle();
    expect(toasts.toastRows().map(({ text }: any) => text).sort()).toEqual(['This automation no longer exists.', 'This chat no longer exists.']);
    forgetWanted();
  });

  it('opens a new task with the agent it was asked for, in its project, and waits for no list', async () => {
    const { openRoutineEditor } = await import(/* @vite-ignore */ `${base}routines/openRuns`);
    await enableAgentMode();
    openRoutineEditor({ agentRef: 'builtin:codex' });
    await show([], undefined, true);
    expect($('dialog-routine')).not.toBeNull();
    await typeInto(field('routine-prompt') as HTMLInputElement, 'Check the build.');
    await click('routine-save');
    await settle();
    expect(routines.save).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Check the build.', target: { kind: 'agent', agentRef: 'builtin:codex', projectId: 'p' } }));
    // An agent of a project works there alone, whichever project is in front.
    await act(async () => openRoutineEditor({ agentRef: 'project:q:qa' }));
    await settle();
    expect($('routine-project')!.textContent).toContain('Site');
  });

  it('names the agent of a routine as the user knows it, also in another project, and follows its file', async () => {
    const list = vi.spyOn(mc.catalog as { list: (id?: string) => Promise<AgentEntry[]> }, 'list');
    const own = (agentRef: string, displayName: string) => entry(agentRef, { scope: agentRef.split(':')[0], problems: [], editable: true, def: { name: 'x', unimux: { displayName } } });
    let fast = 'Reviewer';
    list.mockImplementation(async (id) => [...agents, own('unimux:rev-fast', fast), own('unimux:rev-slow', 'Reviewer'), ...(id === 'q' ? [own('project:q:qa', 'QA friend')] : [])]);
    const of = (id: string, agentRef: string) => view(id, { target: { kind: 'agent', agentRef, projectId: 'p' } });
    try {
      await show([of('a', 'unimux:rev-fast'), of('b', 'project:q:qa'), of('c', 'builtin:codex'), of('d', 'user:gone')]);
      const row = (id: string) => $(`routine-row-${id}`)!.textContent;
      expect(row('a')).toContain('Reviewer (rev-fast, unimux)');
      expect(row('b')).toContain('QA friend');
      expect(row('c')).toContain('Codex');
      expect(row('d')).toContain('gone (unavailable)');
      fast = 'Quick one';
      await act(async () => { for (const cb of listeners.get('catalog:changed') ?? []) cb(); });
      expect(row('a')).toContain('Quick one');
      await openTask();
      await click('routine-agent');
      expect($('select-option-unimux:rev-slow')!.textContent).toBe('Reviewer');
    } finally {
      list.mockRestore();
    }
  });

  it('pauses a routine, runs it, and tells why it could not', async () => {
    await show([view('r')]);
    await click('routine-menu-r');
    await click('routine-menu-pause');
    const saved = routines.save.mock.calls[0][0];
    expect(saved).toMatchObject({ id: 'r', enabled: false });
    expect(saved).not.toHaveProperty('nextRuns');
    expect(saved).not.toHaveProperty('lastRun');
    routines.runNow.mockResolvedValue({ ok: false, error: 'Automatyzacja jest wstrzymana.' });
    await click('routine-open-r');
    await click('routine-run-r');
    expect(routines.runNow).toHaveBeenCalledWith('r');
    expect(toasts.toastRows().at(-1).text).toBe('Automations are paused.');
  });

  it('copies a routine as one that is off, and deletes it after a question', async () => {
    await show([view('r')]);
    await click('routine-menu-r');
    await click('routine-menu-duplicate');
    expect(routines.save).toHaveBeenCalledWith(expect.objectContaining({ id: '', name: 'r (2)', enabled: false }));
    await click('routine-menu-r');
    await click('routine-menu-remove');
    expect(routines.remove).not.toHaveBeenCalled();
    await click('confirm-ok');
    await settle();
    expect(routines.remove).toHaveBeenCalledWith('r');
  });

  it('shows the last runs first and follows their changes', async () => {
    const run = (id: string, more: Partial<RoutineRun> = {}): RoutineRun => ({ id, routineId: 'r', dueAt: Date.now(), status: 'completed', ...more });
    routines.history.mockResolvedValue([run('old'), run('new', { status: 'waitingForReset', resumeAt: Date.now() + HOUR, threadId: 't' })]);
    await show([view('r')]);
    await click('routine-open-r');
    await settle();
    const ids = () => [...document.querySelectorAll<HTMLElement>('[data-testid^="routine-history-run-"]')].map((el) => el.dataset.testid!.slice('routine-history-run-'.length));
    expect(ids()).toEqual(['new', 'old']);
    expect($('routine-history-run-new')!.textContent).toMatch(/Limit until /);
    expect($('routine-history-thread-new')).not.toBeNull();
    expect($('routine-history-thread-old')).toBeNull();
    routines.history.mockResolvedValue([]);
    await act(async () => { for (const cb of listeners.get('routines:changed') ?? []) cb(); });
    expect(ids()).toEqual([]);
    expect(await axeViolations(mounted!.container)).toEqual([]);
  });

  it('says what a prompt waits for in its cell', async () => {
    routines.history.mockResolvedValue([{ id: 'new', routineId: 'r', dueAt: 1, status: 'queued', cellId: 'k' }]);
    await show([view('r')]);
    const cell = { id: 'k', profileId: 'c1', promptQueue: { items: [{ id: 'new', text: 'Go.', auto: true }], paused: 'question' } };
    await act(async () => store.useStore.setState((st: any) => ({
      s: { ...st.s, projects: [{ ...st.s.projects[0], tabs: [{ id: 't', name: 'T', layout: { cols: 1, rows: 1 }, cells: [cell] }] }] },
    })));
    await click('routine-open-r');
    await settle();
    expect($('routine-history-run-new')!.textContent).toContain('The queue of the cell is paused: the agent asked a question.');
  });
});

describe('requests to an agent', () => {
  const chat = (id: string) => ({ id, agentRef: 'builtin:claude', projectId: 'p', provider: 'claude', title: id, status: 'working', createdAt: 1, updatedAt: 1, unread: 0 });
  const ask = async (text: string, threadId: string) => {
    threads.push(chat(threadId));
    await emit('chat:threads', { upserts: [chat(threadId)], removed: [] });
    startRequest.mockResolvedValueOnce({ threadId });
    await typeInto(field('automation-ask'), text);
    await click('automation-ask-send');
    await settle();
  };

  it('takes away the one whose own chat made an automation', async () => {
    await show([], {});
    await ask('First', 't1');
    await click('automation-new');
    await vi.waitFor(() => expect($('automation-new-ask')).not.toBeNull(), { timeout: 20_000 });
    await click('automation-new-ask');
    await ask('Second', 't2');
    expect(requests()).toEqual(['First', 'Second']);
    // One that nobody asked for here.
    routines.list.mockResolvedValue([view('other', { projectId: 'q' } as object)]);
    await emit('routines:changed');
    expect(requests()).toEqual(['First', 'Second']);
    // The second chat is done first.
    routines.list.mockResolvedValue([view('other'), view('b')]);
    await emit('routines:changed', { id: 'b', threadId: 't2' });
    expect(requests()).toEqual(['First']);
    routines.list.mockResolvedValue([view('other'), view('b'), view('a')]);
    await emit('routines:changed', { id: 'a', threadId: 't1' });
    expect(requests()).toEqual([]);
  });

  it('moves the keyboard from the empty page to the row of the request, and tells what it does', async () => {
    await show([], {});
    field('automation-ask').focus();
    await ask('Third', 't3');
    expect(document.activeElement).toBe(document.querySelector('.page-request'));
    expect(said()).toContain('is putting the automation together...');
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);
    await emit('chat:threads', { upserts: [{ ...chat('t3'), status: 'idle' }], removed: [] });
    expect(said()).toBe('No automation was made.');
    await emit('chat:threads', { upserts: [], removed: ['t3'] });
    expect(requests()).toEqual([]);
  });

  it('keeps what is typed when something comes, when its dialog closes and when the page does', async () => {
    await show([], {});
    await typeInto(field('automation-ask'), 'Every morning, look at');
    field('automation-ask').focus();
    waits.mockResolvedValue([{ id: 'w', name: 'deploy', status: 'open', projectId: 'p', createdAt: 0, timeoutAt: Date.now() + HOUR, owner: { kind: 'cell', cellId: 'gone' } }]);
    await emit('waits:changed');
    expect(document.activeElement).toBe(field('automation-ask'));
    expect(field('automation-ask').value).toBe('Every morning, look at');
    await mounted!.unmount();
    await show([view('r')]);
    expect($('automation-ask')).toBeNull();
    for (const words of ['Every morning, look at', 'Every morning, look at my mail']) {
      await click('automation-new');
      await vi.waitFor(() => expect($('automation-new-ask')).not.toBeNull(), { timeout: 20_000 });
      await click('automation-new-ask');
      expect(field('automation-ask').value).toBe(words);
      await typeInto(field('automation-ask'), 'Every morning, look at my mail');
      await press(field('automation-ask'), 'Escape');
      expect($('automation-ask')).toBeNull();
    }
    const { setAskDraft } = await import(/* @vite-ignore */ `${base}routines/automationRequests`);
    act(() => setAskDraft(''));
  });
});

describe('what a row says of a task', () => {
  const now = Date.now();
  const last = (id: string, more: Partial<RoutineRun>): Partial<RoutineView> => ({ lastRun: { id: `${id}1`, routineId: id, dueAt: now - 60_000, status: 'completed', ...more } });
  const hasMark = (id: string) => $(`routine-status-${id}`)!.querySelector('[data-testid="state-mark"]') !== null;

  it('that the last run was left out and why, that a cell only got the request, and that one waits in a cell', async () => {
    await show([
      view('missed', last('missed', { status: 'skipped', reason: 'missed' })),
      view('cap', last('cap', { status: 'skipped', reason: 'dailyCap' })),
      view('quiet', last('quiet', { status: 'skipped', reason: 'noWake' })),
      view('sent', last('sent', { status: 'sent', cellId: 'c' })),
      view('queued', last('queued', { status: 'queued', cellId: 'c' })),
      view('starting', last('starting', { status: 'queued' })),
    ]);
    expect($('routine-status-missed')!.textContent).toMatch(/\d.*Skipped$/);
    expect($('automation-note-missed')!.textContent).toBe('unimux was not running then, or the computer was asleep.');
    expect($('automation-note-cap')!.textContent).toBe('The limit of runs per day was reached.');
    expect($('automation-note-quiet')).toBeNull();
    expect($('routine-status-sent')!.textContent).toMatch(/\d.*Sent$/);
    expect($('routine-status-queued')!.textContent).toBe('Queued');
    expect(['missed', 'sent', 'queued', 'starting'].map(hasMark)).toEqual([false, false, false, true]);
  });

  it('when it runs next, and that the time of a single one has passed', async () => {
    const next = now + 5 * 60_000;
    const interval = { kind: 'interval', minutes: 120, anchor: 0 } as const;
    await show([
      view('often', { schedule: interval, nextRuns: [now - 1000, next, next + HOUR] }),
      view('off', { schedule: interval, enabled: false, nextRuns: [next] }),
      view('daily', { nextRuns: [next] }),
      view('over', { schedule: { kind: 'once', at: now - HOUR }, enabled: false }),
      view('once', { schedule: { kind: 'once', at: now + HOUR } }),
    ]);
    const line = (id: string) => $(`routine-row-${id}`)!.querySelector('.automation__line')!.textContent;
    expect(line('often')).toMatch(/^Every 2 hours \u00b7 Next: (today|tomorrow) \d/);
    for (const id of ['off', 'daily', 'once']) expect(line(id)).not.toContain('Next');
    expect(line('over')).toMatch(/^Its time has passed: /);
    expect($('routine-paused-over')).toBeNull();
    const menuOf = async (id: string) => { await click(`routine-menu-${id}`); return [$('routine-menu-pause') !== null, $('routine-menu-resume') !== null]; };
    expect(await menuOf('over')).toEqual([false, false]);
    expect(await menuOf('once')).toEqual([true, false]);
    // Nothing comes next while all are paused.
    await setPaused(true);
    expect(line('often')).not.toContain('Next');
    await setPaused(false);
  });

  it('that its agent works in a terminal, also in the closed choice of the form', async () => {
    await show([view('cell', { target: { kind: 'cell', projectId: 'p', profileId: 'c1', cellMode: 'reuse' } }), view('chat')]);
    expect($('routine-row-cell')!.textContent).toContain('Claude CLI (in a terminal)');
    expect($('routine-row-chat')!.textContent).not.toContain('in a terminal');
    await click('routine-menu-cell');
    await click('routine-menu-edit');
    await settle();
    expect($('routine-agent')!.textContent).toBe('Claude CLI (in a terminal)');
    expect($('right-panel-title')!.textContent).toBe('cell');
    await click('routine-agent');
    expect(document.querySelector('[role="option"][aria-selected="true"]')!.textContent).toBe('Claude CLI');
  });
});

describe('the pause and the runs that cannot be read', () => {
  it('pauses them all also when none starts by itself, and keeps the keyboard on the page', async () => {
    workflows.list.mockResolvedValue([flow('hand')]);
    await show([]);
    $('automations-more')!.focus();
    await click('automations-more');
    await click('automations-pause-all');
    // The one pause of the tasks and the cards too. That agents may start by themselves stays agreed.
    expect([isHeld(), isOn()]).toEqual([true, true]);
    expect(document.activeElement).toBe($('automations-resume'));
    expect(said()).toBe('Automations are paused.');
    expect($('automations-paused-wakes')).toBeNull();
    await click('automations-resume');
    expect([isHeld(), isOn()]).toEqual([false, true]);
    expect(document.activeElement).toBe($('automations-more'));
    expect(said()).toBe('Automations are running again.');
  });

  it('says what the subscription pays for beside the button that lets them run', async () => {
    await show([view('r')], {});
    expect($('automations-paused-wakes')!.textContent).toBe(WAKES);
  });

  it('says it while the page has nothing, no project or nothing read yet, and there is one way back', async () => {
    await setPaused(true);
    await show([], {});
    expect($('automations-page')!.dataset.pageState).toBe('empty');
    expect($('automations-paused')!.textContent).toBe('Automations are paused.Resume');
    expect(await axeViolations(mounted!.container)).toEqual([]);
    await click('automations-resume');
    // Nothing here starts by itself, so nothing is agreed to.
    expect([isHeld(), isOn(), $('automations-paused')]).toEqual([false, false, null]);
    // There is no "..." here, and the button went: the keyboard goes on, not from the top of the window.
    expect(document.activeElement!.closest('[data-testid="automations-page"]')).not.toBeNull();
    await mounted!.unmount();
    await setPaused(true);
    routines.list.mockReturnValue(new Promise(() => undefined));
    mounted = await mount(h(page.AutomationsPage));
    expect([$('automations-page')!.dataset.pageState, $('automations-paused') !== null]).toEqual(['loading', true]);
    await mounted.unmount();
    routines.list.mockResolvedValue([]);
    store.useStore.setState((st: any) => ({ s: { ...st.s, activeProjectId: null, projects: [] } }));
    mounted = await mount(h(page.AutomationsPage));
    await settle();
    expect([$('automations-page')!.dataset.pageState, $('automations-paused') !== null]).toEqual(['noProject', true]);
  });

  it('ends both with one press: the pause, and that they may not start by themselves yet', async () => {
    await setPaused(true);
    await show([view('r')], {});
    expect($('automations-paused-wakes')!.textContent).toBe(WAKES);
    await click('automations-resume');
    expect([isHeld(), isOn(), $('automations-paused')]).toEqual([false, true, null]);
  });

  it('keeps the pause it could not end', async () => {
    await setPaused(true);
    await show([view('r')], {});
    automation.mockRejectedValue(new Error('no'));
    await click('automations-resume');
    expect([isHeld(), isOn(), $('automations-paused') !== null]).toEqual([true, false, true]);
  });

  it('shows and ends the pause of the panel of the tasks', async () => {
    await show([view('r')]);
    expect($('automations-paused')).toBeNull();
    await setPaused(true);
    expect($('automations-paused')!.textContent).toContain('Automations are paused.');
    expect($('automations-paused-wakes')).toBeNull();
    expect($('automations-more')).toBeNull();
    await click('automations-resume');
    expect(automation.mock.calls).toEqual([['set_paused', { paused: false }]]);
    expect(isOn()).toBe(true);
    expect($('automations-paused')).toBeNull();
    expect($('automations-more')).not.toBeNull();
  });

  it('waits for the runs, and says when they cannot be read', async () => {
    let fail: (e: Error) => void = () => undefined;
    workflows.list.mockResolvedValue([flow('w')]);
    workflows.runs.mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
    await show([]);
    expect($('automations-page')!.dataset.pageState).toBe('loading');
    await act(async () => fail(new Error('gone')));
    await click('workflow-open-w');
    expect(document.getElementById('automation-body-w')!.textContent).not.toContain('No runs yet');
    expect($('automations-runs-failed')!.textContent).toContain('The runs could not be read.');
    workflows.runs.mockResolvedValue([]);
    await click('automations-runs-again');
    await settle();
    expect($('automations-runs-failed')).toBeNull();
    expect(document.getElementById('automation-body-w')!.textContent).toContain('No runs yet');
  });
});

describe('when automations may run', () => {
  const fill = async () => { await openTask(); await typeInto(field('routine-prompt'), 'Check the build.'); };
  const save = async () => { await click('routine-save'); await settle(); };

  it('the first one that is saved turns them on, and says so before', async () => {
    await show([], {});
    await fill();
    expect($('automation-wakes')!.textContent).toBe(WAKES);
    expect(isOn()).toBe(false);
    await save();
    expect(routines.save).toHaveBeenCalledOnce();
    expect(isOn()).toBe(true);
  });

  it('a save that fails wakes nothing', async () => {
    await show([], {});
    routines.save.mockResolvedValue({ ok: false, error: 'Nie udało się zapisać harmonogramu.' });
    await fill();
    await save();
    expect(isOn()).toBe(false);
  });

  it('wakes nothing beside others that are paused; the page says so and resumes them', async () => {
    await show([view('old')], {});
    expect($('automations-paused')!.textContent).toContain('Automations are paused.');
    await fill();
    expect($('automation-wakes')).toBeNull();
    await save();
    expect(isOn()).toBe(false);
    await click('automations-resume');
    expect(isOn()).toBe(true);
    expect($('automations-paused')).toBeNull();
    await click('automations-more');
    await click('automations-pause-all');
    expect([isHeld(), isOn()]).toEqual([true, true]);
  });

  it('a change of the one the user had paused wakes nothing', async () => {
    await show([view('old')], {});
    await click('routine-menu-old');
    await click('routine-menu-edit');
    await settle();
    expect($('automation-wakes')).toBeNull();
    await save();
    expect(isOn()).toBe(false);
  });

  it('counts a flow that starts by itself, not one that the user starts', async () => {
    workflows.list.mockResolvedValue([flow('hand')]);
    await show([], {});
    expect($('automations-paused')).toBeNull();
    await mounted!.unmount();
    workflows.list.mockResolvedValue([flow('hand'), flow('event', { trigger: 'wait:deploy' })]);
    await show([], {});
    expect($('automations-paused')).not.toBeNull();
    await openTask();
    expect($('automation-wakes')).toBeNull();
  });

  it('asks before the only one is resumed while all are off', async () => {
    await show([view('r', { enabled: false })], {});
    await click('routine-menu-r');
    await click('routine-menu-resume');
    expect(document.body.textContent).toContain(WAKES);
    expect(routines.save).not.toHaveBeenCalled();
    await click('confirm-ok');
    await settle();
    expect(routines.save).toHaveBeenCalledWith(expect.objectContaining({ id: 'r', enabled: true }));
    expect(isOn()).toBe(true);
  });
});

describe('the form of a routine', () => {
  it('saves a new routine for Claude, which goes on in one thread', async () => {
    await show([]);
    await openTask();
    // The name is the first words of the request until the user writes one.
    await typeInto(field('routine-prompt'), 'Check the build. Then say what broke today');
    expect($('right-panel-title')!.textContent).toBe('New automation');
    expect(document.activeElement).toBe(field('routine-name'));
    expect(field('routine-name').placeholder).toBe('Check the build. Then say what');
    expect($('routine-thread')).toBeNull();
    await click('routine-more');
    await typeInto(field('routine-name'), ' Build ');
    await typeInto(field('routine-prompt'), 'Check the build.');
    await choose('routine-kind', 'weekly');
    await choose('routine-weekday', '5');
    await typeInto(field('routine-time'), '07:30');
    await typeInto(field('routine-script'), 'node\n  check me.mjs \n\n');
    await click('routine-quiet');
    expect(await axeViolations($('dialog-routine')!)).toEqual([]);
    await click('routine-save');
    await settle();
    expect(routines.save).toHaveBeenCalledWith({
      id: '', name: 'Build', enabled: true, target: { kind: 'agent', agentRef: 'builtin:claude', projectId: 'p' }, prompt: 'Check the build.',
      schedule: { kind: 'weekly', day: 5, time: '07:30' }, timezone: 'local', missedPolicy: 'runOnce', limitPolicy: 'waitForReset',
      checkScript: { argv: ['node', 'check me.mjs'], projectId: 'p' }, quiet: true, maxRunsPerDay: 24, createdAt: 0, updatedAt: 0, oneThread: true,
    });
    expect($('dialog-routine')).toBeNull();
    expect($('right-panel')).toBeNull();
  });

  it('says what the file of the agent says about its model, and what a time at night needs', async () => {
    agents.push(entry('unimux:fast', { scope: 'unimux', problems: [], editable: true, def: { name: 'fast', model: null, unimux: { provider: 'claude', model: 'claude-haiku-4-5', effort: 'high' } } }));
    try {
      await show([]);
      await openTask();
      // Nothing to say about one without a file.
      expect($('routine-model')).toBeNull();
      await choose('routine-agent', 'unimux:fast');
      expect($('routine-model')!.textContent).toMatch(/Haiku.* \u00b7 /);
      await choose('routine-agent', 'cell:c1');
      expect($('routine-model')).toBeNull();
      expect($('routine-night')).toBeNull();
      await typeInto(field('routine-time'), '03:00');
      expect($('routine-night')!.textContent).toContain('The computer must be on then.');
      // One project: nothing to choose.
      expect($('routine-project')).toBeNull();
    } finally {
      agents.pop();
    }
  });

  it('opens the rest of the form when something in it was changed', async () => {
    await show([view('r', { timezone: 'UTC' }), view('plain')]);
    await click('routine-menu-plain');
    await click('routine-menu-edit');
    await settle();
    expect($('routine-timezone')).toBeNull();
    await click('right-panel-close');
    await click('routine-menu-r');
    await click('routine-menu-edit');
    await settle();
    expect($('routine-timezone')!.textContent).toContain('UTC');
  });

  it("offers the user's own providers", async () => {
    const own = ['custom-lab', 'endpoint-local'].map((id) => entry(`builtin:${id}`, { def: { name: id, unimux: { provider: id } } }));
    agents.push(...own);
    try {
      await show([]);
      await openTask();
      await choose('routine-agent', 'builtin:custom-lab');
      await click('routine-agent');
      expect($('select-option-builtin:endpoint-local')).not.toBeNull();
      await click('select-option-builtin:custom-lab');
      await typeInto(field('routine-prompt'), 'x');
      await click('routine-save');
      await settle();
      expect(routines.save).toHaveBeenCalledWith(expect.objectContaining({ target: { kind: 'agent', agentRef: 'builtin:custom-lab', projectId: 'p' } }));
    } finally {
      agents.splice(-own.length);
    }
  });

  it('keeps the form open with the error of a save', async () => {
    await show([]);
    routines.save.mockResolvedValue({ ok: false, error: 'Interwał musi mieć od 10 minut do 7 dni.' });
    await openTask();
    await click('routine-save');
    // The field that is wrong says so and has the keyboard.
    expect($('routine-error')).toBeNull();
    expect($('dialog-routine')!.textContent).toContain('Say what to do.');
    expect([field('routine-prompt').getAttribute('aria-invalid'), document.activeElement]).toEqual(['true', field('routine-prompt')]);
    await typeInto(field('routine-prompt'), 'x');
    await click('routine-save');
    await settle();
    expect($('routine-error')!.textContent).toContain(en('Interwał musi mieć od 10 minut do 7 dni.'));
    await choose('routine-kind', 'once');
    expect($('routine-error')).toBeNull();
    await typeInto(field('routine-at'), '2020-01-01T09:00');
    await click('routine-save');
    expect($('dialog-routine')!.textContent).toContain('Enter a date and a time in the future.');
    expect(field('routine-at').getAttribute('aria-invalid')).toBe('true');
    expect(routines.save).toHaveBeenCalledOnce();
  });

  it('says that the routine changed while its dialog was open', async () => {
    await show([view('r', { updatedAt: 7 })]);
    await click('routine-menu-r');
    await click('routine-menu-edit');
    await settle();
    const changed = 'To zadanie zmieniło się w międzyczasie. Otwórz je ponownie i wprowadź zmiany jeszcze raz.';
    routines.save.mockResolvedValue({ ok: false, error: changed });
    await click('routine-save');
    await settle();
    // The app compares it with the time of the routine it has.
    expect(routines.save.mock.calls[0][0].updatedAt).toBe(7);
    expect($('routine-error')!.textContent).toContain('This automation has changed in the meantime.');
  });

  it('changes an existing routine and keeps what the form does not show', async () => {
    const script = { argv: ['node', '-e', 'a\nb', ''], projectId: 'q' };
    await show([view('r', { target: { kind: 'cell', projectId: 'p', profileId: 'c1', cellMode: 'reuse' }, schedule: { kind: 'interval', minutes: 90, anchor: 12 }, checkScript: script, cellId: 'k', enabled: false })]);
    await click('routine-menu-r');
    await click('routine-menu-edit');
    await settle();
    // It has a script, so "Więcej" is open.
    expect($('routine-quiet')).toBeNull();
    await choose('routine-cell-mode', 'new');
    await click('routine-save');
    await settle();
    expect(routines.save).toHaveBeenCalledWith(expect.objectContaining({
      id: 'r', enabled: false, target: { kind: 'cell', projectId: 'p', profileId: 'c1', cellMode: 'new' }, schedule: { kind: 'interval', minutes: 90, anchor: 12 }, checkScript: script, cellId: 'k',
    }));
  });

  it('offers another account only where the provider allows the switch', async () => {
    const other = () => $('select-option-otherAccount')!;
    const isDisabled = () => other().matches('[aria-disabled="true"], :disabled');
    await show([view('r', { target: { kind: 'agent', agentRef: 'builtin:antigravity', projectId: 'p' }, limitPolicy: 'otherAccount' })]);
    await click('routine-menu-r');
    await click('routine-menu-edit');
    await settle();
    expect($('dialog-routine')!.textContent).toContain('Accounts of this provider cannot be switched automatically.');
    await click('routine-limit');
    expect(isDisabled()).toBe(true);
    await click('routine-limit');
    await choose('routine-agent', 'builtin:claude');
    await click('routine-limit');
    expect(isDisabled()).toBe(false);
    await click('select-option-otherAccount');
    await click('routine-save');
    await settle();
    expect(routines.save).toHaveBeenCalledWith(expect.objectContaining({ limitPolicy: 'otherAccount' }));
  });

  it('asks before it drops changes, also for another task in its place', async () => {
    await show([view('other')]);
    await openTask();
    await click('right-panel-close');
    expect($('dialog-routine')).toBeNull();
    await openTask();
    await typeInto(field('routine-prompt'), 'Build');
    await click('right-panel-close');
    expect(asked().title).toBe('Discard unsaved changes?');
    await answer('');
    expect(field('routine-prompt').value).toBe('Build');
    await click('routine-menu-other');
    await click('routine-menu-edit');
    await answer('yes');
    expect($('right-panel-title')!.textContent).toBe('other');
    expect(field('routine-prompt').value).toBe('Check the build.');
    expect(routines.save).not.toHaveBeenCalled();
  });

  it('asks before a flow takes the page and the form goes with the list', async () => {
    await show([view('other')]);
    await openTask();
    await typeInto(field('routine-prompt'), 'Build');
    const toFlow = async () => {
      await click('automation-new');
      await vi.waitFor(() => expect($('automation-new-steps')).not.toBeNull(), { timeout: 20_000 });
      await click('automation-new-steps');
    };
    await toFlow();
    expect(asked().title).toBe('Discard unsaved changes?');
    await answer('');
    expect([$('flow-page'), field('routine-prompt').value]).toEqual([null, 'Build']);
    await toFlow();
    await answer('yes');
    expect([$('flow-page') !== null, $('dialog-routine')]).toEqual([true, null]);
  });

  it('stands beside its page alone, and the Library that is called there asks for its place', async () => {
    await show([view('r')]);
    await openTask();
    const { frameNow } = panelStore;
    expect([frameNow().page, frameNow().view.detail.kind, frameNow().right > 0]).toEqual(['workflows', 'routine', true]);
    await act(async () => store.setUi({ railView: 'usage' }));
    expect(frameNow().right).toBe(0);
    await act(async () => store.setUi({ railView: 'workflows' }));
    expect(frameNow().right).toBeGreaterThan(0);
  });

  it('has the model, the thread and what happens at a limit under "Więcej"; an old task keeps its new threads', async () => {
    const own = { provider: 'claude', model: 'claude-haiku-4-5', effort: null } as const;
    await show([view('old'), view('own', { model: own, oneThread: true, threadId: 't' })]);
    await click('routine-menu-old');
    await click('routine-menu-edit');
    await settle();
    await more();
    expect($('routine-thread')!.textContent).toBe('A new thread every time');
    expect($('routine-model-reset')).toBeNull();
    await click('routine-save');
    await settle();
    expect(routines.save.mock.calls[0][0]).not.toHaveProperty('oneThread');
    await click('routine-menu-own');
    await click('routine-menu-edit');
    await settle();
    // Something in it is not as usual, so it is open.
    expect($('routine-model-choice')!.textContent).toMatch(/Haiku/);
    expect(document.querySelector('.ui-detail-form')!.textContent).toContain('The run stays in the history as No change.');
    await click('routine-limit');
    expect([...document.querySelectorAll('[role="option"]')].map((el) => el.textContent)).toEqual(['Wait, then run', 'Skip', 'Use another account']);
    await click('routine-limit');
    await click('routine-save');
    await settle();
    expect(routines.save.mock.calls[1][0]).toMatchObject({ model: own, oneThread: true, threadId: 't' });
    await click('routine-menu-own');
    await click('routine-menu-edit');
    await settle();
    await click('routine-model-reset');
    await click('routine-save');
    await settle();
    expect(routines.save.mock.calls[2][0]).not.toHaveProperty('model');
  });

  it('is off or on, and tries what is in the form after it saved it', async () => {
    routines.save.mockImplementation(async (routine) => ({ ok: true, routine: { ...routine, id: 'new', updatedAt: 9 } }));
    await show([]);
    await openTask();
    await typeInto(field('routine-prompt'), 'Build');
    await click('routine-enabled');
    expect($('automation-wakes')).toBeNull();
    await click('routine-try');
    await settle();
    expect(routines.save).toHaveBeenCalledWith(expect.objectContaining({ enabled: false, prompt: 'Build' }));
    expect(routines.runNow).toHaveBeenCalledWith('new');
    expect($('routine-said')!.textContent).toBe('Saved, and a try is running.');
    // Nothing has changed since: it only runs.
    await click('routine-try');
    await settle();
    expect(routines.save).toHaveBeenCalledOnce();
    expect($('routine-said')!.textContent).toBe('A try is running.');
    await typeInto(field('routine-prompt'), 'Build it');
    await click('routine-save');
    await settle();
    expect(routines.save.mock.calls[1][0]).toMatchObject({ id: 'new', updatedAt: 9, prompt: 'Build it' });
  });

  it('shows the address of a webhook once it is saved, the token only when asked for', async () => {
    routines.save.mockImplementation(async (routine) => ({ ok: true, routine: { ...routine, id: 'hook' } }));
    await show([]);
    await openTask();
    await typeInto(field('routine-prompt'), 'Look at the build');
    await click('routine-when-hook');
    expect($('routine-kind')).toBeNull();
    expect($('routine-hook-later')!.textContent).toBe('The address appears after saving. This address works on this computer only.');
    expect(routines.hook).not.toHaveBeenCalled();
    await click('routine-save');
    await settle();
    expect(routines.save).toHaveBeenCalledWith(expect.objectContaining({ schedule: { kind: 'webhook' }, missedPolicy: 'skip' }));
    expect(routines.hook).toHaveBeenCalledWith('hook');
    expect($('routine-hook-url')!.textContent).toContain('http://127.0.0.1:47615/run/r');
    expect($('routine-hook-command')!.textContent).toContain('unimux --run r');
    expect(document.body.innerHTML).not.toContain('secret-token');
    await act(async () => $('routine-hook-token')!.querySelector<HTMLElement>('button')!.click());
    expect(mc.clipboardWrite).toHaveBeenCalledWith('secret-token');
    await click('routine-hook-show');
    expect($('routine-hook-token')!.textContent).toContain('secret-token');
    expect(await axeViolations($('dialog-routine')!)).toEqual([]);
    await click('routine-hook-renew');
    await click('confirm-ok');
    await settle();
    expect(routines.hook).toHaveBeenCalledWith('hook', true);
  });

  it('says that another program has the port, and takes a free one only when the user says so', async () => {
    routines.hook.mockResolvedValue({ ok: true, url: 'http://127.0.0.1:47615/run/r', command: 'c', token: 'x', port: 47615, freePort: 47616 });
    await show([view('r', { schedule: { kind: 'webhook' } })]);
    await click('routine-menu-r');
    await click('routine-menu-edit');
    await settle();
    expect($('routine-hook-taken')!.textContent).toContain('Another program uses port 47615');
    expect(store.getS().settings.webhookPort).toBeUndefined();
    await click('routine-hook-port');
    expect(store.getS().settings.webhookPort).toBe(47616);
  });

  it('starts a flow by the clock, one clock for each, without words of its own', async () => {
    workflows.list.mockResolvedValue([flow('mine', { name: 'Release' }), flow('has', { name: 'Has one' }), flow('far', { projectId: 'q' }), flow('after', { name: 'After a run', trigger: 'routine:x' })]);
    const target = { kind: 'workflow', workflowId: 'has', projectId: 'p' } as const;
    await show([view('clock', { target, prompt: '' })], { routinesEnabled: true }, true);
    expect(rows()).toEqual(['clock', 'mine', 'has', 'after', 'far']);
    await openTask();
    await click('routine-agent');
    expect([...document.querySelectorAll('[data-testid^="select-option-workflow:"]')].map((el) => el.textContent)).toEqual(['Release']);
    await click('select-option-workflow:mine');
    expect([$('routine-prompt'), field('routine-name').placeholder]).toEqual([null, 'Release']);
    await click('routine-save');
    await settle();
    expect(routines.save).toHaveBeenCalledWith(expect.objectContaining({ name: 'Release', prompt: '', target: { ...target, workflowId: 'mine' }, quiet: false }));
  });
});

describe('a flow with a clock', () => {
  const target = { kind: 'workflow', workflowId: 'w', projectId: 'p' } as const;
  const clock = (more: Partial<RoutineView> = {}) => view('clock', { name: 'Release', target, prompt: '', ...more });
  const open = async (list: RoutineView[], settings?: object) => {
    workflows.list.mockResolvedValue([flow('w', { name: 'Release' })]);
    await show(list, settings);
  };

  it('is one row that says when, and "Edytuj" opens the flow there and in the calendar', async () => {
    routines.calendar.mockResolvedValue([{ routineId: 'clock', at: Date.now(), state: 'failed', runId: 'x', workflowRunId: 'wr' }]);
    await open([clock()]);
    expect(rows()).toEqual(['w']);
    expect($('workflow-open-w')!.textContent).toContain('Every day at 09:00');
    await click('workflow-menu-w');
    await click('workflow-menu-edit');
    expect([$('flow-page') !== null, $('dialog-routine')]).toEqual([true, null]);
    expect($('flow-node-trigger')!.textContent).toContain('Every day at 09:00');
    await click('flow-back');
    await settle();
    await click('automations-view-calendar');
    await settle();
    await vi.waitFor(() => expect($('calendar-entry-x')).not.toBeNull());
    expect(document.querySelectorAll('.calendar-entry')).toHaveLength(1);
    await click('calendar-entry-x');
    expect($('calendar-card')!.textContent!.match(/Release/g)).toHaveLength(1);
    await click('calendar-edit');
    await settle();
    expect([$('flow-page') !== null, $('dialog-routine')]).toEqual([true, null]);
    await click('flow-back');
    await settle();
    expect($('automations-calendar')).not.toBeNull();
  });

  it.each([[['Weekdays', 'Weekend']], [['Before work']]])('leaves the automations of the user for the flow in the list, each with its name and its form: %j', async (names) => {
    await open(names.map((name) => view(name, { target, prompt: '' })));
    expect(rows()).toEqual([...names, 'w']);
    expect($('workflow-open-w')!.textContent).toContain(`Manual \u00b7 Also started by: ${names.join(', ')}`);
    for (const name of names) {
      expect($(`routine-open-${name}`)!.textContent).toContain(name);
      await click(`routine-menu-${name}`);
      await click('routine-menu-edit');
      await settle();
      expect([$('flow-page'), field('routine-name').value]).toEqual([null, name]);
      await typeInto(field('routine-time'), '10:00');
      await click('routine-save');
      await settle();
      expect(routines.save).toHaveBeenLastCalledWith(expect.objectContaining({ id: name, name, target, schedule: { kind: 'daily', time: '10:00' } }));
    }
  });

  it('gives its copy neither the clock nor the address of its webhook', async () => {
    await open([clock({ schedule: { kind: 'webhook' } })]);
    await click('workflow-menu-w');
    await click('workflow-menu-duplicate');
    await settle();
    expect(workflows.save).toHaveBeenCalledOnce();
    expect(workflows.save.mock.calls[0][0]).toEqual({ ...flow('w'), id: '', name: 'Release (2)' });
    expect([routines.save.mock.calls.length, routines.hook.mock.calls.length]).toEqual([0, 0]);
  });

  it('is paused and goes on from its row, which says why it gave up', async () => {
    await open([clock()]);
    await click('workflow-menu-w');
    await click('workflow-menu-pause');
    expect(routines.save).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'clock', enabled: false }));
    routines.list.mockResolvedValue([clock({ enabled: false, failures: 5 })]);
    await emit('routines:changed');
    expect($('workflow-paused-w')!.textContent).toBe('Paused');
    expect($('automation-note-w')!.textContent).toMatch(/failed 5 times/i);
    await click('workflow-menu-w');
    await click('workflow-menu-resume');
    await settle();
    expect(routines.save).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'clock', enabled: true }));
  });

  it('is asked for with the id of its clock: by a notification, and by the chat that made it', async () => {
    const { openRoutine } = await import(/* @vite-ignore */ `${base}routines/openRuns`);
    await enableAgentMode();
    await open([clock()]);
    await act(async () => openRoutine('clock'));
    await settle();
    expect($('workflow-open-w')!.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe($('workflow-open-w'));
  });

  it('says why its clock brought no run', async () => {
    const lastRun = { id: 'r', routineId: 'clock', dueAt: 1, status: 'skipped', reason: 'overlap' } as const;
    await open([clock({ lastRun })]);
    expect($('automation-note-w')!.textContent).toBe('The previous run was still going on.');
    routines.list.mockResolvedValue([clock({ lastRun: { ...lastRun, status: 'failed', reason: 'No.' } })]);
    await emit('routines:changed');
    expect($('automation-note-w')!.textContent).toBe('No.');
    // The run of the flow says the rest itself.
    routines.list.mockResolvedValue([clock({ lastRun: { ...lastRun, status: 'failed', workflowRunId: 'wr' } })]);
    await emit('routines:changed');
    expect($('automation-note-w')).toBeNull();
  });
});

describe('the calendar', () => {
  const day = (offset: number, hour = 0) => { const d = new Date(); d.setDate(d.getDate() + offset); d.setHours(hour, 0, 0, 0); return d; };
  const nameOfDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = nameOfDay(day(0));
  const cell = (name: string) => $(`calendar-day-${name}`)!;
  const open = async (list: RoutineView[]) => { await show(list, { routinesEnabled: true }); await click('automations-view-calendar'); await settle(); };
  const dialog = () => $('calendar-card');

  it('shows what ran and what comes, three on a day and the rest behind a number', async () => {
    const at = day(0, 8).getTime();
    routines.calendar.mockResolvedValue([
      { routineId: 'a', at, state: 'completed', runId: 'x1', threadId: 't1' },
      { routineId: 'a', at: at + HOUR, state: 'failed', runId: 'x2' },
      { routineId: 'b', at: at + 2 * HOUR, state: 'planned' },
      { routineId: 'b', at: at + 3 * HOUR, state: 'planned' },
      { routineId: 'b', at: at + 4 * HOUR, state: 'planned' },
      { routineId: 'gone', at, state: 'completed' },
    ]);
    routines.history.mockResolvedValue([{ id: 'x2', routineId: 'a', dueAt: at, status: 'failed', reason: 'silent' }]);
    await open([view('a', { name: 'Build' }), view('b', { name: 'Mail' })]);
    expect(routines.calendar).toHaveBeenCalledOnce();
    const [from, to] = routines.calendar.mock.calls[0];
    expect((to - from) / 86_400_000).toBeLessThanOrEqual(43);
    expect(cell(today).getAttribute('aria-label')).toMatch(/automations: 5$/);
    expect([...cell(today).querySelectorAll('.calendar-entry')].map((el) => el.getAttribute('aria-label'))).toEqual([
      expect.stringMatching(/Build, Done$/), expect.stringMatching(/Build, /), expect.stringMatching(/Mail, Scheduled$/),
    ]);
    expect(cell(today).querySelector('.calendar-day__more')!.textContent).toBe('+2');
    expect(await axeViolations($('automations-calendar')!)).toEqual([]);
    // The day with all of them, one of them, and the way back.
    await click(`calendar-day-${today}`);
    expect(dialog()!.querySelectorAll('.calendar-entry')).toHaveLength(5);
    expect(await axeViolations(dialog()!)).toEqual([]);
    await act(async () => dialog()!.querySelector<HTMLElement>('[data-testid="calendar-entry-x2"]')!.click());
    await settle();
    expect($('calendar-card-note')!.textContent).toBe('The agent ended without a word.');
    expect($('calendar-open-thread')).toBeNull();
    await click('calendar-card-back');
    await act(async () => dialog()!.querySelector<HTMLElement>('[data-testid="calendar-entry-x1"]')!.click());
    expect($('calendar-open-thread')!.textContent).toBe('Open the thread');
    await click('calendar-run');
    expect(routines.runNow).toHaveBeenCalledWith('a');
    expect(dialog()).toBeNull();
    await act(async () => cell(today).querySelector<HTMLElement>('.calendar-entry')!.click());
    await click('calendar-edit');
    await settle();
    expect($('right-panel-title')!.textContent).toBe('Build');
    expect($('automations-calendar')).not.toBeNull();
  });

  it('says how often one ran that ran many times, and how many of those failed', async () => {
    routines.calendar.mockResolvedValue([{ routineId: 'r', at: day(0, 1).getTime(), count: 23, failed: 2, state: 'failed', runId: 'last' }]);
    await open([view('r', { schedule: { kind: 'interval', minutes: 10, anchor: 0 } })]);
    await click('calendar-entry-last');
    expect(dialog()!.textContent).toContain('Every 10 min, 23 times');
    expect(dialog()!.textContent).toContain('Failed: 2');
  });

  it('goes by days with the keys, also into the next month, and Enter on a free day opens the form with that day', async () => {
    await open([view('r')]);
    cell(today).focus();
    await press(cell(today), 'PageDown');
    await settle();
    const there = document.activeElement as HTMLElement;
    expect(there.dataset.day!.slice(0, 7)).not.toBe(today.slice(0, 7));
    expect(routines.calendar).toHaveBeenCalledTimes(2);
    await press(there, 'ArrowRight');
    await settle();
    const next = document.activeElement as HTMLElement;
    expect(next.dataset.day).not.toBe(there.dataset.day);
    expect(document.querySelectorAll('[role="gridcell"][tabindex="0"]')).toHaveLength(1);
    await press(next, 'Enter');
    await settle();
    expect($('routine-kind')!.textContent).toBe('Once');
    expect(field('routine-at').value).toBe(`${next.dataset.day}T09:00`);
    await click('calendar-today');
    expect(cell(today).getAttribute('aria-current')).toBe('date');
  });

  it('is there without any automation, with no examples, and is remembered', async () => {
    localStorage.setItem('automations:view', 'calendar');
    await show([], {});
    expect($('automations-calendar')).not.toBeNull();
    expect(document.querySelector('[data-testid^="automation-example-"], .calendar-entry')).toBeNull();
    expect($('automation-new')!.textContent).toContain('New automation');
    await click('automations-view-list');
    expect(document.querySelectorAll('[data-testid^="automation-example-"]')).toHaveLength(3);
    expect(localStorage.getItem('automations:view')).toBe('list');
  });

  it('is a list by days where there is no room for a grid', async () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
    // As a new WebView does.
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation((() => Promise.resolve()) as never);
    try {
      routines.calendar.mockResolvedValue([{ routineId: 'r', at: day(0, 9).getTime(), state: 'planned' }]);
      await open([view('r')]);
      expect($('calendar-grid')).toBeNull();
      expect($('calendar-days')!.querySelectorAll('li')).toHaveLength(1);
      // The month opens at today.
      expect(scrolled.mock.contexts.map((el) => (el as Element).getAttribute('aria-current'))).toContain('date');
      await act(async () => $('calendar-days')!.querySelector<HTMLElement>('.calendar-entry')!.click());
      expect($('calendar-edit')).not.toBeNull();
      await click('automations-view-list');
      expect([$('calendar-card'), $('routine-row-r') !== null]).toEqual([null, true]);
    } finally {
      width.mockRestore();
      scrolled.mockRestore();
    }
  });

  it('goes back to today with the entries that come later, and closes a card whose view is gone', async () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    try {
      const entry: CalendarEntry = { routineId: 'r', at: day(0, 9).getTime(), state: 'planned' };
      let isLate = false;
      let answer = (_: CalendarEntry[]) => {};
      routines.calendar.mockImplementation((from: number, to: number) => (isLate ? new Promise((resolve) => { answer = resolve; }) : Promise.resolve(from <= entry.at && entry.at < to ? [entry] : [])));
      await open([view('r')]);
      await click('calendar-next');
      await click('calendar-next');
      await settle();
      expect($('calendar-nothing')).not.toBeNull();
      isLate = true;
      await click('calendar-today');
      scrolled.mockClear();
      await act(async () => answer([entry]));
      expect(scrolled).toHaveBeenCalledOnce();
      await act(async () => $('calendar-days')!.querySelector<HTMLElement>('.calendar-entry')!.click());
      expect(dialog()).not.toBeNull();
      width.mockReturnValue(1000);
      await act(async () => resizes.forEach((tell) => tell([])));
      expect([$('calendar-grid') !== null, dialog()]).toEqual([true, null]);
    } finally {
      width.mockRestore();
      scrolled.mockRestore();
    }
  });

  it('reads again when an automation ran or all of them were paused', async () => {
    await open([view('r')]);
    await emit('routines:changed');
    expect(routines.calendar).toHaveBeenCalledTimes(2);
    await setPaused(true);
    await settle();
    expect(routines.calendar).toHaveBeenCalledTimes(3);
  });
});

it('a task that gave up after five failures says so on its row', async () => {
  await show([view('r', { enabled: false, failures: 5 }), view('off', { enabled: false, failures: 2 })]);
  expect($('automation-note-r')!.textContent).toBe('It failed 5 times in a row, so this automation is paused.');
  expect($('automation-note-off')).toBeNull();
});
