// @vitest-environment jsdom
// The canvas of a flow (1.3.1) as the user has it: built with the mouse and with the keyboard, saved by itself, run from its nodes.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEntry } from '../src/shared/catalog';
import { translate } from '../src/shared/i18n';
import type { Step, Workflow, WorkflowRunState } from '../src/shared/workflows';
import { insertStep, moveStep, removeStep } from '../src/shared/workflows';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));

type Answer = { ok: boolean; error?: string; missing?: string[]; workflow?: Workflow; runId?: string };
const call = () => vi.fn<(...args: any[]) => Promise<Answer>>();
const workflows = { list: vi.fn(async () => [] as Workflow[]), runs: vi.fn(async () => [] as WorkflowRunState[]), versions: vi.fn(async () => []), save: call(), run: call(), runStep: call(), retry: call(), cancel: call(), remove: call(), answerApproval: call() };
const agents = [{ agentRef: 'builtin:claude', scope: 'builtin', problems: [], editable: false, def: { name: 'claude', description: '' } }] as unknown as AgentEntry[];
const listeners = new Map<string, Set<() => void>>();
const mc = {
  platform: 'win32', workflows, routines: { list: async () => [], history: async () => [] }, waits: { list: async () => [] }, chat: { list: async () => [] }, catalog: { list: async () => agents },
  applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined),
  on: (channel: string, cb: () => void) => { const set = listeners.get(channel) ?? new Set(); listeners.set(channel, set.add(cb)); return () => set.delete(cb); },
};
const announce = (channel: string) => act(async () => { for (const cb of listeners.get(channel) ?? []) cb(); });
const en = (key: string, params?: Record<string, string | number>) => translate('en', key as never, params);

const note = (id: string): Step => ({ kind: 'notify', id, title: id.toUpperCase(), text: `text of ${id}` });
const ask = (id: string, template = `do ${id}`): Step => ({ kind: 'prompt', id, title: id.toUpperCase(), target: { kind: 'agent', agentRef: 'builtin:claude' }, template, outputs: '' });
const branch = (id: string, thenSteps: Step[] = [], elseSteps: Step[] = []): Step => ({ kind: 'branch', id, title: id.toUpperCase(), expr: 'ok', thenSteps, elseSteps });
const flowOf = (steps: Step[], more: Partial<Workflow> = {}): Workflow => ({ id: 'w', name: 'Release', projectId: 'p', version: 3, trigger: 'manual', inputs: [], updatedAt: 0, steps, ...more });
const runOf = (steps: Step[], more: Partial<WorkflowRunState> = {}): WorkflowRunState => ({
  runId: 'x', workflowId: 'w', workflowVersion: 3, projectId: 'p', steps, vars: {}, cursor: [0], status: 'completed', log: [], startedAt: 1000, retryUsed: false, resent: false, threadIds: {}, ...more,
});
const did = (stepId: string, status: 'running' | 'completed' | 'failed' = 'completed', more: object = {}) => ({ stepId, status, startedAt: 1, notified: true, ...more });

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let page: any; let flow: any; let onFlow: any; let ui: any; let store: any; let toasts: any; let react: any; let h: any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  [page, flow, onFlow, ui, store, toasts] = await loadInOrder(load, ['routines/AutomationsPage', 'routines/canvas/FlowPage', 'routines/canvas/runOnFlow', 'ui', 'store', 'ui/Toast']);
  react = await import('react');
  h = react.createElement;
}, 60000);

let mounted: Mounted | null = null;
beforeEach(() => {
  for (const one of [workflows.run, workflows.runStep, workflows.retry, workflows.cancel, workflows.remove]) one.mockReset().mockResolvedValue({ ok: true });
  workflows.save.mockReset().mockImplementation(async (w: Workflow) => ({ ok: true, workflow: { ...w, id: w.id || 'made', version: w.version + 1 } }));
  workflows.list.mockResolvedValue([]);
  workflows.runs.mockResolvedValue([]);
  store.useStore.setState((st: any) => ({
    s: { ...st.s, activeProjectId: 'p', projects: [{ id: 'p', name: 'Shop', path: 'C:/shop', color: '#888', tabs: [], activeTabId: null, archive: [] }], settings: { ...st.s.settings, language: 'en', routinesEnabled: undefined } },
  }));
});
afterEach(async () => { await mounted?.unmount(); mounted = null; toasts.clearToasts(); });

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const click = (id: string) => act(async () => { $(id)!.click(); });
const field = (id: string) => ($(id)!.matches('input, textarea') ? $(id)! : $(id)!.querySelector('input, textarea')!) as HTMLInputElement;
const wait = (ms: number) => act(async () => { await new Promise((resolve) => { setTimeout(resolve, ms); }); });
const sent = (): Workflow => workflows.save.mock.calls.at(-1)![0];

