// Geometry and tone of the usage Meter and Ring (spec 5.2.3). Plain functions, so the arcs and the tone rule are tested
// without a DOM and RailUsage can reuse them.

/** Stroke width of both ring arcs and their tracks, in px. */
export const RING_STROKE = 3;
/** Gap between the outer radius and the box edge, in px (half the stroke plus half a pixel of air). */
export const RING_INSET = 2;
/** Radius step from the outer arc to the inner arc, in px. */
export const RING_STEP = 4.5;
/** The default ring size, in px (the rail rings). */
export const RING_SIZE = 34;

/** The ring of what is used, which stands where an icon would: its size and its stroke, in px. */
export const USED_RING_SIZE = 18;
export const USED_RING_STROKE = 2;

/** Remaining percent under which a window turns warning, and under which it turns danger. */
export const WARNING_UNDER = 30;
export const DANGER_UNDER = 10;

export type AutoTone = 'neutral' | 'warning' | 'danger';

/** The tone of a window from its remaining percent: neutral at 30 % and above (or unknown), warning under 30, danger under 10. */
export function autoTone(remaining: number | null): AutoTone {
  if (remaining == null || !Number.isFinite(remaining)) return 'neutral';
  if (remaining < DANGER_UNDER) return 'danger';
  if (remaining < WARNING_UNDER) return 'warning';
  return 'neutral';
}

/** A percent clamped to 0..100; null for a missing or non-finite value. */
export function clampPercent(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, value));
}

export interface RingArc {
  /** Radius of the arc's centre line. */
  r: number;
  circumference: number;
  /** Length of the drawn part (the stroke-dasharray dash). */
  dash: number;
}

export interface RingArcs {
  outer: RingArc | null;
  inner: RingArc | null;
  /** Where the pace tick sits, in degrees clockwise from 12 o'clock; null without a pace. */
  paceAngle: number | null;
}

/** The outer and inner radius of a ring of `size` px. */
export function ringRadii(size: number): { outer: number; inner: number } {
  const outer = size / 2 - RING_INSET;
  return { outer, inner: outer - RING_STEP };
}

function arc(r: number, percent: number | null | undefined): RingArc | null {
  const p = clampPercent(percent);
  if (p == null) return null;
  const circumference = 2 * Math.PI * r;
  return { r, circumference, dash: (circumference * p) / 100 };
}

/**
 * The arcs of a ring: the outer window (remaining percent of the shortest window), the optional inner one (the weekly
 * window) and the pace tick (`pace` percent of a full turn). Percentages are clamped to 0..100; a null window has no arc.
 */
export function ringArcs(o: { outer: number | null; inner?: number | null; size: number; pace?: number }): RingArcs {
  const radii = ringRadii(o.size);
  const pace = clampPercent(o.pace);
  return { outer: arc(radii.outer, o.outer), inner: arc(radii.inner, o.inner), paceAngle: pace == null ? null : pace * 3.6 };
}

/** The arc of what is used in a ring of `size` px; a value that is no number is nothing. */
export const usedArc = (used: number, size: number): RingArc => arc((size - USED_RING_STROKE) / 2 - 1, clampPercent(used) ?? 0)!;

/** The point at `angle` degrees clockwise from 12 o'clock on a circle of radius `r` around (`c`, `c`). */
export function pointAt(c: number, r: number, angle: number): { x: number; y: number } {
  const rad = (angle * Math.PI) / 180;
  return { x: c + r * Math.sin(rad), y: c - r * Math.cos(rad) };
}
