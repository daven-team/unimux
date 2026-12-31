// @vitest-environment jsdom
// The flows with steps on the page of the automations, their editor and the view of a run (1.3.0).
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEntry } from '../src/shared/catalog';
import { translate } from '../src/shared/i18n';
import type { Step, Workflow, WorkflowRunState } from '../src/shared/workflows';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));

type Answer = { ok: boolean; error?: string };
const workflows = {
  list: vi.fn<(projectId?: string) => Promise<Workflow[]>>(),
  save: vi.fn<(workflow: Workflow) => Promise<Answer & { workflow?: Workflow }>>(),
  versions: vi.fn<(id: string) => Promise<Workflow[]>>(),
  remove: vi.fn<(id: string) => Promise<Answer>>(),
  run: vi.fn<(id: string, vars: Record<string, string>) => Promise<Answer & { runId?: string }>>(),
  runs: vi.fn<(id?: string) => Promise<WorkflowRunState[]>>(),
  cancel: vi.fn<(runId: string) => Promise<Answer>>(),
  answerApproval: vi.fn<(runId: string, stepId: string, approve: boolean, note?: string) => Promise<Answer>>(),
};
const nightly = {
  id: 'r1', name: 'Nightly', enabled: false, target: { kind: 'agent', agentRef: 'builtin:claude', projectId: 'p' }, prompt: 'x', schedule: { kind: 'daily', time: '09:00' }, timezone: 'local',
  missedPolicy: 'skip', limitPolicy: 'waitForReset', quiet: false, maxRunsPerDay: 24, createdAt: 1, updatedAt: 1, nextRuns: [], lastRun: null,
};
let routines: object[] = [nightly];
const listeners = new Map<string, Set<() => void>>();
const agents = [
  { agentRef: 'builtin:claude', scope: 'builtin', problems: [], editable: false, def: { name: 'claude', description: '' } },
  { agentRef: 'unimux:reviewer', scope: 'unimux', problems: [], editable: true, def: { name: 'reviewer', description: '' } },
] as unknown as AgentEntry[];
const mc: Record<string, unknown> = {
  platform: 'win32',
  workflows,
  routines: { list: async () => routines, history: async () => [] },
  waits: { list: async () => [] },
  chat: { list: async () => [] },
  catalog: { list: async () => agents },
  applyStateEdit: () => new Promise(() => undefined),
  loadSnapshot: () => new Promise(() => undefined),
  on: (channel: string, cb: () => void) => {
    const set = listeners.get(channel) ?? new Set();
    listeners.set(channel, set.add(cb));
    return () => set.delete(cb);
  },
};
const announce = (channel: string) => act(async () => { for (const cb of listeners.get(channel) ?? []) cb(); });

const notify = (id: string, text = ''): Step => ({ kind: 'notify', id, title: id.toUpperCase(), text });
const branch = (id: string, thenSteps: Step[] = [], elseSteps: Step[] = []): Step => ({ kind: 'branch', id, title: id.toUpperCase(), expr: 'ok', thenSteps, elseSteps });
const workflow = (more: Partial<Workflow> = {}): Workflow =>
  ({ id: 'w', name: 'Release', projectId: 'p', version: 1, trigger: 'manual', inputs: [], updatedAt: 0, steps: [notify('a'), notify('b')], ...more });
const runOf = (more: Partial<WorkflowRunState> = {}): WorkflowRunState => ({
  runId: 'x', workflowId: 'w', workflowVersion: 1, projectId: 'p', steps: [notify('a')], vars: {}, cursor: [0], status: 'completed', log: [],
  startedAt: 1000, retryUsed: false, resent: false, threadIds: {}, ...more,
});
const ids = (steps: Step[]): unknown[] => steps.map((s) => (s.kind === 'branch' ? [s.id, ids(s.thenSteps), ids(s.elseSteps)] : s.id));
const en = (key: string, params?: Record<string, string | number>) => translate('en', key as never, params);

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let form: any; let page: any; let flow: any; let ui: any; let store: any; let toasts: any; let h: any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  [form, page, flow, ui, store, toasts] = await loadInOrder(load, ['routines/workflowForm', 'routines/AutomationsPage', 'routines/canvas/FlowPage', 'ui', 'store', 'ui/Toast']);
  h = (await import('react')).createElement;
}, 60000);

let mounted: Mounted | null = null;
beforeEach(() => {
  routines = [nightly];
  for (const call of [workflows.list, workflows.runs, workflows.versions]) call.mockReset().mockResolvedValue([]);
  for (const call of [workflows.save, workflows.remove, workflows.run, workflows.cancel, workflows.answerApproval]) call.mockReset().mockResolvedValue({ ok: true });
  store.useStore.setState((st: any) => ({
    s: {
      ...st.s,
      activeProjectId: 'p',
      projects: [{ id: 'p', name: 'Shop', path: 'C:/shop', color: '#888', tabs: [], activeTabId: null, archive: [] }],
      profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888' }, { id: 'c1', name: 'Claude CLI', cli: 'claude', args: '', color: '#888' }, { id: 'g1', name: 'Gemini', cli: 'gemini', args: '', color: '#888' }],
      settings: { ...st.s.settings, language: 'en', routinesEnabled: undefined },
    },
  }));
});
afterEach(async () => { await mounted?.unmount(); mounted = null; toasts.clearToasts(); });

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const click = (id: string) => act(async () => { $(id)!.click(); });
const field = (id: string) => ($(id)!.matches('input, textarea') ? $(id)! : $(id)!.querySelector('input, textarea')!) as HTMLInputElement;
const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
async function choose(id: string, value: string) {
  await click(id);
  await click(`select-option-${value}`);
}

