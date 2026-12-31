// Geometry and tone of the usage Meter and Ring. Plain functions, so the arcs and the tone rule are tested without a DOM.

/** The limit rings of the rail: box and stroke in px. Both edges of the stroke (14 and 18 from the centre) are whole pixels. */
export const RING_SIZE = 36;
export const RING_STROKE = 4;
/** Two rings in the same box: the stroke of both and the air between them. Edges 15 and 18, then 11 and 14. */
export const TWO_RINGS_STROKE = 3;
export const TWO_RINGS_AIR = 1;
/** The ring of what is used, which stands where an icon would. A pixel of air around it; edges 5 and 8. */
export const USED_RING_SIZE = 18;
export const USED_RING_STROKE = 3;
/** What stays of the track beside an arc that is not full, in px: 98 % must not look like 100. */
export const MIN_GAP = 3;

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

/**
 * The dash of an arc of `percent` (above 0) on a circle of radius `r`, drawn from 12 o'clock with round ends. The two ends lie
 * inside the length, so the dash is a stroke shorter and starts half a stroke later. Null: a full circle, which has no ends.
 */
export function ringDash(percent: number, r: number, stroke: number): { dash: number; around: number; offset: number } | null {
  if (percent >= 100) return null;
  const around = 2 * Math.PI * r;
  // A dash of 0 with round ends draws a dot, but not in every engine.
  return { dash: Math.max(0.01, Math.min((around * percent) / 100, around - MIN_GAP) - stroke), around, offset: -stroke / 2 };
}
