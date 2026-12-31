// @vitest-environment jsdom
// A flow that starts at a set time or by a webhook: a routine with the flow as its target.
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Routine, RoutineView } from '../src/shared/routines';
import type { Workflow } from '../src/shared/workflows';
import { clockOf, clockRoutine, othersOf, rowOf, withoutClocks } from '../src/renderer/src/routines/canvas/clock';
import { axeViolations, mount, typeInto, type Mounted } from './helpers/dom';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }) }));

const save = vi.fn(async (_routine: Routine): Promise<{ ok: boolean; error?: string; routine?: Routine }> => ({ ok: true }));
const list = vi.fn(async (): Promise<RoutineView[]> => []);
const remove = vi.fn(async (_id: string) => ({ ok: true }));
const hook = vi.fn(async (id: string) => ({ ok: true, url: `http://127.0.0.1:47615/run/${id}`, command: `unimux --run ${id}`, token: 'secret-token', port: 47615 }));
const saveFlow = vi.fn(async (w: Workflow) => ({ ok: true, workflow: { ...w, id: w.id || 'made', version: w.version + 1 } }));
const mc = {
  platform: 'win32', workflows: { list: async () => [], runs: async () => [], save: saveFlow }, routines: { list, save, remove, hook }, waits: { list: async () => [] },
  chat: { list: async () => [] }, catalog: { list: async () => [] }, on: () => () => undefined,
  applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined),
};
const flowOf = (more: Partial<Workflow> = {}): Workflow => ({ id: 'w', name: 'Morning', projectId: 'p', version: 3, trigger: 'manual', inputs: [], updatedAt: 0, steps: [{ kind: 'notify', id: 'a', title: '', text: 'x' }], ...more });
const clock = (more: Partial<Routine> = {}): RoutineView => ({ ...clockRoutine(flowOf(), { kind: 'daily', time: '08:00' }, undefined), id: 'c', ...more }) as RoutineView;

const base = '../src/renderer/src/';
let flow: any; let ui: any; let store: any; let h: any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  [flow, ui, store] = await loadInOrder(load, ['routines/canvas/FlowPage', 'ui', 'store']);
  h = (await import('react')).createElement;
  store.useStore.setState((st: any) => ({
    s: { ...st.s, activeProjectId: 'p', projects: [{ id: 'p', name: 'Shop', path: 'C:/shop', color: '#888', tabs: [], activeTabId: null, archive: [] }], settings: { ...st.s.settings, language: 'en' } },
  }));
}, 60000);

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; save.mockClear(); remove.mockClear(); hook.mockClear(); saveFlow.mockClear(); });
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const click = (id: string) => act(async () => { $(id)!.click(); });
const wait = (ms: number) => act(async () => { await new Promise((resolve) => { setTimeout(resolve, ms); }); });
const choose = async (id: string, value: string) => { await click(id); await click(`select-option-${value}`); await wait(0); };
const pageOf = (workflow: Workflow, routines: RoutineView[]) =>
  h('div', null, h(flow.FlowPage, { workflow, live: workflow, names: [], runs: [], routines, onWanted: () => undefined, onSaved: () => undefined, onClose: () => undefined }), h(ui.ConfirmHost));
async function open(workflow: Workflow, routines: RoutineView[]): Promise<void> {
  mounted = await mount(pageOf(workflow, routines));
  await click('flow-view-canvas');
  await wait(60);
  await click('flow-open-trigger');
}

