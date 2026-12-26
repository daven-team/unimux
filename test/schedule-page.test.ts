// @vitest-environment jsdom
// The page of the automations: its tasks with a clock, the first one that turns them on, and the dialog of a task (1.3.0).
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEntry } from '../src/shared/catalog';
import { translate } from '../src/shared/i18n';
import type { Routine, RoutineRun, RoutineView, Wait } from '../src/shared/routines';
import type { Workflow, WorkflowRunState } from '../src/shared/workflows';
import { axeViolations, mount, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));

type Answer = { ok: boolean; error?: string };
const routines = {
  list: vi.fn<() => Promise<RoutineView[]>>(),
  save: vi.fn<(routine: Routine) => Promise<Answer>>(),
  remove: vi.fn<(id: string) => Promise<Answer>>(),
  runNow: vi.fn<(id: string) => Promise<Answer>>(),
  history: vi.fn<(id: string) => Promise<RoutineRun[]>>(),
};
const workflows = {
  list: vi.fn<() => Promise<Workflow[]>>(),
  runs: vi.fn<() => Promise<WorkflowRunState[]>>(),
  save: vi.fn<(workflow: Workflow) => Promise<Answer>>(),
};
const listeners = new Map<string, Set<() => void>>();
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
  on: (channel: string, cb: () => void) => {
    const set = listeners.get(channel) ?? new Set();
    listeners.set(channel, set.add(cb));
    return () => set.delete(cb);
  },
};

const flow = (id: string, more: Partial<Workflow> = {}): Workflow =>
  ({ id, name: id, projectId: 'p', version: 1, steps: [], trigger: 'manual', inputs: [], updatedAt: 1, ...more });
const HOUR = 3_600_000;
const view = (id: string, more: Partial<RoutineView> = {}): RoutineView => ({
  id, name: id, enabled: true, target: { kind: 'agent', agentRef: 'builtin:claude', projectId: 'p' }, prompt: 'Check the build.',
  schedule: { kind: 'daily', time: '09:00' }, timezone: 'local', missedPolicy: 'skip', limitPolicy: 'waitForReset', quiet: false, maxRunsPerDay: 24,
  createdAt: 1, updatedAt: 1, nextRuns: [], lastRun: null, ...more,
});
const en = (key: string, params?: Record<string, string | number>) => translate('en', key as never, params);

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let page: any; let ui: any; let store: any; let toasts: any; let h: any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  Element.prototype.scrollIntoView = () => {};
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  [page, ui, store, toasts] = await Promise.all([load('routines/AutomationsPage'), load('ui'), load('store'), load('ui/Toast')]);
  h = (await import('react')).createElement;
}, 60000);

let mounted: Mounted | null = null;
beforeEach(() => {
  routines.list.mockReset().mockResolvedValue([]);
  routines.history.mockReset().mockResolvedValue([]);
  workflows.list.mockReset().mockResolvedValue([]);
  workflows.runs.mockReset().mockResolvedValue([]);
  workflows.save.mockReset().mockResolvedValue({ ok: true });
  waits.mockReset().mockResolvedValue([]);
  startRequest.mockReset().mockResolvedValue({ threadId: 't9' });
  threads = [];
  for (const call of [routines.save, routines.remove, routines.runNow]) call.mockReset().mockResolvedValue({ ok: true });
});
afterEach(async () => { await mounted?.unmount(); mounted = null; toasts.clearToasts(); });

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const click = (id: string) => act(async () => { $(id)!.click(); });
const field = (id: string) => ($(id)!.matches('input, textarea') ? $(id)! : $(id)!.querySelector('input, textarea')!) as HTMLInputElement;
const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });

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
  mounted = await mount(h('div', null, h(page.AutomationsPage), h(ui.ContextMenuHost), h(ui.ConfirmHost)));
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
  await settle();
}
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
    expect($('workflow-editor')).not.toBeNull();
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
    expect(toasts.toastRows().map(({ text }: any) => text).sort()).toEqual(['This automation no longer exists.', 'This thread no longer exists.']);
    forgetWanted();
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
    expect(toasts.toastRows().at(-1).text).toBe(en('Automatyzacja jest wstrzymana.'));
  });

  it('copies a routine as one that is off, and deletes it after a question', async () => {
    await show([view('r')]);
    await click('routine-menu-r');
    await click('routine-menu-duplicate');
    expect(routines.save).toHaveBeenCalledWith(expect.objectContaining({ id: '', name: en('{name} (kopia)', { name: 'r' }), enabled: false }));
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
    expect(isOn()).toBe(false);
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

describe('dialog of a routine', () => {
  it('saves a new routine for Claude', async () => {
    await show([]);
    await openTask();
    // The name is the first words of the request until the user writes one.
    await typeInto(field('routine-prompt'), 'Check the build. Then say what broke today');
    expect($('dialog-routine-title')!.textContent).toBe('Check the build. Then say what');
    expect($('routine-name')).toBeNull();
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
      checkScript: { argv: ['node', 'check me.mjs'], projectId: 'p' }, quiet: true, maxRunsPerDay: 24, createdAt: 0, updatedAt: 0,
    });
    expect($('dialog-routine')).toBeNull();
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
    await click('routine-cancel');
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

  it('keeps the dialog open with the error of a save', async () => {
    await show([]);
    routines.save.mockResolvedValue({ ok: false, error: 'Interwał musi mieć od 10 minut do 7 dni.' });
    await openTask();
    await click('routine-save');
    expect($('routine-error')!.textContent).toContain(en('Polecenie jest wymagane.'));
    await typeInto(field('routine-prompt'), 'x');
    await click('routine-save');
    await settle();
    expect($('routine-error')!.textContent).toContain(en('Interwał musi mieć od 10 minut do 7 dni.'));
    await choose('routine-kind', 'once');
    expect($('routine-error')).toBeNull();
    await typeInto(field('routine-at'), '2020-01-01T09:00');
    await click('routine-save');
    expect($('routine-error')!.textContent).toContain('Enter a date and a time in the future.');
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
    expect($('routine-error')!.textContent).toContain('This routine has changed in the meantime.');
  });

  it('changes an existing routine and keeps what the form does not show', async () => {
    const script = { argv: ['node', '-e', 'a\nb', ''], projectId: 'q' };
    await show([view('r', { target: { kind: 'cell', projectId: 'p', profileId: 'c1', cellMode: 'reuse' }, schedule: { kind: 'interval', minutes: 90, anchor: 12 }, checkScript: script, cellId: 'k', enabled: false })]);
    await click('routine-menu-r');
    await click('routine-menu-edit');
    await settle();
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

  it('asks before it drops changes', async () => {
    await show([]);
    await openTask();
    await click('routine-cancel');
    expect($('dialog-routine')).toBeNull();
    await openTask();
    await typeInto(field('routine-prompt'), 'Build');
    await click('routine-cancel');
    expect($('confirm-ok')).not.toBeNull();
    await click('confirm-ok');
    await settle();
    expect($('dialog-routine')).toBeNull();
    expect(routines.save).not.toHaveBeenCalled();
  });
});
