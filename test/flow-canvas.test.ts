// The canvas of the automations with steps (1.3.1), the parts without a window: where things lie, the camera, edits, undo.
import { describe, expect, it } from 'vitest';
import type { Step, StepPath } from '../src/shared/workflows';
import { moveStep } from '../src/shared/workflows';
import { firstLook, fit, glide, keepMiddle, keepNear, nextZoom, reveal, toWorld, wheelUse, wheelZoom, within, dotStep, zoomAt, ZOOM, type Camera } from '../src/renderer/src/routines/canvas/camera';
import { addAt, changedSteps, edgeNear, heirOf, moveTo, neighbour, placeAt, placeBehind, removeAt, wouldMove } from '../src/renderer/src/routines/canvas/flowEdit';
import { record, redo, started, undo } from '../src/renderer/src/routines/canvas/flowHistory';
import { autoPlaces, between, drawingOf, flowLayout, HEAD_H, PORT, shiftPlaces, TRIGGER, type FlowLayout, type FlowNodePlace } from '../src/renderer/src/routines/canvas/flowLayout';
import { allSteps, nextPlace, pathOf } from '../src/renderer/src/routines/workflowForm';

const note = (id: string): Step => ({ kind: 'notify', id, title: '', text: id });
const ask = (id: string): Step => ({ kind: 'prompt', id, title: '', target: { kind: 'agent', agentRef: 'a' }, template: id, outputs: '' });
const branch = (id: string, thenSteps: Step[] = [], elseSteps: Step[] = []): Step => ({ kind: 'branch', id, title: '', expr: 'ok', thenSteps, elseSteps });
const node = (layout: FlowLayout, id: string): FlowNodePlace => layout.nodes.find((one) => one.id === id)!;
const ids = (steps: readonly Step[]) => allSteps(steps).map(({ step }) => step.id);

/** The pairs of nodes, names included, that lie over each other. */
function overlaps({ nodes }: FlowLayout): string[] {
  const hits: string[] = [];
  nodes.forEach((a, i) => nodes.slice(i + 1).forEach((b) => {
    if (a.x < b.x + b.w && b.x < a.x + a.w && a.y - HEAD_H < b.y + b.h && b.y - HEAD_H < a.y + a.h) hits.push(`${a.id} ${b.id}`);
  }));
  return hits;
}

/** `count` steps, branches in branches up to four deep, the same for one seed. */
function someFlow(count: number, seed: number): Step[] {
  let state = seed;
  const next = (below: number) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor((state / 2147483648) * below); };
  let left = count;
  const list = (size: number, depth: number): Step[] => {
    const steps: Step[] = [];
    while (left > 0 && steps.length < size) {
      left--;
      const id = `s${left}`;
      if (depth < 4 && next(3) === 0) steps.push(branch(id, list(next(4), depth + 1), list(next(4), depth + 1)));
      else steps.push(next(2) === 0 ? ask(id) : note(id));
    }
    return steps;
  };
  return list(count, 0);
}

