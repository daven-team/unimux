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
/** From the end of the longer block to the point where both meet. */
const JOIN_X = 56;
/** What a block without steps takes: room for its line and the button on it. */
const EMPTY_W = 120;
const EMPTY_HALF = 28;
/** From the last step to the button that adds one behind it. */
const END_X = 72;
/** The size of the button at the end, for the bounds. */
export const END_W = 140;

const HEIGHT: Readonly<Record<StepKind, number>> = { prompt: 216, script: 152, condition: 132, branch: 132, approval: 108, notify: 108 };
export const heightOf = (kind: StepKind): number => HEIGHT[kind];
export const TRIGGER_H = 172;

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
    const room = { w: NODE_W + GAP_X + Math.max(lanes[0].w, lanes[1].w) + JOIN_X, up: Math.max(own.up, above), down: Math.max(own.down, below) };
    rooms.set(step, room);
    return room;
  });
  const room = all.length === 0
    ? { w: EMPTY_W, up: EMPTY_HALF, down: EMPTY_HALF }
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
  const addEdge = (edge: Omit<FlowEdge, 'id' | 'at'>): void => { items.push({ edge: { id: edge.path.join('.'), ...edge, at: buttonOf(edge) } }); };

  /** Lays a block out from `x` on, on the line `line`; answers what its last line comes from. */
  function place(list: readonly Step[], path: StepPath, start: { from: string; at: Point; block?: FlowEdge['block'] }, x: number, line: number): { from: string; at: Point; block?: FlowEdge['block'] } {
    let last = start;
    let left = x;
    list.forEach((step, i) => {
      const at = [...path, i];
      const room = rooms.get(step)!;
      const node = nodeAt(step.id, left, line, heightOf(step.kind), at, step);
      addEdge({ path: at, from: last.from, to: step.id, a: last.at, b: inOf(node), ...(last.block ? { block: last.block } : {}) });
      items.push({ node });
      if (step.kind === 'branch') {
        const join = { x: left + room.w, y: line };
        for (const block of ['thenSteps', 'elseSteps'] as const) {
          const lane = rooms.get(step[block])!;
          const laneLine = block === 'thenSteps' ? line - GAP_Y / 2 - lane.down : line + GAP_Y / 2 + lane.up;
          const inside = [...at, block];
          const begin = left + NODE_W + GAP_X;
          const end = place(step[block], inside, { from: step.id, at: outOf(node), block }, begin, laneLine);
          const stop = { x: join.x - JOIN_X, y: laneLine };
          const isEmpty = step[block].length === 0;
          // Along its own line as far as the other block reaches, then to where both meet.
          const bends = isEmpty ? [{ x: begin, y: laneLine }, stop] : end.at.y === laneLine && end.at.x < stop.x ? [stop] : undefined;
          addEdge({ path: [...inside, step[block].length], from: end.from, to: null, a: end.at, b: join, ...(bends ? { bends } : {}), ...(end.block ? { block: end.block } : {}) });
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
  addEdge({ path: [steps.length], from: end.from, to: null, a: end.at, b: stop, isEnd: true });

  const nodes = items.flatMap((item) => ('node' in item ? [item.node] : []));
  const edges = items.flatMap((item) => ('edge' in item ? [item.edge] : []));
  const left = Math.min(...nodes.map(({ x }) => x));
  const top = Math.min(...nodes.map(({ y }) => y - HEAD_H));
  const right = Math.max(stop.x + END_W, ...nodes.map(({ x, w }) => x + w), ...joins.map(({ at }) => at.x));
  const bottom = Math.max(...nodes.map(({ y, h }) => y + h));
  return { items, nodes, edges, joins, bounds: { x: left, y: top, w: right - left, h: bottom - top } };
}

/** In the middle, and on a way along a longer block as near to the step before it as on every other line. */
function buttonOf({ a, b, bends }: Pick<FlowEdge, 'a' | 'b' | 'bends'>): Point {
  if (bends?.length === 2) return { x: bends[0].x + EMPTY_W / 2, y: bends[0].y };
  if (bends) return { x: Math.min(a.x + GAP_X / 2, (a.x + bends[0].x) / 2 + JOIN_X / 2), y: a.y };
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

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