describe('places of a step', () => {
  const steps = [notify('a'), branch('b', [notify('c')], []), notify('d')];
  it('finds a step in the tree', () => {
    expect(form.pathOf(steps, 'd')).toEqual([2]);
    expect(form.pathOf(steps, 'c')).toEqual([1, 'thenSteps', 0]);
    expect(form.pathOf(steps, 'x')).toBeNull();
  });
  it('goes through the blocks of a branch in the order they are shown', () => {
    expect(form.nextPlace(steps, [0], 'down')).toEqual([1, 'thenSteps', 0]);
    expect(form.nextPlace(steps, [1, 'thenSteps', 0], 'down')).toEqual([1, 'elseSteps', 0]);
    expect(form.nextPlace(steps, [2], 'up')).toEqual([1, 'elseSteps', 0]);
    expect(form.nextPlace(steps, [1, 'elseSteps', 0], 'down')).toEqual([2]);
    expect(form.nextPlace(steps, [1, 'elseSteps', 0], 'up')).toEqual([1, 'thenSteps', 1]);
    expect(form.nextPlace(steps, [1, 'thenSteps', 0], 'up')).toEqual([1]);
    expect(form.nextPlace(steps, [0], 'up')).toBeNull();
    expect(form.nextPlace(steps, [2], 'down')).toBeNull();
  });
});

describe('form of a workflow', () => {
  const made = (more: Partial<Workflow>, typed: object = {}) => {
    const old = workflow(more);
    return form.workflowFromForm({ ...form.formFromWorkflow(old), ...typed }, old) as { workflow: Workflow; error?: string; stepId?: string };
  };
  it('keeps what was not changed', () => {
    const script: Step = { kind: 'script', id: 's', title: '', script: { argv: ['node', '-e', 'a\nb', ''], projectId: 'q' }, output: 'n' };
    const old = { trigger: 'wait:a:b' as const, steps: [script, branch('b', [notify('c')])] };
    expect(made(old).workflow).toEqual(workflow(old));
  });
  it('keeps and takes away the wish for the project folder', () => {
    expect(made({ inProjectFolder: true }).workflow.inProjectFolder).toBe(true);
    expect(made({ inProjectFolder: true }, { inProjectFolder: false }).workflow).toEqual(workflow());
  });
  it('finds what a workflow says about a start variable', () => {
    const ask = (template: string): Step => ({ kind: 'prompt', id: template, title: '', template, outputs: '', target: { kind: 'agent', agentRef: 'x' } });
    const steps = [ask('Look.\n\n{{task}}\n'), branch('b', [ask('Collect.\n From (tag): "{{ since }}" \nTo: HEAD')]), notify('n', 'Done: {{task}}')];
    expect(form.variableHint(steps, 'since')).toBe('From (tag): "..."');
    expect(form.variableHint(steps, 'task')).toBe('Done: ...');
    expect(form.variableHint(steps, 'other')).toBeUndefined();
  });
  it('cleans what the user typed', () => {
    const { workflow: saved } = made({}, {
      name: ' W ', inputs: 'branch, env  branch,',
      steps: [
        { kind: 'script', id: 's', title: ' S ', script: { argv: ['node', '  a b.js ', ''], projectId: 'p' }, output: ' ' },
        { kind: 'prompt', id: 'p', title: '', template: 'x', outputs: 'a: text', target: { kind: 'cell', profileId: 'c1' } },
      ],
    });
    expect(saved).toMatchObject({ name: 'W', trigger: 'manual', inputs: ['branch', 'env'] });
    expect(saved.steps[0]).toEqual({ kind: 'script', id: 's', title: 'S', script: { argv: ['node', 'a b.js'], projectId: 'p' } });
    expect(saved.steps[1]).toMatchObject({ outputs: '' });
  });
  it('finds the variables that no earlier step gives, and keeps the order of the saved ones', () => {
    const ask = (id: string, template: string, outputs = ''): Step => ({ kind: 'prompt', id, title: '', template, outputs, target: { kind: 'agent', agentRef: 'x' } });
    const script: Step = { kind: 'script', id: 's', title: '', script: { argv: ['node'], projectId: 'p' }, output: 'count' };
    const steps = [ask('a', 'Look at {{branch}}, {{ risk }} and {{ github.sha }}.', 'risk: low|high\nsummary?: text'), script, branch('b', [notify('c', '{{risk}} {{summary}} {{count}} {{who}}')])];
    expect(form.foundVariables(steps)).toEqual(['branch', 'risk', 'ok', 'who']);
    const { workflow: saved } = made({ steps, inputs: ['old', 'who', 'gone'] }, { inputs: 'old, extra' });
    expect(saved.inputs).toEqual(['old', 'who', 'branch', 'risk', 'ok', 'extra']);
    // Untouched, the ones that no step says stay too.
    expect(form.formFromWorkflow(workflow({ steps, inputs: ['old', 'who'] })).inputs).toBe('old');
    expect(made({ steps, inputs: ['who', 'old', 'ok', 'risk', 'branch'] }).workflow.inputs).toEqual(['who', 'old', 'ok', 'risk', 'branch']);
  });
  it('keeps a start variable that only a condition still wants', () => {
    const check: Step = { kind: 'condition', id: 'c', title: '', expr: "env == 'prod' and not (count > 1.5e3) or \"dev x\" contains env" };
    const script: Step = { kind: 'script', id: 's', title: '', script: { argv: ['node'], projectId: 'p' }, output: 'count' };
    const old = { inputs: ['env'], steps: [script, notify('n', 'To {{env}}'), check] };
    expect(form.foundVariables(old.steps)).toEqual(['env']);
    expect(form.formFromWorkflow(workflow(old)).inputs).toBe('');
    // The text says it no more.
    expect(made(old, { steps: [script, notify('n', 'Go.'), check] }).workflow.inputs).toEqual(['env']);
  });
  it('does not save a name in the brackets that no variable can have', () => {
    const wrong = { error: 'Nazwa zmiennej zaczyna się od litery i ma tylko znaki a-z, cyfry i _.', field: 'what', stepId: 'n' };
    for (const text of ['Build {{gałąź}}.', '{{ 1x }}', '{{my-branch}}']) expect(made({ steps: [branch('b', [notify('n', text)])] })).toEqual(wrong);
    expect(made({ steps: [notify('n', '{{not}}')] })).toEqual({ ...wrong, error: 'Niepoprawna nazwa zmiennej.' });
    // What belongs to another program is only text.
    expect(made({ steps: [notify('n', '${{ github.sha }} {{ a b }}')] }).error).toBeUndefined();
  });
  it('takes its name from the first request when it has none', () => {
    expect(made({ name: '', steps: [{ kind: 'prompt', id: 'a', title: '', template: 'review my changes, please', outputs: '', target: { kind: 'agent', agentRef: 'x' } }] }).workflow.name).toBe('Review my changes, please');
  });
  it('saves no variables that the form does not show for its trigger', () => {
    const { workflow: saved } = made({ inputs: ['branch'] }, { trigger: 'wait', waitName: ' deploy ', inputs: 'not-a name!' });
    expect(saved).toMatchObject({ trigger: 'wait:deploy', inputs: [] });
  });
  it('says what is missing and in which step', () => {
    expect(made({ name: ' ' }).error).toBe('Nazwa jest wymagana.');
    expect(made({}, { trigger: 'routine' }).error).toBe('Wybierz automatyzację.');
    expect(made({}, { trigger: 'wait' }).error).toBe('Podaj nazwę zdarzenia.');
    expect(made({ steps: [branch('b', [], [{ kind: 'condition', id: 'c', title: '', expr: ' ' }])] })).toEqual({ error: 'Niepoprawny warunek.', field: 'what', stepId: 'c' });
  });
});