describe('where the steps lie', () => {
  it('has a row of steps on one line behind the trigger, each with its lines', () => {
    const layout = flowLayout([ask('a'), note('b')], {});
    expect(layout.nodes.map(({ id }) => id)).toEqual([TRIGGER, 'a', 'b']);
    expect(new Set(layout.nodes.map(({ y }) => y)).size).toBe(1);
    expect(layout.edges.map(({ from, to, path }) => [from, to, path])).toEqual([[TRIGGER, 'a', [0]], ['a', 'b', [1]], ['b', null, [2]]]);
    for (const { a, b } of layout.edges) expect([a.y, b.x > a.x]).toEqual([b.y, true]);
    expect(layout.edges.at(-1)!.isEnd).toBe(true);
  });

  it('has the blocks of a branch above and below it, and goes on where they meet', () => {
    const steps = [branch('b', [note('yes')], []), note('after')];
    const layout = flowLayout(steps, {});
    expect(node(layout, 'yes').y + node(layout, 'yes').h).toBeLessThan(node(layout, 'b').y + PORT);
    const [join] = layout.joins;
    expect(join.at.x).toBeGreaterThan(node(layout, 'yes').x + node(layout, 'yes').w);
    expect(join.at.x).toBeLessThan(node(layout, 'after').x);
    // An empty block has a line of its own, so that a step can be put there.
    expect(layout.edges.map(({ id, from, to, block }) => [id, from, to, block])).toEqual([
      ['0', TRIGGER, 'b', undefined], ['0.thenSteps.0', 'b', 'yes', 'thenSteps'], ['0.thenSteps.1', 'yes', null, undefined],
      ['0.elseSteps.0', 'b', null, 'elseSteps'], ['1', 'b', 'after', undefined], ['2', 'after', null, undefined],
    ]);
    // The buttons of all lines stand apart.
    const none = flowLayout([branch('b')], {});
    const middles = none.edges.map(({ at }) => JSON.stringify(at));
    expect(new Set(middles).size).toBe(none.edges.length);
  });

  it('never puts one step over another, also with 100 of them in nested branches', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const steps = someFlow(100, seed);
      const layout = flowLayout(steps, {});
      expect(ids(steps)).toHaveLength(100);
      expect(layout.nodes).toHaveLength(101);
      expect(overlaps(layout), `seed ${seed}`).toEqual([]);
      // Every place of the tree has exactly one edge.
      expect(new Set(layout.edges.map(({ id }) => id)).size).toBe(layout.edges.length);
      expect(layout.edges).toHaveLength(100 + 1 + 2 * allSteps(steps).filter(({ step }) => step.kind === 'branch').length);
    }
  });

  it('takes the place of the user and leads the lines there', () => {
    const layout = flowLayout([note('a'), note('b')], { a: { x: 500, y: 300 } });
    expect(node(layout, 'a')).toMatchObject({ x: 500, y: 300 });
    expect(layout.edges[0].b).toEqual({ x: 500, y: 300 + PORT });
    expect(layout.edges[1].a).toEqual({ x: 500 + 320, y: 300 + PORT });
    expect(layout.bounds.h).toBeGreaterThan(300);
  });

  it('takes the blocks of a branch along when the user moves it, also a step in them with a place of its own', () => {
    const steps = [branch('b', [note('yes'), note('own')], []), note('after')];
    const layout = { own: { x: 1600, y: -400 } };
    const [before, moved] = [flowLayout(steps, layout), placeAt({ steps, layout }, 'b', node(flowLayout(steps, layout), 'b'), { x: node(flowLayout(steps, layout), 'b').x + 83, y: 200 })];
    const after = flowLayout(moved.steps, moved.layout);
    const way = (id: string) => ({ x: node(after, id).x - node(before, id).x, y: node(after, id).y - node(before, id).y });
    expect(way('b').x % 8 === 0 || node(after, 'b').x % 8 === 0).toBe(true);
    expect([way('yes'), way('own')]).toEqual([way('b'), way('b')]);
    expect({ x: after.joins[0].at.x - before.joins[0].at.x, y: after.joins[0].at.y - before.joins[0].at.y }).toEqual(way('b'));
    expect(way('after')).toEqual({ x: 0, y: 0 });
  });

  it('draws the way from one layout to the next, and what is new in its place', () => {
    const [from, to] = [[note('a')], [note('new'), note('a')]].map((steps) => drawingOf(flowLayout(steps, {})));
    const half = between(from, to, 0.5);
    expect(half.nodes.get('a')!.x).toBe((from.nodes.get('a')!.x + to.nodes.get('a')!.x) / 2);
    expect(half.nodes.get('new')).toMatchObject({ x: to.nodes.get('new')!.x });
    expect(between(from, to, 1).edges.get('1')).toMatchObject({ a: to.edges.get('1')!.a, b: to.edges.get('1')!.b });
  });

  it('keeps a moved step beside its neighbours when one is added before it, and forgets the gone ones', () => {
    const [before, after] = [[note('a'), note('b')], [note('new'), note('a'), note('b')]];
    const step = autoPlaces(after).b.x - autoPlaces(before).b.x;
    expect(step).toBeGreaterThan(0);
    expect(shiftPlaces({ b: { x: 900, y: 40 }, gone: { x: 1, y: 1 }, [TRIGGER]: { x: -50, y: 0 } }, before, after)).toEqual({ b: { x: 900 + step, y: 40 }, [TRIGGER]: { x: -50, y: 0 } });
  });
});