describe('the clock of a flow', () => {
  it('is a routine with the flow as its target, off until the user turns it on', () => {
    const made = clockRoutine(flowOf(), { kind: 'daily', time: '09:00' }, undefined);
    expect(made).toMatchObject({ enabled: false, name: 'Morning', schedule: { kind: 'daily', time: '09:00' }, target: { kind: 'workflow', workflowId: 'w', projectId: 'p' } });
    const changed = clockRoutine(flowOf({ name: 'Evening' }), { kind: 'hourly', minute: 5 }, clock({ enabled: true, maxRunsPerDay: 3 }));
    expect(changed).toMatchObject({ id: 'c', enabled: true, maxRunsPerDay: 3, name: 'Evening', schedule: { kind: 'hourly', minute: 5 } });
  });

  it('belongs to its flow alone', () => {
    const other = clock({ id: 'd', target: { kind: 'workflow', workflowId: 'gone', projectId: 'p' } });
    expect(clockOf([other, clock()], flowOf())?.id).toBe('c');
    expect(clockOf([other], flowOf())).toBeUndefined();
    expect(clockOf([clock()], flowOf({ id: '' }))).toBeUndefined();
    // One whose flow is gone keeps its row, so that the user can remove it.
    expect(withoutClocks([clock(), other], [flowOf()]).map(({ id }) => id)).toEqual(['d']);
    // What a notification names: the row that stands for the clock.
    expect(['c', 'd', 'x'].map((id) => rowOf(id, [clock(), other], [flowOf()]))).toEqual(['w', 'd', 'x']);
  });

  it('is only the one with the name of the flow: any other has a name of the user and keeps its place in the list', async () => {
    const [weekdays, weekend] = ['Weekdays', 'Weekend'].map((name) => clock({ id: name, name }));
    const twin = clock({ id: 'twin' });
    const all = [weekdays, clock(), weekend, twin];
    const ids = (some: Routine[]) => some.map(({ id }) => id);
    expect(ids(withoutClocks(all, [flowOf()]))).toEqual(['Weekdays', 'Weekend', 'twin']);
    expect(ids(othersOf(all, flowOf()))).toEqual(['Weekdays', 'Weekend', 'twin']);
    expect([clockOf([weekdays], flowOf()), rowOf('Weekdays', all, [flowOf()])]).toEqual([undefined, 'Weekdays']);

    await open(flowOf({ steps: [{ kind: 'notify', id: 'a', title: '', text: '{{branch}}' }] }), [weekdays, weekend]);
    expect($('workflow-trigger')!.textContent).toBe('Manual');
    expect($('workflow-others')!.textContent).toBe('Also started by: Weekdays, Weekend');
    expect($('workflow-missing')!.textContent).toContain('branch');
    await choose('workflow-trigger', 'wait');
    expect(remove).not.toHaveBeenCalled();
  });

  it('is made when the user chooses it, after the flow was saved', async () => {
    await open(flowOf({ id: '', version: 0 }), []);
    await choose('workflow-trigger', 'clock');
    expect(saveFlow).toHaveBeenCalled();
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0][0]).toMatchObject({ enabled: false, target: { kind: 'workflow', workflowId: 'made', projectId: 'p' } });
  });

  it('shows its time on the first node and goes when the flow gets another start', async () => {
    await open(flowOf(), [clock()]);
    expect($('workflow-clock-time')).not.toBeNull();
    await choose('workflow-clock-kind', 'weekdays');
    expect(save.mock.calls[0][0]).toMatchObject({ id: 'c', schedule: { kind: 'weekdays', time: '08:00' } });
    await click('flow-close-trigger');
    expect($('flow-node-trigger')!.textContent).toContain('08:00');
    await click('flow-open-trigger');
    await choose('workflow-trigger', 'manual');
    expect(remove).toHaveBeenCalledWith('c');
  });

  it('has a webhook instead of a time, with its address and the variable of what comes with it', async () => {
    const asks = flowOf({ steps: [{ kind: 'notify', id: 'a', title: '', text: '{{payload}} on {{branch}}' }] });
    await open(asks, [clock()]);
    expect($('workflow-missing')!.textContent).toBe('When it starts by itself, nobody gives: payload, branch.');
    await choose('workflow-trigger', 'hook');
    // The same routine, so that nothing it ran is lost.
    expect(remove).not.toHaveBeenCalled();
    expect(save.mock.calls[0][0]).toMatchObject({ id: 'c', schedule: { kind: 'webhook' }, target: { kind: 'workflow', workflowId: 'w' } });

    await mounted!.unmount();
    await open(asks, [clock({ schedule: { kind: 'webhook' }, enabled: true })]);
    expect($('workflow-trigger')!.textContent).toBe('Webhook');
    expect([$('workflow-clock-kind'), hook.mock.calls.at(-1)]).toEqual([null, ['c']]);
    expect($('routine-hook-url')!.textContent).toContain('http://127.0.0.1:47615/run/c');
    expect($('flow-page')!.textContent).toContain('What the call sends is in the variable {{payload}}.');
    expect($('workflow-missing')!.textContent).toBe('When it starts by itself, nobody gives: branch.');
    expect(document.body.innerHTML).not.toContain('secret-token');
    expect(await axeViolations($('flow-page')!)).toEqual([]);
    await click('flow-close-trigger');
    expect($('flow-node-trigger')!.textContent).toContain('When its webhook is called');
  });

  it('keeps what is typed while a save goes on, and saves the last of it on what was saved before', async () => {
    const answers: ((value: { ok: boolean; routine?: Routine }) => void)[] = [];
    save.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    const old = clock({ schedule: { kind: 'monthly', day: 1, time: '08:00' }, updatedAt: 1 });
    await open(flowOf(), [old]);
    const time = $('workflow-clock-time')!.querySelector('input') ?? $<HTMLInputElement>('workflow-clock-time')!;
    for (const value of ['09:00', '09:30', '09:45']) await typeInto(time as HTMLInputElement, value);
    expect([save.mock.calls.length, (time as HTMLInputElement).value]).toEqual([1, '09:45']);
    await act(async () => answers[0]({ ok: true, routine: { ...save.mock.calls[0][0], updatedAt: 2 } }));
    expect(save.mock.calls.map(([routine]) => [routine.updatedAt, routine.schedule])).toEqual([
      [1, { kind: 'monthly', day: 1, time: '09:00' }], [2, { kind: 'monthly', day: 1, time: '09:45' }],
    ]);
    await act(async () => answers[1]({ ok: true, routine: { ...save.mock.calls[1][0], updatedAt: 3 } }));
    // The list of before does not bring the old time back.
    expect((time as HTMLInputElement).value).toBe('09:45');
    save.mockImplementation(async () => ({ ok: true }));
  });

  it('is turned on as it was saved last, also before the page has read that', async () => {
    store.useStore.setState((st: any) => ({ s: { ...st.s, settings: { ...st.s.settings, routinesEnabled: true } } }));
    await open(flowOf(), [clock({ updatedAt: 1 })]);
    list.mockResolvedValue([clock({ updatedAt: 2, schedule: { kind: 'daily', time: '10:15' } })]);
    await click('workflow-trigger-on');
    await wait(0);
    expect(save.mock.calls.at(-1)![0]).toMatchObject({ id: 'c', enabled: true, updatedAt: 2, schedule: { time: '10:15' } });
    list.mockResolvedValue([]);
  });

  it('stays the start of the flow when it could not be removed', async () => {
    remove.mockResolvedValueOnce({ ok: false });
    await open(flowOf(), [clock()]);
    await choose('workflow-trigger', 'wait');
    expect($('workflow-wait')).toBeNull();
  });
});
