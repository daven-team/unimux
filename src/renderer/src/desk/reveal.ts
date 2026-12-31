/**
 * The island grows and shrinks on the compositor: nothing is laid out or painted on the way. Two boxes lie in one another, each
 * larger than what one sees. The outer one ends at the left side, the inner one at the right, both at the bottom, and only
 * they move. What lies in them moves back by as much, so it stands still while the edges pass over it.
 */
export interface Box { x: number; width: number; height: number }

/** As long as the window keeps its old region while the island gets smaller (`desk/cuts.rs`), less a moment. */
const GROWS_MS = 200;
const SHRINKS_MS = 160;
const EASE = 'cubic-bezier(.2,.8,.2,1)';

export const isStill = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** Runs `frames` on the compositor; null where nothing moves. */
export const run = (node: Element, frames: Keyframe[], options: KeyframeAnimationOptions): Animation | null =>
  (isStill() || !node.animate ? null : node.animate(frames, { easing: EASE, ...options }));

/** Where the three boxes stand while the island of `box` still looks `seen`. */
export function steps(box: Box, seen: Omit<Box, 'x'>): [outer: string, inner: string, content: string] {
  const [x, y] = [(box.width - seen.width) / 2, seen.height - box.height];
  return [`translate(${x}px, ${y}px)`, `translateX(${-2 * x}px)`, `translate(${x}px, ${-y}px)`];
}

export function reveal(outer: HTMLElement, inner: HTMLElement, content: HTMLElement): (box: Box, moves: boolean) => void {
  let now: Box | null = null;
  let way: { from: Omit<Box, 'x'>; runs: Animation[] } | null = null;

  /** What one sees at this moment, also halfway. */
  const seen = (): Omit<Box, 'x'> | null => {
    const done = way?.runs[0]?.effect?.getComputedTiming().progress;
    if (!now || !way || typeof done !== 'number') return now;
    const between = (from: number, to: number) => from + (to - from) * done;
    return { width: between(way.from.width, now.width), height: between(way.from.height, now.height) };
  };

  return (box, moves) => {
    if (now && now.x === box.x && now.width === box.width && now.height === box.height) return;
    const from = seen();
    way?.runs.forEach((one) => one.cancel());
    way = null;
    now = { ...box };
    outer.style.left = `${box.x}px`;
    for (const [name, value] of [['--w', box.width], ['--h', box.height]] as const) outer.style.setProperty(name, `${value}px`);
    if (!from || !moves) return;
    const duration = from.width * from.height > box.width * box.height ? SHRINKS_MS : GROWS_MS;
    const nodes = [outer, inner, content];
    const runs = steps(box, from).map((transform, at) => run(nodes[at]!, [{ transform }, { transform: 'none' }], { duration }));
    if (runs.every((one) => one !== null)) way = { from, runs };
  };
}