describe('the camera', () => {
  const camera: Camera = { x: 40, y: -20, zoom: 0.8 };
  const view = { w: 1000, h: 600 };
  const room = { top: 20, right: 20, bottom: 80, left: 20 };

  it('keeps the place under the pointer while it zooms, also at both ends of the zoom', () => {
    const at = { x: 311, y: 207 };
    const place = toWorld(camera, at);
    for (const zoom of [0.1, 0.25, 0.9, 1.7, 9]) {
      const next = zoomAt(camera, at, zoom);
      expect(next.zoom).toBe(Math.min(ZOOM.max, Math.max(ZOOM.min, zoom)));
      expect(toWorld(next, at).x).toBeCloseTo(place.x, 6);
      expect(toWorld(next, at).y).toBeCloseTo(place.y, 6);
    }
  });

  it('keeps it on every frame of a soft zoom, and arrives', () => {
    const at = { x: 311, y: 207 };
    const place = toWorld(camera, at);
    const goal = zoomAt(camera, at, 1.6);
    let now = camera;
    let frames = 0;
    while (now !== goal && frames++ < 200) {
      now = glide(now, goal, 16);
      expect(Math.abs(toWorld(now, at).x - place.x)).toBeLessThan(0.01);
    }
    expect(frames).toBeLessThan(60);
  });

  it('shows all of a flow, and the beginning of one that would be too small to read', () => {
    const small = { x: 0, y: -50, w: 700, h: 200 };
    expect(fit(small, view, room).zoom).toBe(1);
    const long = { x: 0, y: -50, w: 20000, h: 200 };
    expect(fit(long, view, room).zoom).toBe(ZOOM.min);
    const first = firstLook(long, { x: 0, y: -50, w: 320, h: 200 }, view, room);
    expect(first.zoom).toBe(0.85);
    expect(toWorld(first, { x: room.left, y: 0 }).x).toBeCloseTo(0, 6);
  });

  it('keeps what was in the middle there when the canvas gets another size', () => {
    const camera = { x: 40, y: -30, zoom: 0.8 };
    const small = { w: 500, h: 300 };
    const middle = (at: Camera, { w, h }: { w: number; h: number }) => toWorld(at, { x: w / 2, y: h / 2 });
    expect(middle(keepMiddle(camera, view, small), small)).toEqual(middle(camera, view));
  });

  it('moves only as far as a step needs to be seen, and comes nearer where it could not be read', () => {
    const at = { x: 0, y: 0, zoom: 1 };
    const inside = { x: 100, y: 100, w: 320, h: 200 };
    expect(reveal(at, inside, view, room)).toEqual(at);
    expect(reveal(at, { ...inside, x: 900 }, view, room).x).toBe(980 - 1220);
    // Too high for the window: its beginning.
    expect(reveal(at, { ...inside, y: 50, h: 5000 }, view, room).y).toBe(room.top - 50);
    const near = reveal({ x: 0, y: 0, zoom: 0.4 }, inside, view, room, 0.9);
    expect(near.zoom).toBe(0.9);
    expect(100 * near.zoom + near.x).toBeGreaterThanOrEqual(room.left);
  });

  it('never loses the flow', () => {
    const bounds = { x: 0, y: 0, w: 500, h: 200 };
    expect(keepNear({ x: 9000, y: -9000, zoom: 1 }, bounds, view)).toEqual({ x: 904, y: -104, zoom: 1 });
    const ok = { x: 10, y: 10, zoom: 1 };
    expect(keepNear(ok, bounds, view)).toEqual(ok);
  });

  it('zooms with a mouse and a pinch, and moves with two fingers', () => {
    const turn = { deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, wheelDeltaY: -120 };
    expect(wheelUse(turn)).toBe('zoom');
    // The same mouse on a screen at 125 %.
    expect(wheelUse({ ...turn, deltaY: 80 })).toBe('zoom');
    expect(wheelUse({ ...turn, deltaY: 7, wheelDeltaY: -21 })).toBe('pan');
    expect(wheelUse({ ...turn, deltaY: 7, wheelDeltaY: -21, ctrlKey: true })).toBe('zoom');
    expect(wheelUse({ ...turn, shiftKey: true })).toBe('pan');
    expect(wheelZoom(turn)).toBeLessThan(1);
    expect(wheelZoom({ ...turn, deltaY: -100 }) * wheelZoom(turn)).toBeCloseTo(1, 6);
  });

  it('has round steps for the buttons, and dots that never run together', () => {
    expect([nextZoom(1, 1), nextZoom(1, -1), nextZoom(0.9, 1), nextZoom(2, 1), nextZoom(0.25, -1)]).toEqual([1.25, 0.8, 1, 2, 0.25]);
    for (const zoom of [0.25, 0.4, 1, 2]) expect(dotStep(zoom)).toBeGreaterThanOrEqual(16);
    expect([within(-5, 24), within(53, 24)]).toEqual([19, 5]);
  });
});

