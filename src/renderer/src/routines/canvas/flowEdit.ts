/** What a hand and the keys do with a flow on the canvas, as edits of its tree. */
import { insertStep, moveStep, removeStep, type Step, type StepPath } from '../../../../shared/workflows';
import { allSteps, pathOf, stepAt } from '../workflowForm';
import { shiftPlaces, TRIGGER, type FlowEdge, type FlowLayout, type FlowNodePlace, type Layout, type Point } from './flowLayout';

const GRID = 8;

export interface Tree { steps: Step[]; layout: Layout }

const changed = (tree: Tree, steps: Step[]): Tree => (steps === tree.steps ? tree : { steps, layout: shiftPlaces(tree.layout, tree.steps, steps) });

export const addAt = (tree: Tree, path: StepPath, step: Step): Tree => changed(tree, insertStep(tree.steps, path, step));

export const removeAt = (tree: Tree, path: StepPath): Tree => changed(tree, removeStep(tree.steps, path));

/** A step that goes to another place in the tree lies where the canvas puts it there, with everything in its blocks. */
export function moveTo(tree: Tree, from: StepPath, to: StepPath): Tree {
  const steps = moveStep(tree.steps, from, to);
  if (steps === tree.steps) return tree;
  const moved = stepAt(tree.steps, from);
  const own = new Set(moved ? allSteps([moved]).map(({ step }) => step.id) : []);
  return changed({ steps: tree.steps, layout: Object.fromEntries(Object.entries(tree.layout).filter(([id]) => !own.has(id))) }, steps);
}

/** The user puts a step at `to`, on a grid; the blocks of a branch go with it, also the steps in them that have places of their own. */
export function placeAt({ steps, layout }: Tree, id: string, from: Point, to: Point, grid = GRID): Tree {
  const snapped = { x: Math.round(to.x / grid) * grid, y: Math.round(to.y / grid) * grid };
  const path = id === TRIGGER ? null : pathOf(steps, id);
  const step = path && stepAt(steps, path);
  const inside = step?.kind === 'branch' ? allSteps([step]).map((one) => one.step.id).filter((one) => one !== id && Object.hasOwn(layout, one)) : [];
  const moved = inside.map((one) => [one, { x: layout[one].x + snapped.x - from.x, y: layout[one].y + snapped.y - from.y }]);
  return { steps, layout: { ...layout, ...Object.fromEntries(moved), [id]: snapped } };
}

/** Whether a step at `from` would be somewhere else on the edge `to`: not on the lines beside it, nor in its own blocks. */
export function wouldMove(from: StepPath, to: StepPath): boolean {
  const level = from.length - 1;
  if (!from.slice(0, level).every((part, i) => part === to[i])) return true;
  if (to.length > from.length) return to[level] !== from[level];
  return to.length < from.length || (to[level] !== from[level] && to[level] !== (from[level] as number) + 1);
}

/** The edge a step at `from` falls on when it is let go at `at`, if one is near. */
export function edgeNear(edges: readonly FlowEdge[], from: StepPath, at: Point, reach = 56): FlowEdge | null {
  let best: FlowEdge | null = null;
  let least = reach;
  for (const edge of edges) {
    if (!wouldMove(from, edge.path)) continue;
    const away = Math.hypot(edge.at.x - at.x, edge.at.y - at.y);
    if (away < least) [best, least] = [edge, away];
  }
  return best;
}

export type Arrow = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

/** The node that an arrow leads to: left and right along the lines, up and down to the nearest one there. */
export function neighbour({ nodes, edges }: FlowLayout, id: string, arrow: Arrow): string | null {
  const here = nodes.find((node) => node.id === id);
  if (!here) return nodes[0]?.id ?? null;
  const nearest = (all: readonly FlowNodePlace[]): string | null =>
    all.reduce<FlowNodePlace | null>((best, node) => (best === null || far(node, here) < far(best, here) ? node : best), null)?.id ?? null;
  if (arrow === 'ArrowUp' || arrow === 'ArrowDown') {
    const sign = arrow === 'ArrowUp' ? -1 : 1;
    return nearest(nodes.filter((node) => (node.y - here.y) * sign > 1 && Math.abs(node.x - here.x) < 2 * here.w));
  }
  const ids = arrow === 'ArrowRight' ? [...followers(edges, id)] : [...before(edges, id)];
  return ids[0] ?? null;
}

const far = (a: FlowNodePlace, b: FlowNodePlace): number => Math.hypot(a.x - b.x, a.y - b.y);

/** The edge by which one leaves `id`: into its first block that has a step, else on behind it. */
function followers(edges: readonly FlowEdge[], id: string): Set<string> {
  const direct = edges.filter((edge) => edge.from === id && edge.to !== null).map((edge) => edge.to as string);
  if (direct.length > 0) return new Set(direct);
  // The last step of a block: what follows its branch, however deep it lies.
  const last = edges.find((edge) => edge.from === id && edge.to === null && edge.path.length > 2);
  return last ? behind(edges, last.path.slice(0, -2)) : new Set();
}

function behind(edges: readonly FlowEdge[], branch: StepPath): Set<string> {
  const next = [...branch.slice(0, -1), (branch[branch.length - 1] as number) + 1].join('.');
  const edge = edges.find(({ id }) => id === next);
  if (edge?.to) return new Set([edge.to]);
  return branch.length > 2 ? behind(edges, branch.slice(0, -2)) : new Set();
}

const before = (edges: readonly FlowEdge[], id: string): Set<string> => new Set(edges.filter((edge) => edge.to === id).map(({ from }) => from));

/** Who gets the keys once the step at `path` is gone: the next one in its block, the one before it, else what leads to it. */
export function heirOf(steps: Step[], path: StepPath): string {
  const block = path.slice(0, -1);
  const index = path[path.length - 1] as number;
  const beside = stepAt(steps, [...block, index + 1]) ?? stepAt(steps, [...block, index - 1]);
  return beside?.id ?? (block.length > 0 ? stepAt(steps, block.slice(0, -1))?.id : undefined) ?? TRIGGER;
}

/** Where a step goes that is added behind `id`; behind the trigger it is the first one. */
export function placeBehind(steps: Step[], id: string | null): StepPath {
  if (id === TRIGGER) return [0];
  const path = id === null ? null : pathOf(steps, id);
  return path ? [...path.slice(0, -1), (path[path.length - 1] as number) + 1] : [steps.length];
}

/** The steps that are new or different, in the order they are read: one of them is what the app would not save. */
export function changedSteps(before: readonly Step[], after: readonly Step[]): Step[] {
  const old = new Map(allSteps(before).map(({ step }) => [step.id, JSON.stringify(step)]));
  return allSteps(after).map(({ step }) => step).filter((step) => old.get(step.id) !== JSON.stringify(step));
}
