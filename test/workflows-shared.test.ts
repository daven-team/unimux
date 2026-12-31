// test/workflows-shared.test.ts
import { describe, expect, it } from 'vitest';
import { insertStep, moveStep, newStep, normalizeWorkflow, removeStep, type Step } from '../src/shared/workflows';

const notify = (id: string): Step => ({ kind: 'notify', id, title: id, text: '' });
const ids = (steps: Step[]): unknown[] => steps.map((s) => (s.kind === 'branch' ? [s.id, ids(s.thenSteps), ids(s.elseSteps)] : s.id));

describe('workflow tree edits', () => {
  const steps = [{ kind: 'notify', id: 'a', title: 'A', text: '' }, { kind: 'branch', id: 'b', title: 'B', expr: 'x', thenSteps: [], elseSteps: [] }] as any;
  it('moves a step into a branch and back', () => {
    const inside = moveStep(steps, [0], [1, 'thenSteps', 0]);
    expect(inside.map((s: any) => s.id)).toEqual(['b']);
    expect((inside[0] as any).thenSteps[0].id).toBe('a');
    expect(moveStep(inside, [0, 'thenSteps', 0], [1]).map((s: any) => s.id)).toEqual(['b', 'a']);
  });
  it('inserts and removes', () => {
    expect(removeStep(insertStep(steps, [2], { kind: 'notify', id: 'c', title: 'C', text: '' } as any), [0]).map((s: any) => s.id)).toEqual(['b', 'c']);
  });
  it('normalizes', () => expect(normalizeWorkflow({ id: 'w' })).toBeNull());

  it('puts a moved step in front of the step that was at the target path', () => {
    const list = ['a', 'b', 'c'].map(notify);
    expect(ids(moveStep(list, [0], [2]))).toEqual(['b', 'a', 'c']);
    expect(ids(moveStep(list, [0], [3]))).toEqual(['b', 'c', 'a']);
    expect(ids(moveStep(list, [2], [0]))).toEqual(['c', 'a', 'b']);
    expect(ids(moveStep(list, [1], [1]))).toEqual(['a', 'b', 'c']);
    expect(ids(moveStep(list, [1], [2]))).toEqual(['a', 'b', 'c']);
    expect(ids(list)).toEqual(['a', 'b', 'c']);
  });

  it('moves between the two blocks of a branch', () => {
    const tree: Step[] = [{ kind: 'branch', id: 'b', title: 'B', expr: 'x', thenSteps: [notify('t1'), notify('t2')], elseSteps: [notify('e')] }];
    expect(ids(moveStep(tree, [0, 'thenSteps', 0], [0, 'elseSteps', 1]))).toEqual([['b', ['t2'], ['e', 't1']]]);
    expect(ids(moveStep(tree, [0, 'thenSteps', 0], [0, 'thenSteps', 2]))).toEqual([['b', ['t2', 't1'], ['e']]]);
    expect(ids(moveStep(tree, [0, 'elseSteps', 0], [0]))).toEqual(['e', ['b', ['t1', 't2'], []]]);
  });

  it('never loses a step on a path that does not exist', () => {
    for (const [from, to] of [[[1], [1, 'thenSteps', 0]], [[1], [0, 'thenSteps', 0]], [[0], [7, 'elseSteps', 0]], [[9], [0]], [[], [0]], [[0], []]] as const) {
      expect(moveStep(steps, [...from], [...to])).toBe(steps);
    }
    expect(removeStep(steps, [0, 'thenSteps', 0])).toBe(steps);
    expect(insertStep(steps, [0, 'thenSteps', 0], notify('n'))).toBe(steps);
  });
});

describe('normalizeWorkflow', () => {
  const kinds = ['prompt', 'condition', 'approval', 'notify', 'script', 'branch'] as const;
  const full = {
    id: 'w', name: 'W', projectId: 'p', version: 3, trigger: 'wait:deploy', inputs: ['branch'], updatedAt: 5,
    steps: [...kinds.map((kind) => newStep(kind, 'p')), { kind: 'prompt', id: 'cell', title: '', target: { kind: 'cell', profileId: 'claude' }, template: 'x', outputs: '' }],
  };

  it('keeps the places of the steps in whole pixels and drops what is none', () => {
    expect(normalizeWorkflow({ ...full, layout: { trigger: { x: 0, y: -40 }, a: { x: 1.5, y: -1.5 } } })!.layout).toEqual({ trigger: { x: 0, y: -40 }, a: { x: 2, y: -1 } });
    expect(normalizeWorkflow({ ...full, layout: { a: { x: 1 }, b: { x: '1', y: 2 }, c: null, d: { x: 3e9, y: 0 } } })).not.toHaveProperty('layout');
    for (const layout of [undefined, null, {}, [], 'x']) expect(normalizeWorkflow({ ...full, layout })).toEqual(full);
  });

  it('keeps every kind of step, also a new one', () => {
    expect(normalizeWorkflow(full)).toEqual(full);
    expect(new Set(full.steps.map((s) => s.id)).size).toBe(full.steps.length);
    const { version: _v, trigger: _t, inputs: _i, updatedAt: _u, ...least } = full;
    expect(normalizeWorkflow(least)).toMatchObject({ version: 0, trigger: 'manual', inputs: [], updatedAt: 0 });
  });

  it('drops a workflow with a broken step, because the rest would run without it', () => {
    const nested = { kind: 'branch', id: 'b', title: '', expr: 'x', thenSteps: [{ kind: 'approval', id: 'a' }], elseSteps: [] };
    for (const step of [nested, { kind: 'loop', id: 'l' }, { kind: 'notify', text: 'x' }, { kind: 'script', id: 's', script: { argv: 'node', projectId: 'p' } }, null]) {
      expect(normalizeWorkflow({ ...full, steps: [step] }), JSON.stringify(step)).toBeNull();
    }
    for (const trigger of ['routine:', 'cron:x', 5]) expect(normalizeWorkflow({ ...full, trigger })).toBeNull();
  });
});