describe('edits of the tree', () => {
  const steps = [note('a'), branch('b', [note('c')], []), note('d')];
  const tree = { steps, layout: { d: { x: 5000, y: 0 }, c: { x: 10, y: 10 } } };

  it('makes the same tree as the list when a step goes to another line', () => {
    const layout = flowLayout(steps, {});
    for (const { step, path } of allSteps(steps)) {
      for (const edge of layout.edges) {
        const moved = moveTo({ steps, layout: {} }, path, edge.path).steps;
        expect(moved).toEqual(moveStep(steps, path, edge.path));
        // Exactly the lines where nothing would change take no step.
        expect(wouldMove(path, edge.path), `${step.id} to ${edge.id}`).toBe(JSON.stringify(moved) !== JSON.stringify(steps));
      }
    }
  });

  it('makes the same tree as Alt with an arrow in the list', () => {
    const down = nextPlace(steps, [0], 'down')!;
    expect(ids(moveTo({ steps, layout: {} }, [0], down).steps)).toEqual(['b', 'a', 'c', 'd']);
  });

  it('takes the own place from a step that went into the tree elsewhere, and from the blocks that went with it', () => {
    expect(moveTo(tree, [1], [0]).layout).toEqual({ d: { x: 5000, y: 0 } });
    expect(moveTo(tree, [2], [0]).layout).toEqual({ c: expect.anything() });
    // Nothing moved, nothing changed.
    expect(moveTo(tree, [1], [1, 'thenSteps', 0])).toBe(tree);
  });

  it('adds and removes with the places of the others', () => {
    const more = addAt(tree, [0], note('new'));
    expect(ids(more.steps)).toEqual(['new', 'a', 'b', 'c', 'd']);
    expect(more.layout.d.x).toBeGreaterThan(5000);
    expect(removeAt(tree, [1])).toMatchObject({ steps: [{ id: 'a' }, { id: 'd' }], layout: { d: expect.anything() } });
    expect(Object.keys(removeAt(tree, [1]).layout)).toEqual(['d']);
  });

  it('finds the line under a dragged step, never one where it lies already', () => {
    const layout = flowLayout(steps, {});
    const edge = (id: string) => layout.edges.find((one) => one.id === id)!;
    const middle = (id: string) => { const { x, y } = edge(id).at; return { x: x + 9, y: y - 9 }; };
    expect(edgeNear(layout.edges, [0], middle('1.elseSteps.0'))?.id).toBe('1.elseSteps.0');
    expect(edgeNear(layout.edges, [0], middle('1'))).toBeNull();
    expect(edgeNear(layout.edges, [1], middle('1.thenSteps.0'))).toBeNull();
    expect(edgeNear(layout.edges, [0], { x: -900, y: -900 })).toBeNull();
  });

  it('goes along the lines with the arrows', () => {
    const layout = flowLayout(steps, {});
    const way = (from: string, ...arrows: Parameters<typeof neighbour>[2][]) => arrows.reduce<string>((id, arrow) => neighbour(layout, id, arrow) ?? id, from);
    expect(way(TRIGGER, 'ArrowRight')).toBe('a');
    expect(way('b', 'ArrowRight')).toBe('c');
    expect(way('c', 'ArrowRight')).toBe('d');
    expect(way('d', 'ArrowRight')).toBe('d');
    expect(way('d', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft')).toBe(TRIGGER);
    const two = flowLayout([branch('b', [note('yes')], [branch('in', [], [])]), note('end')], {});
    expect([neighbour(two, 'yes', 'ArrowDown'), neighbour(two, 'in', 'ArrowUp'), neighbour(two, 'in', 'ArrowRight')]).toEqual(['in', 'yes', 'end']);
  });

  it('knows who has the keys after a step went, and where a new one goes', () => {
    expect([heirOf(steps, [0]), heirOf(steps, [2]), heirOf(steps, [1, 'thenSteps', 0]), heirOf([note('a')], [0])]).toEqual(['b', 'b', 'b', TRIGGER]);
    const at = (id: string | null): StepPath => placeBehind(steps, id);
    expect([at(TRIGGER), at('c'), at('gone'), at(null)]).toEqual([[0], [1, 'thenSteps', 1], [3], [3]]);
    expect(pathOf(steps, 'c')).toEqual([1, 'thenSteps', 0]);
  });

  it('names the steps that differ', () => {
    expect(changedSteps(steps, [note('a'), { ...branch('b', [ask('c')], []) }, note('d'), note('e')]).map(({ id }) => id)).toEqual(['b', 'c', 'e']);
  });
});

describe('back and forth', () => {
  it('takes what was typed without a rest as one step', () => {
    let history = started('');
    for (const [at, text] of [[0, 'H'], [100, 'He'], [200, 'Hey'], [5000, 'Hey!']] as const) history = record(history, text, 'a.text', 10_000 + at);
    expect(undo(history).now).toBe('Hey');
    expect(undo(undo(history)).now).toBe('');
    expect(redo(undo(history)).now).toBe('Hey!');
    expect(undo(undo(undo(history))).now).toBe('');
  });
  it('forgets the way forth after a new change, and never joins changes without a group', () => {
    const history = record(record(started(1), 2, null, 0), 3, null, 1);
    expect(undo(history).now).toBe(2);
    expect(record(undo(history), 4, null, 2).future).toEqual([]);
    expect(record(history, 3, null, 2)).toBe(history);
  });
});
