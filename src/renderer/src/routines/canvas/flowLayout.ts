/**
 * Where the steps of a flow lie on the canvas: the tree from left to right, the blocks of a branch above each other, a place of
 * the user's own (`Workflow.layout`) over the computed one. Every edge is one place in the tree where a step can be put.
 */
import type { Step, StepKind, StepPath, StepPlace } from '../../../../shared/workflows';

export interface Point { x: number; y: number }
export interface Rect extends Point { w: number; h: number }

export const TRIGGER = 'trigger';
/** Every node is as wide, and its lines meet it so far below its top, whatever is open in it: a form never moves a line. */
export const NODE_W = 320;
export const PORT = 46;
/** The name stands above the card. */
export const HEAD_H = 32;
const GAP_X = 104;
const GAP_Y = 56;
/** From a branch its two lines part, then each has a straight piece for its words and its button before the first step. */
const FORK_X = 72;
const WORDS_X = 128;
/** Behind the last step of a block: a straight piece for the button, then the way to where both blocks meet. */
const TAIL_X = 56;
const JOIN_X = 56;
/** Above and below the line of a block without steps. */
const EMPTY_HALF = 36;
/** From the last step to the button that adds one behind it. */
const END_X = 72;
/** The size of the button at the end, for the bounds. */
export const END_W = 140;

const HEIGHT: Readonly<Record<StepKind, number>> = { prompt: 196, script: 152, condition: 132, branch: 132, approval: 108, notify: 108 };
export const heightOf = (kind: StepKind): number => HEIGHT[kind];
export const TRIGGER_H = 156;

/** `path`: null for the trigger. */
export interface FlowNodePlace extends Rect { id: string; path: StepPath | null; step: Step | null }
export interface FlowEdge {
  /** The place in the tree as text. */
  id: string;
  /** What `insertStep` gets for a step on this edge. */
  path: StepPath;
  /** The step before it, a branch for both of its blocks and for the line behind them. */
  from: string;
  /** The step behind it; null where a block or the flow ends. */
  to: string | null;
  a: Point;
  b: Point;
  /** Places the line goes through on its way: a block without steps, and the way from a shorter block to where both meet. */
  bends?: readonly Point[];
  /** Where the button stands that puts a step on it. */
  at: Point;
  /** The first line of a block says when it is taken. */
  block?: 'thenSteps' | 'elseSteps';
  /** Nothing follows: here stands the button that adds a step. */
  isEnd?: true;
}
export type FlowItem = { node: FlowNodePlace } | { edge: FlowEdge };
export interface FlowLayout {
  /** Nodes and edges in the order one reads them. */
  items: FlowItem[];
  nodes: FlowNodePlace[];
  edges: FlowEdge[];
  /** Where the blocks of a branch meet. */
  joins: { id: string; at: Point }[];
  bounds: Rect;
}

export type Layout = Readonly<Record<string, StepPlace>>;

/** How much room something takes: to the right, and above and below the line it lies on. */
interface Room { w: number; up: number; down: number }

const nodeRoom = (h: number): Room => ({ w: NODE_W, up: HEAD_H + PORT, down: h - PORT });

/** The rooms of a tree, each measured once. */
type Rooms = Map<readonly Step[] | Step, Room>;

function measure(steps: readonly Step[], rooms: Rooms): Room {
  const all = steps.map((step) => {
    const own = nodeRoom(heightOf(step.kind));
    if (step.kind !== 'branch') { rooms.set(step, own); return own; }
    const lanes = [step.thenSteps, step.elseSteps].map((lane) => measure(lane, rooms));
    const [above, below] = lanes.map(({ up, down }) => GAP_Y / 2 + up + down);
    const room = { w: NODE_W + FORK_X + WORDS_X + Math.max(lanes[0].w, lanes[1].w) + TAIL_X + JOIN_X, up: Math.max(own.up, above), down: Math.max(own.down, below) };
    rooms.set(step, room);
    return room;
  });
  const room = all.length === 0
    ? { w: 0, up: EMPTY_HALF, down: EMPTY_HALF }
    : { w: all.reduce((sum, { w }) => sum + w, GAP_X * (all.length - 1)), up: Math.max(...all.map(({ up }) => up)), down: Math.max(...all.map(({ down }) => down)) };
  rooms.set(steps, room);
  return room;
}