describe('the list of a flow', () => {
  /** The steps as they were saved last. */
  const sent = () => workflows.save.mock.calls.at(-1)![0];
  const onClose = vi.fn();
  async function open(more: Partial<Workflow> = {}, runs: WorkflowRunState[] = []) {
    onClose.mockReset();
    workflows.save.mockImplementation(async (w: Workflow) => ({ ok: true, workflow: { ...w, id: w.id || 'made', version: w.version + 1 } }));
    const props = { workflow: workflow(more), live: workflow(more), names: [], runs, routines, onWanted: () => undefined, onSaved: () => undefined, onClose };
    mounted = await mount(h('div', null, h(flow.FlowPage, props), h(ui.ContextMenuHost), h(ui.ConfirmHost)));
    await settle();
    await click('flow-view-list');
  }
  /** The way back saves what is left to save. */
  const saved = async () => { await click('flow-back'); await settle(); return sent(); };

  it('moves the focused step with Alt+ArrowDown and saves the new order by itself', async () => {
    await open();
    $('workflow-step-a')!.focus();
    await press($('workflow-step-a')!, 'ArrowDown', { altKey: true });
    expect(document.activeElement).toBe($('workflow-step-a'));
    expect(workflows.save).not.toHaveBeenCalled();
    expect(await axeViolations($('flow-page')!)).toEqual([]);
    await vi.waitFor(() => expect(workflows.save).toHaveBeenCalledOnce());
    await settle();
    expect(sent().steps.map((s) => s.id)).toEqual(['b', 'a']);
    await click('flow-back');
    await settle();
    expect(onClose).toHaveBeenCalledOnce();
    expect(workflows.save).toHaveBeenCalledOnce();
  });

  it('keeps the focus on a step that moves into a branch', async () => {
    await open({ steps: [notify('a'), branch('b')] });
    $('workflow-step-a')!.focus();
    await press($('workflow-step-a')!, 'ArrowDown', { altKey: true });
    expect(document.activeElement).toBe($('workflow-step-a'));
    expect(ids((await saved()).steps)).toEqual([['b', ['a'], []]]);
  });

  it('saves the wish for the project folder', async () => {
    await open();
    expect($('workflow-in-folder')).toBeNull();
    await click('workflow-more');
    await click('workflow-in-folder');
    expect(await saved()).toMatchObject({ inProjectFolder: true });
  });

  it('has agents and terminals in one choice, and no answers for a terminal', async () => {
    await open({ steps: [{ kind: 'prompt', id: 'p', title: 'P', template: 'x', outputs: '', target: { kind: 'cell', profileId: 'c1' } }] });
    expect($('workflow-agent')!.textContent).toContain('Claude CLI');
    await click('workflow-step-more');
    expect($('workflow-outputs')).toBeNull();
    await click('workflow-agent');
    const groups = [...document.querySelectorAll('[role="listbox"] [role="group"]')];
    expect(groups.map((group) => [group.getAttribute('aria-label'), group.querySelectorAll('[role="option"]').length])).toEqual([[en('Agenci'), 2], ['In a terminal', 2]]);
    await click('select-option-unimux:reviewer');
    expect($('workflow-form-step')!.textContent).toContain(en('Odpowiedzi (nazwa: typ)'));
    expect((await saved()).steps[0]).toMatchObject({ target: { kind: 'agent', agentRef: 'unimux:reviewer' } });
  });

  it('builds a workflow with steps inside a branch', async () => {
    await open({ steps: [], name: '' });
    await click('flow-rename');
    await typeInto(field('workflow-name'), 'Review');
    await press(field('workflow-name'), 'Enter');
    await click('workflow-add');
    await click('workflow-add-prompt');
    // The keyboard is where the user writes next.
    expect(document.activeElement).toBe(field('workflow-template'));
    await typeInto(field('workflow-template'), 'Review {{branch}}.');
    await click('workflow-step-more');
    await typeInto(field('workflow-outputs'), 'risk: low|high');
    await click('workflow-add');
    await click('workflow-add-branch');
    await typeInto(field('workflow-expr'), 'risk == "high"');
    const id = document.querySelector<HTMLElement>('[data-testid^="workflow-add-then-"]')!.dataset.testid!;
    await click(id);
    await click('workflow-add-approval');
    await typeInto(field('workflow-text'), 'Go on?');
    expect(await axeViolations($('flow-page')!)).toEqual([]);
    const { steps, ...rest } = await saved();
    expect(rest).toMatchObject({ name: 'Review', inputs: ['branch'], trigger: 'manual' });
    expect(steps).toMatchObject([
      { kind: 'prompt', target: { kind: 'agent', agentRef: 'builtin:claude' }, template: 'Review {{branch}}.', outputs: 'risk: low|high' },
      { kind: 'branch', expr: 'risk == "high"', thenSteps: [{ kind: 'approval', text: 'Go on?' }], elseSteps: [] },
    ]);
  });

  it('removes a branch with the steps in it at once, and brings all of it back', async () => {
    await open({ steps: [notify('a'), branch('b', [notify('c')])] });
    await click('workflow-step-b');
    await click('workflow-step-remove');
    expect([$('workflow-step-b'), $('workflow-step-c')]).toEqual([null, null]);
    const { action } = toasts.toastRows().at(-1);
    expect(action.label).toBe(en('Cofnij'));
    // Something else was changed meanwhile: only the step comes back.
    await click('workflow-add');
    await click('workflow-add-notify');
    await act(async () => { action.onClick(); });
    const { steps } = await saved();
    expect(steps).toMatchObject([{ id: 'a' }, { id: 'b', thenSteps: [{ id: 'c' }] }, { kind: 'notify' }]);
  });

  it('keeps the focus in the list after a step was removed', async () => {
    await open({ steps: [notify('a'), branch('b', [notify('c')]), notify('d')] });
    const isFocused = (id: string) => { expect(document.activeElement).toBe($(id)); };
    const remove = async (id: string) => { await click(`workflow-step-${id}`); $('workflow-step-remove')!.focus(); await click('workflow-step-remove'); };
    await remove('a');
    isFocused('workflow-step-b');
    await remove('c');
    isFocused('workflow-step-b');
    await remove('b');
    isFocused('workflow-step-d');
    await remove('d');
    isFocused('workflow-add');
  });

  it('says where something is missing when the user wants to go on, not while they write', async () => {
    await open({ steps: [notify('a'), { kind: 'condition', id: 'c', title: 'C', expr: 'x' }] });
    await click('workflow-step-c');
    await typeInto(field('workflow-expr'), '');
    await vi.waitFor(() => expect($('flow-unsaved')).not.toBeNull());
    expect(field('workflow-expr').getAttribute('aria-invalid')).toBeNull();
    await click('workflow-step-a');
    await click('workflow-run');
    await settle();
    expect([workflows.save.mock.calls.length, workflows.run.mock.calls.length]).toEqual([0, 0]);
    expect($('workflow-step-c')!.getAttribute('aria-current')).toBe('true');
    expect([field('workflow-expr').getAttribute('aria-invalid'), document.activeElement]).toEqual(['true', field('workflow-expr')]);
    expect($('workflow-form-step')!.textContent).toContain(en('Niepoprawny warunek.'));
    await typeInto(field('workflow-expr'), 'x >');
    expect(field('workflow-expr').getAttribute('aria-invalid')).toBeNull();
    // What only the app finds comes to the one step that was changed.
    workflows.save.mockResolvedValue({ ok: false, error: 'Niepoprawny warunek.' });
    await click('workflow-run');
    await settle();
    expect(field('workflow-expr').getAttribute('aria-invalid')).toBe('true');
    expect(workflows.run).not.toHaveBeenCalled();
    await click('flow-back');
    expect(onClose).not.toHaveBeenCalled();
    await click('confirm-ok');
    await settle();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('lets a flow start by itself only after the user agreed to what that means', async () => {
    const isOn = () => store.getS().settings.routinesEnabled === true;
    await open();
    expect($('workflow-trigger-on')).toBeNull();
    await choose('workflow-trigger', 'routine');
    await choose('workflow-routine', 'r1');
    await click('workflow-trigger-on');
    expect(document.body.textContent).toContain('uses your subscription');
    expect(isOn()).toBe(false);
    await click('confirm-ok');
    await settle();
    expect(isOn()).toBe(true);
    expect($('workflow-trigger-on')).toBeNull();
    expect((await saved()).trigger).toBe('routine:r1');
  });

  it('never turns the automations on by saving', async () => {
    await open();
    await choose('workflow-trigger', 'routine');
    await choose('workflow-routine', 'r1');
    expect((await saved()).trigger).toBe('routine:r1');
    expect(store.getS().settings.routinesEnabled).toBeUndefined();
  });
});

describe('flows on the page of the automations', () => {
  async function show(list: Workflow[], runs: WorkflowRunState[] = []) {
    workflows.list.mockResolvedValue(list);
    workflows.runs.mockResolvedValue(runs);
    routines = list.length > 0 ? [nightly] : [];
    mounted = await mount(h('div', null, h(page.AutomationsPage), h(ui.ContextMenuHost), h(ui.ConfirmHost)));
    await settle();
  }

  it('lists the workflows with their trigger, steps and last run', async () => {
    await show(
      [workflow(), workflow({ id: 'v', name: 'Nightly check', trigger: 'routine:r1' }), workflow({ id: 'u', name: 'After CI', trigger: 'wait:ci' })],
      [runOf({ runId: 'new', status: 'stopped' }), runOf({ runId: 'old' })],
    );
    expect($('workflow-row-w')!.textContent).toContain('Manual \u00b7 Steps: 2');
    expect($('workflow-row-v')!.textContent).toContain('After: Nightly');
    expect($('workflow-row-u')!.textContent).toContain('After the event: ci');
    // A condition that was not met ended it: that is no success, so it has no mark.
    expect($('workflow-status-w')!.textContent).toContain('Stopped');
    expect($('workflow-status-w')!.querySelector('[data-testid="state-mark"]')).toBeNull();
    expect($('workflow-status-v')).toBeNull();
    expect($('automations-paused')).not.toBeNull();
    await click('workflow-open-w');
    expect(document.querySelectorAll('[data-testid^="workflow-run-row-"]')).toHaveLength(2);
    expect(await axeViolations(mounted!.container)).toEqual([]);
  });

  it('starts one by hand during a pause, which goes on for all others', async () => {
    const setHeld = (paused: boolean) => store.useStore.setState((st: any) => ({ s: { ...st.s, automation: { ...st.s.automation, paused } } }));
    mc.automation = vi.fn(async (_operation: string, { paused }: { paused: boolean }) => setHeld(paused));
    await show([workflow({ inputs: ['branch'], steps: [notify('a', '{{branch}}')] }), workflow({ id: 'v', name: 'Plain' })]);
    await act(async () => setHeld(true));
    try {
      await click('workflow-open-w');
      await click('workflow-open-v');
      await click('workflow-run-v');
      await click('workflow-run-w');
      await typeInto(field('workflow-var-branch'), 'main');
      await click('workflow-start');
      await settle();
      expect(workflows.run.mock.calls).toEqual([['v', {}], ['w', { branch: 'main' }]]);
      expect([store.getS().automation.paused, $('dialog-confirm'), $('dialog-workflow-vars')]).toEqual([true, null, null]);
    } finally { await act(async () => setHeld(false)); }
  });

  it('runs a workflow, with a question for its variables', async () => {
    await show([workflow({ inputs: ['branch'], steps: [notify('a', 'The branch to build: {{branch}}')] }), workflow({ id: 'v', name: 'Plain' })]);
    await click('workflow-open-w');
    await click('workflow-open-v');
    await click('workflow-run-v');
    expect(workflows.run).toHaveBeenCalledWith('v', {});
    await click('workflow-run-w');
    expect($('dialog-workflow-vars')!.textContent).toContain('The branch to build: ...');
    await typeInto(field('workflow-var-branch'), 'main');
    workflows.run.mockResolvedValue({ ok: false, error: 'Ten przepływ pracy już działa.' });
    await click('workflow-start');
    await settle();
    expect(workflows.run).toHaveBeenLastCalledWith('w', { branch: 'main' });
    expect(toasts.toastRows().at(-1).text).toBe('This automation is already running.');
    expect($('dialog-workflow-vars')).not.toBeNull();
    workflows.run.mockResolvedValue({ ok: true, runId: 'x' });
    await click('workflow-start');
    await settle();
    expect($('dialog-workflow-vars')).toBeNull();
  });

  it('shows the steps of a run and answers its approval', async () => {
    const steps: Step[] = [
      { kind: 'prompt', id: 'p', title: 'Look', target: { kind: 'agent', agentRef: 'builtin:claude' }, template: 'x', outputs: 'risk: low|high' },
      branch('b', [{ kind: 'approval', id: 'q', title: 'Ask', text: 'Risk {{risk}}?' }], [notify('never')]),
      notify('n'),
    ];
    const done = { status: 'completed' as const, startedAt: 1, endedAt: 2, notified: false };
    const waiting = runOf({
      steps, status: 'waitingApproval', currentStep: 'q', threadIds: { 'builtin:claude': 't' },
      log: [{ ...done, stepId: 'p', output: { risk: 'high', files: ['a', 'b'] } }, { ...done, stepId: 'b', output: true }, { stepId: 'q', status: 'running', startedAt: 3, notified: true, output: 'Risk high?' }],
    });
    await show([workflow()], [waiting]);
    const step = (id: string) => $(`workflow-run-step-x-${id}`);
    expect(step('p')!.textContent).toContain('risk: high');
    expect(step('p')!.textContent).toContain('files: a, b');
    // The row asks, right under its name, and says once that it waits.
    const row = $('workflow-row-w')!;
    expect(row.querySelector('.automation__body')!.firstElementChild).toBe($('workflow-approval-x-q'));
    expect($('workflow-approval-x-q')!.textContent).toContain('Risk high?');
    expect(row.textContent!.split('Risk high?')).toHaveLength(2);
    expect(row.textContent!.split(en('Czeka na zgodę'))).toHaveLength(2);
    expect($('workflow-status-w')!.querySelector<HTMLElement>('[data-testid="state-mark"]')!.dataset.state).toBe('ask');
    expect(row.querySelector('.ui-card')).toBeNull();
    // It goes on, so there is no other one to start.
    expect($('workflow-run-w')).toBeNull();
    await click('workflow-menu-w');
    expect([$('workflow-menu-run'), $('workflow-menu-stop')!.textContent, $('workflow-menu-edit') !== null]).toEqual([null, 'Stop', true]);
    await press($('workflow-menu-edit')!, 'Escape');
    expect(step('never')).toBeNull();
    expect(step('n')!.dataset.status).toBe('pending');
    expect($('workflow-thread-x-p')).not.toBeNull();
    expect(await axeViolations(mounted!.container)).toEqual([]);
    expect([$('workflow-reject-x-q'), $('workflow-approve-x-q')].map((button) => button!.textContent)).toEqual(['Deny', 'Allow']);
    await typeInto(field('workflow-note-x-q'), 'not today');
    $('workflow-reject-x-q')!.focus();
    await click('workflow-reject-x-q');
    expect(workflows.answerApproval).toHaveBeenCalledWith('x', 'q', false, 'not today');

    workflows.runs.mockResolvedValue([{ ...waiting, status: 'stopped', endedAt: 9, log: [...waiting.log.slice(0, 2), { ...waiting.log[2], status: 'rejected', note: 'not today' }] }]);
    await announce('workflows:run');
    expect($('workflow-approve-x-q')).toBeNull();
    expect(document.activeElement).toBe($('workflow-open-w'));
    expect($('workflow-run-w')).not.toBeNull();
    expect(step('q')!.textContent).toContain('not today');
    // The user said no: nothing was done.
    for (const id of ['workflow-status-w', 'workflow-run-status-x']) {
      expect($(id)!.textContent).toContain('Rejected');
      expect($(id)!.querySelector('[data-testid="state-mark"]')).toBeNull();
    }
    expect(step('n')!.dataset.status).toBe('skipped');
  });

  it('says in the language of the user why the answers of a step were not taken', async () => {
    const { answerProblems, EXPECTED } = await import(/* @vite-ignore */ `${base}routines/runText`);
    const note = 'problems: missing, must be a whole number\nrisk: must be one of: low, high\nsomething else';
    const failed = runOf({
      steps: [{ kind: 'prompt', id: 'p', title: 'Look', target: { kind: 'agent', agentRef: 'builtin:claude' }, template: 'x', outputs: 'problems: int' }],
      status: 'failed', endedAt: 2, error: 'Agent nie podał odpowiedzi w oczekiwanym formacie.', log: [{ stepId: 'p', status: 'failed', startedAt: 1, endedAt: 2, notified: false, note }],
    });
    await show([workflow()], [failed]);
    await click('workflow-open-w');
    expect($('workflow-run-step-x-p')!.textContent).toContain('problems: no answer (expected: a whole number)\nrisk: wrong answer (expected: one of: low, high)\nsomething else');
    const pl = (key: string, params: Record<string, string> = {}) => key.replace(/\{(\w+)\}/g, (_all, name) => params[name]);
    expect(answerProblems(note, pl)).toBe('problems: brak odpowiedzi (oczekiwano: liczba całkowita)\nrisk: zła odpowiedź (oczekiwano: jedno z: low, high)\nsomething else');
    // The words of the runner.
    const source = readFileSync('src-tauri/crates/unimux-routines/src/outputs.rs', 'utf8');
    for (const words of [...Object.keys(EXPECTED).map((text) => `"${text}"`), '"one of: {}"', '"{name}: must be {}"', '"{name}: missing, must be {}"']) expect(source).toContain(words);
  });

  it('opens on the question of a wanted run, also in another project', async () => {
    mc.features = async () => ({ agentMode: true });
    await (await import(/* @vite-ignore */ `${base}features`)).loadFeatures();
    const { openNotice } = await import(/* @vite-ignore */ `${base}openNotice`);
    const { forgetWanted } = await import(/* @vite-ignore */ `${base}routines/openRuns`);
    const steps: Step[] = [{ kind: 'approval', id: 'q', title: '', text: 'Go?' }];
    const waiting = runOf({ runId: 'old', workflowId: 'v', steps, status: 'waitingApproval', currentStep: 'q', log: [{ stepId: 'q', status: 'running', startedAt: 3, notified: true, output: 'Go?' }] });
    store.useStore.setState((st: any) => ({ s: { ...st.s, activeProjectId: 'z', projects: [...st.s.projects, { ...st.s.projects[0], id: 'z', name: 'Other' }] } }));
    openNotice({ kind: 'workflow', projectId: 'p', workflowId: 'v', runId: 'old' });
    expect([store.getS().activeProjectId, store.getUi().railView]).toEqual(['z', 'workflows']);
    await show([workflow(), workflow({ id: 'v', name: 'Release' })], [runOf({ runId: 'new' }), waiting]);
    expect($('workflow-open-v')!.getAttribute('aria-expanded')).toBe('true');
    // The question has the keyboard, so Enter decides nothing.
    expect(document.activeElement).toBe($('workflow-approval-old-q')!.querySelector('.workflow-approval__text'));
    expect(workflows.answerApproval).not.toHaveBeenCalled();
    await act(async () => { openNotice({ kind: 'workflow', projectId: 'p', workflowId: 'w' }); });
    expect(document.activeElement).toBe($('workflow-open-w'));
    await act(async () => { openNotice({ kind: 'workflow', projectId: 'p', workflowId: 'w', runId: 'gone' }); });
    expect(toasts.toastRows().at(-1).text).toBe('This run no longer exists.');
    await act(async () => { openNotice({ kind: 'workflow', projectId: 'gone', workflowId: 'w' }); });
    expect(toasts.toastRows().at(-1).text).toBe('The project of this automation no longer exists.');
    // A dialog that is open keeps the keyboard.
    const dialog = await mount(h(ui.Dialog, { open: true, title: 'Form', onClose: () => undefined }, h('input', { 'data-testid': 'form-field' })));
    $('form-field')!.focus();
    await act(async () => { openNotice({ kind: 'workflow', projectId: 'p', workflowId: 'v', runId: 'old' }); });
    expect($('workflow-open-v')!.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe($('form-field'));
    await dialog.unmount();
    forgetWanted();
  });

  it('tells of a wanted workflow that was removed, once the list is there', async () => {
    mc.features = async () => ({ agentMode: true });
    await (await import(/* @vite-ignore */ `${base}features`)).loadFeatures();
    const { openNotice } = await import(/* @vite-ignore */ `${base}openNotice`);
    const gone = ['This automation no longer exists.'];
    let answer = (_list: Workflow[]) => {};
    workflows.list.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    mounted = await mount(h('div', null, h(page.AutomationsPage)));
    await act(async () => { openNotice({ kind: 'workflow', projectId: 'p', workflowId: 'v' }); });
    expect(toasts.toastRows()).toEqual([]);
    await act(async () => { answer([workflow(), workflow({ id: 'v' })]); });
    await settle();
    expect(document.activeElement).toBe($('workflow-open-v'));
    expect(toasts.toastRows()).toEqual([]);
    // Also by the notification of a run that ended, which the page still has in its list.
    await mounted!.unmount();
    await show([workflow(), workflow({ id: 'v' })], [runOf({ runId: 'done', workflowId: 'v', status: 'completed' })]);
    workflows.list.mockResolvedValue([workflow()]);
    await announce('routines:changed');
    await act(async () => { openNotice({ kind: 'workflow', projectId: 'p', workflowId: 'v', runId: 'done' }); });
    expect(toasts.toastRows().map((row: any) => row.text)).toEqual(gone);
    // It is asked for no more.
    await mounted!.unmount();
    toasts.clearToasts();
    await show([workflow()]);
    expect(toasts.toastRows()).toEqual([]);
  });

  it('approves without a note, and tells when the run does not wait any more', async () => {
    const steps: Step[] = [{ kind: 'approval', id: 'q', title: '', text: 'Go?' }];
    await show([workflow()], [runOf({ steps, status: 'waitingApproval', currentStep: 'q', log: [{ stepId: 'q', status: 'running', startedAt: 3, notified: true, output: 'Go?' }] })]);
    workflows.answerApproval.mockResolvedValue({ ok: false });
    await click('workflow-approve-x-q');
    expect(workflows.answerApproval).toHaveBeenCalledWith('x', 'q', true, undefined);
    expect(toasts.toastRows().at(-1).text).toBe(en('Ten krok nie czeka już na decyzję.'));
    await click('workflow-menu-w');
    await click('workflow-menu-stop');
    expect(workflows.cancel).toHaveBeenCalledWith('x');
  });

  it('says in which folder a script ran', async () => {
    const steps: Step[] = [{ kind: 'script', id: 's', title: '', script: { argv: ['node'], projectId: 'p' } }];
    const log = [{ stepId: 's', status: 'completed' as const, startedAt: 1, endedAt: 2, notified: false, folder: 'C:/shop' }];
    await show([workflow()], [runOf({ steps, log, worktree: 'C:/shop-wt' })]);
    await click('workflow-open-w');
    expect($('workflow-run-folder-x-s')!.textContent).toBe('The script ran in the folder C:/shop.');
  });

  it('says that a run waits for the end of the pause or for the reset of a limit', async () => {
    const at = Date.now() + 3_600_000;
    await show([workflow(), workflow({ id: 'v' })], [
      runOf({ runId: 'limited', status: 'waitingTurn', waitsFor: { kind: 'limitReset', at } }),
      runOf({ runId: 'paused', workflowId: 'v', status: 'running', waitsFor: { kind: 'pauseEnd' } }),
    ]);
    await click('workflow-open-v');
    expect($('workflow-status-w')!.textContent).toMatch(/Limit until /);
    // Nobody works on the other one.
    expect($('workflow-row-v')!.querySelector('[data-testid="state-mark"]')).toBeNull();
    expect($('workflow-run-row-paused')!.textContent).toContain('Waiting for the automation pause to end');
    await click('workflow-menu-v');
    await click('workflow-menu-stop');
    expect(workflows.cancel).toHaveBeenCalledWith('paused');
  });

  it('says why a step in a cell does not go on', async () => {
    const steps = [{ kind: 'prompt', id: 'c', title: '', target: { kind: 'cell', profileId: 'claude', cellMode: 'reuse' }, template: 'Go.', outputs: '' }] as unknown as Step[];
    const log = [{ stepId: 'c', status: 'running' as const, startedAt: 3, notified: false }];
    const { useStore } = await import(/* @vite-ignore */ `${base}store`);
    const cell = (fields: object, status: string) => act(async () => useStore.setState((st: any) => {
      const [project, ...others] = st.s.projects;
      const tabs = [{ id: 'cells', name: 'T', layout: { cols: 1, rows: 1 }, cells: [{ id: 'k', profileId: 'c1', ...fields }] }];
      return { s: { ...st.s, projects: [{ ...project, tabs }, ...others] }, ui: { ...st.ui, statuses: { k: status } } };
    }));
    await show([workflow()], [runOf({ steps, status: 'waitingTurn', currentStep: 'c', threadIds: { c: 'cell:k' }, log })]);
    await click('workflow-open-w');
    const note = () => $('workflow-run-cell-x-c')?.textContent;
    await cell({ promptQueue: { items: [{ id: 'q', text: 'Go.', auto: true }] } }, 'working');
    expect(note()).toBe(en('Polecenie czeka w komórce, aż agent będzie mógł je przyjąć.'));
    await cell({ promptQueue: { items: [{ id: 'q', text: 'Go.', auto: true }], paused: 'typing' } }, 'waiting');
    expect(note()).toBe('The queue of the cell is paused: you are typing in the terminal. Resume it in the cell to send the prompt.');
    // The prompt a CLI without signals should start with waits for the user.
    await cell({ profileId: 'g1', promptQueue: { items: [{ id: 'other', text: 'Go.' }] } }, 'idle');
    expect(note()).toBe(en('Ten agent nie zgłasza, kiedy jest gotowy, więc polecenie czeka w kolejce komórki. Kliknij tam „Wyślij teraz”.'));
    await cell({}, 'working');
    expect(note()).toBeUndefined();
    await cell({}, 'waiting');
    expect(note()).toBe(en('Agent w komórce teraz nie pracuje. Jeśli o coś pyta, odpowiedz mu tam.'));
  });

  it('offers nothing in a run of a newer unimux', async () => {
    await show([workflow()], [runOf({ status: 'waitingApproval', currentStep: 'a', readOnly: true })]);
    // It asks for nothing that could be answered here, so it does not open by itself.
    expect($('workflow-run-row-x')).toBeNull();
    await click('workflow-open-w');
    expect($('workflow-approve-x-a')).toBeNull();
    expect($('workflow-menu-stop')).toBeNull();
  });

  it('restores an older version, copies and deletes', async () => {
    const old = workflow({ version: 1, name: 'Old name' });
    workflows.versions.mockResolvedValue([old]);
    await show([workflow({ version: 2, trigger: 'wait:ci' })]);
    await click('workflow-menu-w');
    await click('workflow-menu-versions');
    await settle();
    expect(await axeViolations($('dialog-workflow-versions')!)).toEqual([]);
    await click('workflow-restore-1');
    await settle();
    expect(workflows.save).toHaveBeenLastCalledWith(old);
    expect($('dialog-workflow-versions')).toBeNull();
    await click('workflow-menu-w');
    await click('workflow-menu-duplicate');
    expect(workflows.save).toHaveBeenLastCalledWith(expect.objectContaining({ id: '', name: 'Release (2)', trigger: 'manual' }));
    await click('workflow-menu-w');
    await click('workflow-menu-remove');
    expect(workflows.remove).not.toHaveBeenCalled();
    await click('confirm-ok');
    await settle();
    expect(workflows.remove).toHaveBeenCalledWith('w');
  });

  it('opens the editor with one of the ready flows, and follows changes made elsewhere', async () => {
    await show([]);
    await click('automation-new');
    await vi.waitFor(() => expect($('automation-new-review-before-commit')).not.toBeNull(), { timeout: 20_000 });
    await click('automation-new-review-before-commit');
    await settle();
    expect($('flow-rename')!.textContent).toBe('Review before a commit');
    // It is there at once, without a button that saves.
    expect(workflows.save).toHaveBeenCalledWith(expect.objectContaining({ id: '', projectId: 'p', name: 'Review before a commit', trigger: 'manual' }));
    workflows.list.mockResolvedValue([workflow()]);
    await click('flow-back');
    await announce('routines:changed');
    expect($('workflow-row-w')).not.toBeNull();
  });
});
