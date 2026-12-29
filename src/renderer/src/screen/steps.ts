/** What the page over a frozen screen holds, and what the pointer and a key do to it. Pure. */
import type { MarkColor, ScreenWindow } from '../../../shared/screenPicture';
import { areaOf, gripAt, moveArea, pullArea, windowAt, type Area, type Grip, type Point, type Size } from './area';
import { markOf, placeText, unitOf, type Mark, type Measure, type Placed, type Tool } from './marks';

/** What the pointer does while its button is down. */
export type Pull =
  | { does: 'choose'; from: Point }
  /** `area`: as it was before. */
  | { does: 'size'; grip: Grip; from: Point; area: Area }
  | { does: 'draw'; points: readonly Point[] };

export interface Work {
  /** Null: the user still chooses. */
  area: Area | null;
  marks: readonly Mark[];
  tool: Tool;
  color: MarkColor;
  /** The text that is being typed; `from`: where the user clicked for it. */
  typed: { from: Point; text: string } & Placed | null;
  /** It ends with every step that takes its ground away, so nothing is drawn where there is no area any more. */
  pull: Pull | null;
}

export const BEGIN: Work = { area: null, marks: [], tool: 'arrow', color: 'red', typed: null, pull: null };

/** The picture, and how many of its pixels one of the page has. */
export interface Ground { picture: Size & { windows: readonly ScreenWindow[] }; perPagePixel: number }

/** Pixels of the page: as far as a click may slip, and how near to a line of the area the pointer has it. */
const SLIPS = 4;
export const REACH = 8;

/** Once something is drawn, the area stays: the marks belong to what is in it. */
export const isFixed = ({ marks, typed }: Work): boolean => marks.length > 0 || typed !== null;

/** Ends typing: what was typed is a mark now. */
export function put(work: Work): Work {
  const { typed, color, marks } = work;
  if (!typed) return work;
  const text = typed.text.trim();
  return { ...work, typed: null, marks: text ? [...marks, { tool: 'text', color, at: typed.at, scale: typed.scale, text }] : marks };
}

/** The field says `text` now. What has no room in the area is not taken: neither the user nor the agent would see it. */
export function write(work: Work, text: string, { perPagePixel }: Ground, measure: Measure): Work {
  const { typed, area } = work;
  if (!typed || !area) return work;
  for (let rest = text; ; rest = [...rest].slice(0, -1).join('')) {
    const placed = placeText(rest, typed.from, area, unitOf(area, perPagePixel), measure);
    if (placed) return { ...work, typed: { from: typed.from, text: rest, ...placed } };
    // As much as fits of what was added at the end; what stands there already is never pushed out.
    if (rest.length <= typed.text.length || !rest.startsWith(typed.text)) return work;
  }
}

/** The button goes down. */
export function press(work: Work, from: Point, { perPagePixel }: Ground): Work {
  const { area, tool } = work;
  if (work.typed) return put(work);
  const where = area ? gripAt(area, from, REACH * perPagePixel) : 'out';
  const canChange = !isFixed(work);
  if (!area || where === 'out') return canChange ? { ...work, pull: { does: 'choose', from } } : work;
  if (where !== 'in' && canChange) return { ...work, pull: { does: 'size', grip: where, from, area } };
  if (tool !== 'text') return { ...work, pull: { does: 'draw', points: [from] } };
  const placed = placeText('', from, area, unitOf(area, perPagePixel), () => 0);
  return placed ? { ...work, typed: { from, text: '', ...placed } } : work;
}

/** The pointer is at `to` now. */
export function move(work: Work, to: Point, { picture }: Ground): Work {
  const { pull } = work;
  if (pull?.does === 'size') return { ...work, area: pullArea(pull.area, pull.grip, { x: to.x - pull.from.x, y: to.y - pull.from.y }, picture) };
  if (pull?.does === 'draw') return { ...work, pull: { does: 'draw', points: [...pull.points, to] } };
  return work;
}

/** The button is up again. */
export function release(work: Work, to: Point, { picture, perPagePixel }: Ground): Work {
  const { pull, area, marks, tool, color } = work;
  const after = { ...work, pull: null };
  if (pull?.does === 'choose') {
    const isClick = Math.hypot(to.x - pull.from.x, to.y - pull.from.y) < SLIPS * perPagePixel;
    return { ...after, area: (isClick ? windowAt(to, picture.windows, picture) : areaOf(pull.from, to)) ?? area };
  }
  const mark = pull?.does === 'draw' && area ? markOf(tool, color, pull.points, unitOf(area, perPagePixel)) : null;
  return mark ? { ...after, marks: [...marks, mark] } : after;
}

/** Drops what is being pulled, as if it had not begun. */
const drop = (work: Work): Work => ({ ...work, pull: null, area: work.pull?.does === 'size' ? work.pull.area : work.area });

export const undo = (work: Work): Work => (work.typed ? { ...work, typed: null } : { ...work, marks: work.marks.slice(0, -1) });

export interface Key { key: string; isMod: boolean; isShift: boolean }

const ARROWS: Record<string, Point> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };

/**
 * What a key does: the work after it, `'add'`, `'cancel'`, or null when it is not one of ours. `under`: what a click would take.
 * Esc goes back one step: from what is being pulled, from a text, from the area, from the picture.
 */
export function onKey(work: Work, { key, isMod, isShift }: Key, under: Area, picture: Size): Work | 'add' | 'cancel' | null {
  // The button is down: the other keys wait for what it does.
  if (work.pull) return key === 'Escape' ? drop(work) : null;
  if (key === 'Escape') {
    if (work.typed) return put(work);
    return work.area ? { ...work, area: null, marks: [] } : 'cancel';
  }
  if (key === 'Enter') {
    if (work.typed) return put(work);
    return work.area ? 'add' : { ...work, area: under };
  }
  // The field of the text has its own.
  if (work.typed) return null;
  if (isMod) return key.toLowerCase() === 'z' && work.marks.length > 0 ? undo(work) : null;
  const by = ARROWS[key];
  if (!by || !work.area || isFixed(work)) return null;
  return { ...work, area: isShift ? pullArea(work.area, 'se', by, picture) : moveArea(work.area, by, picture) };
}