/** Where the canvas puts everything by itself: the top left corner of each card. */
export function autoPlaces(steps: readonly Step[]): Record<string, StepPlace> {
  return Object.fromEntries(flowLayout(steps, {}).nodes.map(({ id, x, y }) => [id, { x, y }]));
}

export function flowLayout(steps: readonly Step[], layout: Layout, triggerHeight = TRIGGER_H): FlowLayout {
  const rooms: Rooms = new Map();
  measure(steps, rooms);
  const items: FlowItem[] = [];
  const joins: FlowLayout['joins'] = [];

  const nodeAt = (id: string, x: number, line: number, h: number, path: StepPath | null, step: Step | null): FlowNodePlace => {
    const own = Object.hasOwn(layout, id) ? layout[id] : undefined;
    return { id, x: own?.x ?? x, y: own?.y ?? line - PORT, w: NODE_W, h, path, step };
  };
  const inOf = ({ x, y }: Point): Point => ({ x, y: y + PORT });
  const outOf = ({ x, y }: Point): Point => ({ x: x + NODE_W, y: y + PORT });
  const addEdge = (edge: Omit<FlowEdge, 'id'>): void => { items.push({ edge: { id: edge.path.join('.'), ...edge } }); };

  /** Lays a block out from `x` on, on the line `line`; answers what its last line comes from. A block of a branch has its name in `block`. */
  function place(list: readonly Step[], path: StepPath, start: { from: string; at: Point }, x: number, line: number, block?: FlowEdge['block']): { from: string; at: Point } {
    let last = start;
    let left = x;
    list.forEach((step, i) => {
      const at = [...path, i];
      const room = rooms.get(step)!;
      const node = nodeAt(step.id, left, line, heightOf(step.kind), at, step);
      const b = inOf(node);
      const first = i === 0 && block ? { bends: [{ x: last.at.x + FORK_X, y: line }], at: { x: last.at.x + FORK_X + WORDS_X / 2, y: line }, block } : null;
      addEdge({ path: at, from: last.from, to: step.id, a: last.at, b, ...(first ?? { at: middle(last.at, b) }) });
      items.push({ node });
      if (step.kind === 'branch') {
        // Its blocks go where it goes.
        const own = { x: node.x, y: node.y + PORT };
        const join = { x: own.x + room.w, y: own.y };
        const fork = outOf(node);
        for (const name of ['thenSteps', 'elseSteps'] as const) {
          const lane = rooms.get(step[name])!;
          const laneLine = name === 'thenSteps' ? own.y - GAP_Y / 2 - lane.down : own.y + GAP_Y / 2 + lane.up;
          const inside = [...at, name];
          const isEmpty = step[name].length === 0;
          const end = place(step[name], inside, { from: step.id, at: fork }, fork.x + FORK_X + WORDS_X, laneLine, name);
          const stop = { x: join.x - JOIN_X, y: laneLine };
          addEdge({
            path: [...inside, step[name].length], from: end.from, to: null, a: end.at, b: join,
            // Along its own line as far as the other block reaches, then to where both meet.
            bends: isEmpty ? [{ x: fork.x + FORK_X, y: laneLine }, stop] : [stop],
            at: isEmpty ? { x: fork.x + FORK_X + WORDS_X / 2, y: laneLine } : { x: end.at.x + TAIL_X / 2, y: end.at.y },
            ...(isEmpty ? { block: name } : {}),
          });
        }
        joins.push({ id: step.id, at: join });
        last = { from: step.id, at: join };
      } else {
        last = { from: step.id, at: outOf(node) };
      }
      left += room.w + GAP_X;
    });
    return last;
  }

  const trigger = nodeAt(TRIGGER, 0, 0, triggerHeight, null, null);
  items.push({ node: trigger });
  const end = place(steps, [], { from: TRIGGER, at: outOf(trigger) }, NODE_W + GAP_X, 0);
  const stop = { x: end.at.x + END_X, y: end.at.y };
  addEdge({ path: [steps.length], from: end.from, to: null, a: end.at, b: stop, at: stop, isEnd: true });

  const nodes = items.flatMap((item) => ('node' in item ? [item.node] : []));
  const edges = items.flatMap((item) => ('edge' in item ? [item.edge] : []));
  const left = Math.min(...nodes.map(({ x }) => x));
  const top = Math.min(...nodes.map(({ y }) => y - HEAD_H));
  const right = Math.max(stop.x + END_W, ...nodes.map(({ x, w }) => x + w), ...joins.map(({ at }) => at.x));
  const bottom = Math.max(...nodes.map(({ y, h }) => y + h));
  return { items, nodes, edges, joins, bounds: { x: left, y: top, w: right - left, h: bottom - top } };
}

