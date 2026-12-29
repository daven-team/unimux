/** What the page over a frozen screen holds, and what a key does to it. Pure. */
import type { MarkColor } from '../../../shared/screenPicture';
import { moveArea, pullArea, type Area, type Point, type Size } from './area';
import type { Mark, Tool } from './marks';

export interface Work {
  /** Null: the user still chooses. */
  area: Area | null;
  marks: readonly Mark[];
  tool: Tool;
  color: MarkColor;
  /** The text that is being typed. */
  typed: { at: Point; text: string } | null;
}

export const BEGIN: Work = { area: null, marks: [], tool: 'arrow', color: 'red', typed: null };

/** Once something is drawn, the area stays: the marks belong to what is in it. */
export const isFixed = ({ marks, typed }: Work): boolean => marks.length > 0 || typed !== null;

/** Ends typing: what was typed is a mark now. */
export function put(work: Work): Work {
  const { typed, color, marks } = work;
  if (!typed) return work;
  const text = typed.text.trim();
  return { ...work, typed: null, marks: text ? [...marks, { tool: 'text', color, at: typed.at, text }] : marks };
}

export const undo = (work: Work): Work => (work.typed ? { ...work, typed: null } : { ...work, marks: work.marks.slice(0, -1) });

export interface Key { key: string; isMod: boolean; isShift: boolean }

const ARROWS: Record<string, Point> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };

/**
 * What a key does: the work after it, `'add'`, `'cancel'`, or null when it is not one of ours. `under`: what a click would take.
 * Esc goes back one step: from a text, from the area, from the picture.
 */
export function onKey(work: Work, { key, isMod, isShift }: Key, under: Area, picture: Size): Work | 'add' | 'cancel' | null {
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
