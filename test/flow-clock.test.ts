// @vitest-environment jsdom
// A flow that starts at a set time: a routine with the flow as its target. Hidden behind HAS_CLOCK, which is on here.
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Routine, RoutineView } from '../src/shared/routines';
import type { Workflow } from '../src/shared/workflows';
import { clockOf, clockRoutine, withoutClocks } from '../src/renderer/src/routines/canvas/clock';
import { mount, type Mounted } from './helpers/dom';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/routines/canvas/clock', async (original) => {
  const real = await original<typeof import('../src/renderer/src/routines/canvas/clock')>();
  return { ...real, HAS_CLOCK: true };
});
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }) }));

const save = vi.fn(async (_routine: Routine): Promise<{ ok: boolean; error?: string }> => ({ ok: true }));
const remove = vi.fn(async (_id: string) => ({ ok: true }));
const saveFlow = vi.fn(async (w: Workflow) => ({ ok: true, workflow: { ...w, id: w.id || 'made', version: w.version + 1 } }));
const mc = {
  platform: 'win32', workflows: { list: async () => [], runs: async () => [], save: saveFlow }, routines: { list: async () => [], save, remove }, waits: { list: async () => [] },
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
afterEach(async () => { await mounted?.unmount(); mounted = null; save.mockClear(); remove.mockClear(); saveFlow.mockClear(); });
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const click = (id: string) => act(async () => { $(id)!.click(); });
const wait = (ms: number) => act(async () => { await new Promise((resolve) => { setTimeout(resolve, ms); }); });
const choose = async (id: string, value: string) => { await click(id); await click(`select-option-${value}`); await wait(0); };
async function open(workflow: Workflow, routines: RoutineView[]): Promise<void> {
  mounted = await mount(h('div', null, h(flow.FlowPage, { workflow, live: workflow, names: [], runs: [], routines, onWanted: () => undefined, onSaved: () => undefined, onClose: () => undefined }), h(ui.ConfirmHost)));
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
    expect(clockOf([other, clock()], 'w')?.id).toBe('c');
    expect(clockOf([other], 'w')).toBeUndefined();
    expect(clockOf([clock()], '')).toBeUndefined();
    // One whose flow is gone keeps its row, so that the user can remove it.
    expect(withoutClocks([clock(), other], [{ id: 'w' }], true).map(({ id }) => id)).toEqual(['d']);
    expect(withoutClocks([clock(), other], [{ id: 'w' }], false)).toHaveLength(2);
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

  it('stays the start of the flow when it could not be removed', async () => {
    remove.mockResolvedValueOnce({ ok: false });
    await open(flowOf(), [clock()]);
    await choose('workflow-trigger', 'wait');
    expect($('workflow-wait')).toBeNull();
  });
});