const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** The line of an edge: it leaves to the right and comes in from the left, also when the user put the next step further back. */
export function edgeLine({ a, b, bends = [] }: Pick<FlowEdge, 'a' | 'b' | 'bends'>): string {
  const all = [a, ...bends, b];
  return all.slice(1).reduce((line, to, i) => {
    const from = all[i];
    if (from.y === to.y && to.x >= from.x) return `${line}L${to.x} ${to.y}`;
    const reach = Math.max(Math.min(Math.abs(to.x - from.x) / 2, 160), from.x > to.x ? 120 : 24);
    return `${line}C${from.x + reach} ${from.y} ${to.x - reach} ${to.y} ${to.x} ${to.y}`;
  }, `M${a.x} ${a.y}`);
}

/** What of a layout is drawn: where the nodes lie and how the lines go. */
export interface Drawing {
  nodes: ReadonlyMap<string, Point>;
  edges: ReadonlyMap<string, Pick<FlowEdge, 'a' | 'b' | 'bends' | 'at'>>;
}

export const drawingOf = ({ nodes, edges }: Pick<FlowLayout, 'nodes' | 'edges'>): Drawing => ({
  nodes: new Map(nodes.map((node) => [node.id, node])),
  edges: new Map(edges.map((edge) => [edge.id, edge])),
});

const samePoint = (a: Point | undefined, b: Point | undefined): boolean => a?.x === b?.x && a?.y === b?.y;
/** Whether nothing went elsewhere: a letter in a form gives a new layout that looks the same. */
export function sameDrawing(a: Drawing, b: Drawing): boolean {
  return a.nodes.size === b.nodes.size && a.edges.size === b.edges.size && [...b.nodes].every(([id, at]) => samePoint(a.nodes.get(id), at)) && [...b.edges].every(([id, edge]) => {
    const old = a.edges.get(id);
    return old !== undefined && samePoint(old.a, edge.a) && samePoint(old.b, edge.b) && samePoint(old.at, edge.at) && old.bends?.length === edge.bends?.length && (edge.bends ?? []).every((bend, i) => samePoint(old.bends?.[i], bend));
  });
}

/** The way from one drawing to the next, `part` of it done (0 to 1). What is new stands in its place from the start. */
export function between(from: Drawing, to: Drawing, part: number): Drawing {
  const step = (a: Point | undefined, b: Point): Point => (a ? { x: a.x + (b.x - a.x) * part, y: a.y + (b.y - a.y) * part } : b);
  return {
    nodes: new Map([...to.nodes].map(([id, at]) => [id, step(from.nodes.get(id), at)])),
    edges: new Map([...to.edges].map(([id, edge]) => {
      const old = from.edges.get(id);
      if (!old || old.bends?.length !== edge.bends?.length) return [id, edge];
      return [id, { a: step(old.a, edge.a), b: step(old.b, edge.b), at: step(old.at, edge.at), ...(edge.bends ? { bends: edge.bends.map((bend, i) => step(old.bends?.[i], bend)) } : {}) }];
    })),
  };
}

/** The places of the user after the steps changed: gone steps lose theirs, the others go as far as what is around them went. */
export function shiftPlaces(layout: Layout, before: readonly Step[], after: readonly Step[]): Record<string, StepPlace> {
  if (Object.keys(layout).length === 0) return {};
  const [old, now] = [autoPlaces(before), autoPlaces(after)];
  return Object.fromEntries(Object.entries(layout).flatMap(([id, { x, y }]) => {
    if (!Object.hasOwn(now, id)) return [];
    const from = Object.hasOwn(old, id) ? old[id] : now[id];
    return [[id, { x: Math.round(x + now[id].x - from.x), y: Math.round(y + now[id].y - from.y) }]];
  }));
}