const onClose = vi.fn();
const drawings = vi.fn();
const tree = (workflow: Workflow, runs: WorkflowRunState[] = [], live: Workflow = workflow) => h('div', null,
  h(react.Profiler, { id: 'flow', onRender: drawings }, h(flow.FlowPage, { workflow, live, names: [], runs, routines: [], onWanted: () => undefined, onSaved: () => undefined, onClose })), h(ui.ContextMenuHost), h(ui.ConfirmHost));
async function open(steps: Step[], runs: WorkflowRunState[] = [], more: Partial<Workflow> = {}): Promise<void> {
  onClose.mockReset();
  mounted = await mount(tree(flowOf(steps, more), runs));
  await click('flow-view-canvas');
  // The first look is there.
  await wait(60);
}
const world = () => document.querySelector<HTMLElement>('.flow-canvas__world')!.style.transform;
const node = (id: string) => $(`flow-node-${id}`)!;
const place = (id: string): [number, number] => node(id).style.transform.match(/-?[\d.]+/g)!.map(Number) as [number, number];

/** The hand: from the body of a node by so many pixels of the screen. */
async function drag(id: string, dx: number, dy: number, isLetGo = true): Promise<void> {
  const body = $(`flow-open-${id}`)!;
  const fire = (type: string, x: number, y: number) => act(async () => { body.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, clientX: x, clientY: y })); });
  await fire('pointerdown', 300, 300);
  await fire('pointermove', 300 + dx / 2, 300 + dy / 2);
  await fire('pointermove', 300 + dx, 300 + dy);
  if (!isLetGo) return;
  await fire('pointerup', 300 + dx, 300 + dy);
  // The browser sends it after a drag too.
  await act(async () => { body.click(); });
}
const zoomNow = () => Number(world().match(/scale\(([\d.]+)\)/)![1]);

describe('a first flow', () => {
  it('is there after one press, some words and another press', async () => {
    mounted = await mount(h('div', null, h(page.AutomationsPage), h(ui.ContextMenuHost), h(ui.ConfirmHost)));
    await wait(0);
    await click('automations-build');
    await wait(60);
    if (!$('flow-canvas')) await click('flow-view-canvas');
    // The keyboard is in the field that wants the words.
    expect(document.activeElement).toBe(field('workflow-template'));
    expect(node('trigger')).not.toBeNull();
    expect(await axeViolations($('flow-page')!)).toEqual([]);
    await typeInto(field('workflow-template'), 'Check the links, please');
    await click('flow-start');
    await wait(0);
    expect(sent()).toMatchObject({ id: '', projectId: 'p', name: 'Check the links, please', trigger: 'manual', steps: [{ kind: 'prompt', target: { agentRef: 'builtin:claude' }, template: 'Check the links, please' }] });
    expect(workflows.run).toHaveBeenCalledWith('made', {});
    expect(workflows.save).toHaveBeenCalledOnce();
    await click('flow-back');
    await wait(0);
  });

  it('offers the ready ones while nothing was written, and one of them is saved at once', async () => {
    mounted = await mount(h('div', null, h(page.AutomationsPage), h(ui.ContextMenuHost), h(ui.ConfirmHost)));
    await wait(0);
    await click('automations-build');
    await vi.waitFor(() => expect($('flow-ready')).not.toBeNull(), { timeout: 20_000 });
    await click('flow-ready-review-before-commit');
    await wait(0);
    expect($('flow-ready')).toBeNull();
    expect(sent()).toMatchObject({ name: 'Review before a commit', steps: [{ kind: 'prompt' }, { kind: 'branch' }] });
    // Nothing starts by itself with it.
    expect(sent().trigger).toBe('manual');
    await click('flow-back');
    await wait(0);
  });
});

describe('the canvas with the mouse', () => {
  it('puts a step on the line whose plus was pressed', async () => {
    const steps = [note('a'), branch('b', [], [note('c')]), note('d')];
    await open(steps);
    await click('flow-add-1.thenSteps.0');
    await click('workflow-add-approval');
    await typeInto(field('workflow-text'), 'Go?');
    await vi.waitFor(() => expect(workflows.save).toHaveBeenCalled(), { timeout: 3000 });
    const added = (sent().steps[1] as Extract<Step, { kind: 'branch' }>).thenSteps[0];
    expect(sent().steps).toEqual(insertStep(steps, [1, 'thenSteps', 0], added));
    expect(added).toMatchObject({ kind: 'approval', text: 'Go?' });
  });

  it('moves a step to the line it is dropped on, as the list does, and opens nothing by it', async () => {
    const steps = [note('a'), branch('b', [], [note('c')]), note('d')];
    await open(steps);
    const plus = document.querySelector<HTMLElement>('[data-plus="1.thenSteps.0"]')!.style.transform.match(/-?[\d.]+/g)!.map(Number);
    // The hand holds the node at 300, 300 of the screen.
    const [, x, y, zoom] = world().match(/translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/)!.map(Number);
    await drag('a', plus[0] * zoom + x - 300, plus[1] * zoom + y - 300);
    expect($('flow-form-a')).toBeNull();
    await vi.waitFor(() => expect(workflows.save).toHaveBeenCalled(), { timeout: 3000 });
    expect(sent().steps).toEqual(moveStep(steps, [0], [1, 'thenSteps', 0]));
    expect(sent().layout).toBeUndefined();
  });

  it('puts a step elsewhere on the ground without a change of the flow, and tidies up again', async () => {
    const steps = [note('a'), note('b')];
    await open(steps);
    const [x, y] = place('b');
    await drag('b', 60, 240);
    expect($('flow-form-b')).toBeNull();
    await vi.waitFor(() => expect(workflows.save).toHaveBeenCalled(), { timeout: 3000 });
    const zoom = zoomNow();
    const { layout } = sent();
    expect(sent().steps).toEqual(steps);
    expect(Math.abs(layout!.b.x - (x + 60 / zoom))).toBeLessThanOrEqual(4);
    expect(Math.abs(layout!.b.y - (y + 240 / zoom))).toBeLessThanOrEqual(4);
    await vi.waitFor(() => expect(place('b')).toEqual([layout!.b.x, layout!.b.y]));
    await click('flow-tidy');
    await vi.waitFor(() => expect(place('b')).toEqual([x, y]));
    // Escape puts a held step back.
    await drag('b', 60, 240, false);
    expect(place('b')).not.toEqual([x, y]);
    await press($('flow-open-b')!, 'Escape');
    expect(place('b')).toEqual([x, y]);
  });

  it('draws nothing anew in React while the camera moves or a step is held', async () => {
    await open(Array.from({ length: 100 }, (_, i) => note(`s${i}`)));
    const canvas = $('flow-canvas')!;
    drawings.mockClear();
    const before = world();
    for (let i = 0; i < 30; i++) {
      canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 9, deltaY: 4 }));
      await new Promise((resolve) => { requestAnimationFrame(resolve); });
    }
    const moved = world();
    expect(moved).not.toBe(before);
    canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100, ctrlKey: true, clientX: 200, clientY: 200 }));
    await new Promise((resolve) => { setTimeout(resolve, 200); });
    expect(world()).not.toBe(moved);
    await drag('s1', 80, 90, false);
    const held = place('s1');
    expect(drawings).not.toHaveBeenCalled();
    await press($('flow-open-s1')!, 'Escape');
    expect(place('s1')).not.toEqual(held);
  });
});

describe('the canvas with the keyboard', () => {
  it('builds, moves, opens, removes and brings back without a mouse', async () => {
    const steps = [ask('a'), branch('b', [note('c')]), note('d')];
    await open(steps);
    const at = () => document.activeElement?.getAttribute('data-testid');
    $('flow-open-trigger')!.focus();
    const go = async (key: string, init: KeyboardEventInit = {}) => { await press(document.activeElement!, key, init); };
    await go('ArrowRight');
    expect(at()).toBe('flow-open-a');
    // Only the node the keys are on, with its buttons, is in the way of Tab.
    expect([...document.querySelectorAll('.flow-canvas [tabindex="0"]')].map((el) => el.getAttribute('data-testid'))).toEqual(['flow-open-a', 'flow-try-a', 'flow-add-1']);
    await go('ArrowRight');
    await go('ArrowRight');
    expect(at()).toBe('flow-open-c');
    await go('ArrowRight');
    expect(at()).toBe('flow-open-d');
    // Enter presses the button that has the keyboard.
    await click('flow-open-d');
    expect(document.activeElement).toBe(field('workflow-text'));
    await go('Escape');
    expect([at(), $('flow-form-d')]).toEqual(['flow-open-d', null]);
    await go('ArrowLeft', { altKey: true });
    expect(at()).toBe('flow-open-d');
    await go('Delete');
    expect($('flow-node-d')).toBeNull();
    const heir = at();
    expect(heir).toBe('flow-open-b');
    await act(async () => { toasts.toastRows().at(-1).action.onClick(); });
    expect(at()).toBe('flow-open-d');
    await vi.waitFor(() => expect(workflows.save).toHaveBeenCalled(), { timeout: 3000 });
    expect(sent().steps).toEqual(moveStep(steps, [2], [1, 'elseSteps', 0]));
    // Back to how it was, and forth.
    await go('z', { ctrlKey: true });
    await vi.waitFor(() => expect(workflows.save).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(sent().steps).toEqual(steps);
    expect(await axeViolations($('flow-page')!)).toEqual([]);
  });

  it('zooms with + and -, and 0 shows all of it', async () => {
    await open([note('a')]);
    $('flow-open-a')!.focus();
    const start = zoomNow();
    await press($('flow-open-a')!, '-');
    await vi.waitFor(() => expect(zoomNow()).toBeCloseTo(0.8, 3));
    await press($('flow-open-a')!, '+');
    await vi.waitFor(() => expect(zoomNow()).toBeCloseTo(1, 3));
    await press($('flow-open-a')!, '0');
    await vi.waitFor(() => expect(zoomNow()).toBeCloseTo(start, 3));
    // In a field they are only letters.
    await click('flow-open-a');
    await wait(400);
    const now = world();
    await press(field('workflow-text'), '-');
    await wait(60);
    expect(world()).toBe(now);
  });
});

describe('a run on the canvas', () => {
  const steps = [ask('a'), ask('f'), note('n')];
  const failed = runOf(steps, {
    status: 'failed', endedAt: 9, currentStep: 'f', threadIds: { 'builtin:claude': 't' }, error: 'Agent nie podał odpowiedzi w oczekiwanym formacie.',
    log: [did('a', 'completed', { output: { risk: 'low' } }), did('f', 'failed', { note: 'problems: missing, must be a whole number' })],
  });

  it('shows what every step did, why one failed, and goes on from there', async () => {
    await open(steps, [failed]);
    expect(['a', 'f', 'n'].map((id) => node(id).dataset.status)).toEqual(['completed', 'failed', 'skipped']);
    expect(await axeViolations($('flow-page')!)).toEqual([]);
    await click('flow-open-a');
    expect($('workflow-result-a')!.textContent).toContain('risk: low');
    await click('flow-open-f');
    expect($('workflow-result-f')!.textContent).toContain('problems: no answer (expected: a whole number)');
    // What was put right first is saved first.
    await typeInto(field('workflow-template'), 'say how many problems');
    await click('workflow-retry-f');
    await wait(0);
    expect(workflows.retry).toHaveBeenCalledWith('x');
    expect(sent().steps[1]).toMatchObject({ template: 'say how many problems' });
    expect(workflows.save.mock.invocationCallOrder[0]).toBeLessThan(workflows.retry.mock.invocationCallOrder[0]);
    // The states can be put away.
    await click('flow-shown-hide');
    expect(node('f').dataset.status).toBeUndefined();
  });

  it('takes the last word of a step that was done twice', async () => {
    await open(steps, [{ ...failed, status: 'running', endedAt: undefined, error: undefined, log: [...failed.log, did('f', 'running')] }]);
    expect(['a', 'f', 'n'].map((id) => node(id).dataset.status)).toEqual(['completed', 'running', 'pending']);
    // Nothing else can be started, only this one stopped.
    expect([$('flow-start'), $<HTMLButtonElement>('flow-try-a')!.disabled]).toEqual([null, true]);
    await click('flow-stop');
    expect(workflows.cancel).toHaveBeenCalledWith('x');
  });

  it('tries one step, and asks for what no run has given yet', async () => {
    await open(steps);
    expect([$('flow-try-a'), $('flow-try-n')].map(Boolean)).toEqual([true, false]);
    workflows.runStep.mockResolvedValueOnce({ ok: false, missing: ['branch'] });
    await click('flow-try-a');
    await wait(0);
    expect(workflows.runStep).toHaveBeenLastCalledWith('w', 'a', undefined);
    await typeInto(field('workflow-var-branch'), 'main');
    await click('workflow-start');
    await wait(0);
    expect(workflows.runStep).toHaveBeenLastCalledWith('w', 'a', { branch: 'main' });
    expect($('dialog-workflow-vars')).toBeNull();
    await mounted!.rerender(tree(flowOf(steps), [runOf(steps, { onlyStep: 'a', status: 'waitingTurn', currentStep: 'a', log: [did('a', 'running')] })]));
    expect($('flow-shown')!.textContent).toContain(en('Tylko ten krok'));
    expect(['a', 'f', 'n'].map((id) => node(id).dataset.status)).toEqual(['running', undefined, undefined]);
  });

  it('brings up the question of a step, and lists the runs beside the canvas', async () => {
    const asked = [ask('a'), { kind: 'approval', id: 'q', title: '', text: 'Go?' } as Step];
    await open(asked, [runOf(asked, { status: 'waitingApproval', currentStep: 'q', log: [did('a'), did('q', 'running', { output: 'Go on with 3 files?' })] })]);
    expect($('flow-form-q')!.textContent).toContain('Go on with 3 files?');
    await click('flow-runs-open');
    expect($('flow-run-x')!.getAttribute('aria-expanded')).toBe('true');
    expect($('flow-runs')!.querySelectorAll('.workflow-run-step')).toHaveLength(2);
    expect(await axeViolations($('flow-page')!)).toEqual([]);
    await click('workflow-approve-x-q');
    expect(workflows.answerApproval).toHaveBeenCalledWith('x', 'q', true, undefined);
  });
});

describe('what a run says about the steps', () => {
  const steps = [branch('b', [note('yes')], [note('no')]), note('end')];

  it('leaves out the way that a branch did not take', () => {
    const run = runOf(steps, { status: 'running', log: [did('b', 'completed', { output: true }), did('yes', 'running')] });
    const states = onFlow.stepStates(run);
    expect(['b', 'yes', 'no', 'end'].map((id) => states.get(id).status)).toEqual(['completed', 'running', 'skipped', 'pending']);
    expect([onFlow.hasPassed(states, 'trigger', 'b'), onFlow.hasPassed(states, 'b', 'yes'), onFlow.hasPassed(states, 'b', 'no'), onFlow.hasPassed(states, 'yes', 'end')]).toEqual([true, true, false, false]);
  });

  it('shows by itself a run that goes on, else only one that failed last', () => {
    const [open, failed, done] = [runOf(steps, { runId: 'o', status: 'running' }), runOf(steps, { runId: 'f', status: 'failed' }), runOf(steps, { runId: 'd' })];
    expect(onFlow.usualRun([done, open])?.runId).toBe('o');
    expect(onFlow.usualRun([failed, done])?.runId).toBe('f');
    expect(onFlow.usualRun([done, failed])).toBeNull();
  });

  it('goes on only from a run that failed here, not from one it may only read', () => {
    const failed = runOf(steps, { status: 'failed', log: [did('b'), did('yes', 'failed')] });
    expect(onFlow.failedStep(failed)).toBe('yes');
    expect(onFlow.failedStep({ ...failed, readOnly: true })).toBeNull();
    expect(onFlow.failedStep({ ...failed, status: 'completed' })).toBeNull();
  });
});

describe('a flow that saves itself', () => {
  it('names the version it goes on with, until a run has begun with it', async () => {
    await open([ask('a')]);
    const change = async (text: string) => {
      const count = workflows.save.mock.calls.length;
      if (!$('workflow-template')) await click('flow-open-a');
      await typeInto(field('workflow-template'), text);
      await vi.waitFor(() => expect(workflows.save).toHaveBeenCalledTimes(count + 1), { timeout: 3000 });
      await wait(0);
      return workflows.save.mock.calls.at(-1)![1];
    };
    expect(await change('one')).toBeUndefined();
    expect(await change('two')).toBe(4);
    await click('flow-start');
    await wait(0);
    expect(await change('three')).toBeUndefined();
  });

  it('shows what an agent changed meanwhile, but never over work of the user', async () => {
    await open([ask('a')]);
    const theirs = flowOf([ask('a', 'theirs')], { version: 4 });
    await mounted!.rerender(tree(flowOf([ask('a')]), [], theirs));
    expect(node('a').textContent).toContain('theirs');
    await click('flow-open-a');
    await typeInto(field('workflow-template'), 'mine');
    await mounted!.rerender(tree(flowOf([ask('a')]), [], flowOf([ask('a', 'other')], { version: 5 })));
    expect(field('workflow-template').value).toBe('mine');
  });

  it('shows an older version that was taken back, also one that it saved itself', async () => {
    await open([ask('a', 'first')]);
    await click('flow-open-a');
    await typeInto(field('workflow-template'), 'second');
    await vi.waitFor(() => expect(workflows.save).toHaveBeenCalled(), { timeout: 3000 });
    await wait(0);
    await mounted!.rerender(tree(flowOf([ask('a', 'first')]), [], flowOf([ask('a', 'first')], { version: 5 })));
    expect(field('workflow-template').value).toBe('first');
  });

  it('saves what was just written when the page goes', async () => {
    await open([ask('a')]);
    await click('flow-open-a');
    await typeInto(field('workflow-template'), 'last words');
    await mounted!.unmount();
    mounted = null;
    expect(sent().steps[0]).toMatchObject({ template: 'last words' });
  });

  it('is open again when the user comes back from a chat it led to', async () => {
    workflows.list.mockResolvedValue([flowOf([ask('a')])]);
    const shown = () => h('div', null, h(page.AutomationsPage), h(ui.ContextMenuHost), h(ui.ConfirmHost));
    mounted = await mount(shown());
    await wait(0);
    await click('workflow-menu-w');
    await click('workflow-menu-edit');
    expect($('flow-page')).not.toBeNull();
    await mounted.unmount();
    mounted = await mount(shown());
    await wait(0);
    expect($('flow-page')).not.toBeNull();
    // Gone meanwhile: back to the list, and it is said.
    workflows.list.mockResolvedValue([]);
    await announce('routines:changed');
    await wait(0);
    expect($('flow-page')).toBeNull();
    expect(toasts.toastRows().at(-1).text).toBe(en('Tej automatyzacji już nie ma.'));
  });
});

it('has the same steps in both views', async () => {
  const steps = [ask('a'), branch('b', [note('c')]), note('d')];
  await open(steps);
  await click('flow-open-a');
  await click('workflow-step-remove');
  await click('flow-view-list');
  expect([...document.querySelectorAll<HTMLElement>('[data-step]')].map((el) => el.dataset.step)).toEqual(['b', 'c', 'd']);
  await click('flow-view-canvas');
  expect([...document.querySelectorAll<HTMLElement>('[data-flow-node]')].map((el) => el.dataset.flowNode)).toEqual(['trigger', 'b', 'c', 'd']);
  await vi.waitFor(() => expect(workflows.save).toHaveBeenCalled(), { timeout: 3000 });
  expect(sent().steps).toEqual(removeStep(steps, [0]));
});
