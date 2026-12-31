/** The camera of the canvas: a place of the world is at `place * zoom + (x, y)` in the window of the canvas. */
import type { Point, Rect } from './flowLayout';

export interface Camera { x: number; y: number; zoom: number }
export interface View { w: number; h: number }

export const ZOOM = { min: 0.25, max: 2 } as const;
const STEPS = [0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 2];

export const clampZoom = (zoom: number): number => Math.min(ZOOM.max, Math.max(ZOOM.min, zoom));

export const toWorld = ({ x, y, zoom }: Camera, at: Point): Point => ({ x: (at.x - x) / zoom, y: (at.y - y) / zoom });

export const panBy = (camera: Camera, dx: number, dy: number): Camera => ({ ...camera, x: camera.x + dx, y: camera.y + dy });

/** Another zoom; what is at `at` (the pointer) stays there. */
export function zoomAt(camera: Camera, at: Point, zoom: number): Camera {
  const next = clampZoom(zoom);
  const ratio = next / camera.zoom;
  return { x: at.x - (at.x - camera.x) * ratio, y: at.y - (at.y - camera.y) * ratio, zoom: next };
}

/** The next round step of the zoom, for the buttons and the keys. */
export function nextZoom(zoom: number, direction: 1 | -1): number {
  const near = 0.01;
  const next = direction > 0 ? STEPS.find((step) => step > zoom + near) : [...STEPS].reverse().find((step) => step < zoom - near);
  return next ?? clampZoom(zoom);
}

export interface Room { top: number; right: number; bottom: number; left: number }

/** All of `rect` in the middle of what `room` leaves free. */
export function fit(rect: Rect, view: View, room: Room, most = 1): Camera {
  const w = Math.max(1, view.w - room.left - room.right);
  const h = Math.max(1, view.h - room.top - room.bottom);
  const zoom = Math.min(most, clampZoom(Math.min(w / rect.w, h / rect.h)));
  return { x: room.left + (w - rect.w * zoom) / 2 - rect.x * zoom, y: room.top + (h - rect.h * zoom) / 2 - rect.y * zoom, zoom };
}

/** How a flow is shown first: all of it while it can still be read, else its beginning. */
export function firstLook(bounds: Rect, start: Rect, view: View, room: Room, readable = 0.85): Camera {
  const whole = fit(bounds, view, room);
  if (whole.zoom >= readable) return whole;
  const h = view.h - room.top - room.bottom;
  return { x: room.left - bounds.x * readable, y: room.top + h / 2 - (start.y + start.h / 2) * readable, zoom: readable };
}

/** The canvas got another size: what was in its middle stays there. */
export const keepMiddle = (camera: Camera, before: View, after: View): Camera => panBy(camera, (after.w - before.w) / 2, (after.h - before.h) / 2);

/** The least move that shows `rect`, at a zoom of at least `least`. What is larger than the window shows its beginning. */
export function reveal(camera: Camera, rect: Rect, view: View, room: Room, least = 0): Camera {
  const zoom = Math.max(camera.zoom, least);
  const near = zoom === camera.zoom ? camera : zoomAt(camera, { x: (rect.x + rect.w / 2) * camera.zoom + camera.x, y: rect.y * camera.zoom + camera.y }, zoom);
  const along = (offset: number, at: number, size: number, from: number, to: number): number => {
    const start = at * zoom + offset;
    const end = start + size * zoom;
    if (start < from || end - start > to - from) return offset + from - start;
    return end > to ? offset + to - end : offset;
  };
  return { x: along(near.x, rect.x, rect.w, room.left, view.w - room.right), y: along(near.y, rect.y, rect.h, room.top, view.h - room.bottom), zoom };
}

/** Some of the flow stays in sight, however far the user pulls. */
export function keepNear(camera: Camera, bounds: Rect, view: View, edge = 96): Camera {
  const held = (offset: number, at: number, size: number, length: number): number =>
    Math.min(length - edge - at * camera.zoom, Math.max(edge - (at + size) * camera.zoom, offset));
  return { ...camera, x: held(camera.x, bounds.x, bounds.w, view.w), y: held(camera.y, bounds.y, bounds.h, view.h) };
}

/** One frame of `ms` on the way to `goal`; answers the goal itself once nobody would see the rest. */
export function glide(from: Camera, goal: Camera, ms: number, slowness = 55): Camera {
  const part = 1 - Math.exp(-ms / slowness);
  const next = { x: from.x + (goal.x - from.x) * part, y: from.y + (goal.y - from.y) * part, zoom: from.zoom + (goal.zoom - from.zoom) * part };
  const isThere = Math.abs(goal.x - next.x) < 0.3 && Math.abs(goal.y - next.y) < 0.3 && Math.abs(goal.zoom - next.zoom) < 0.0008;
  return isThere ? goal : next;
}

export interface WheelTurn { deltaX: number; deltaY: number; deltaMode: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; wheelDeltaY?: number }
export type WheelUse = 'zoom' | 'pan';

/** A wheel of a mouse zooms, as does a pinch (which comes with `ctrlKey`); two fingers on a pad move, and so does Shift with a wheel. */
export function wheelUse(turn: WheelTurn): WheelUse {
  if (turn.ctrlKey || turn.metaKey) return 'zoom';
  if (turn.shiftKey || turn.deltaX !== 0) return 'pan';
  // A notch of a mouse is 120 in the old field, at every scale of the screen; a pad gives whatever the fingers did.
  const notch = turn.wheelDeltaY;
  return turn.deltaMode !== 0 || (notch !== undefined && notch !== 0 && notch % 120 === 0) ? 'zoom' : 'pan';
}

const LINE = 16;
export const wheelPixels = ({ deltaX, deltaY, deltaMode, shiftKey }: WheelTurn): Point => {
  const unit = deltaMode === 0 ? 1 : LINE;
  return shiftKey && deltaX === 0 ? { x: deltaY * unit, y: 0 } : { x: deltaX * unit, y: deltaY * unit };
};

/** By how much one event of the wheel zooms: a notch of a mouse by about a fifth, a pinch as fast as the fingers. */
export function wheelZoom(turn: WheelTurn): number {
  const { y } = wheelPixels({ ...turn, shiftKey: false });
  const isNotch = Math.abs(y) >= 40;
  return Math.exp(-(isNotch ? Math.sign(y) * Math.min(Math.abs(y), 240) * 0.0018 : y * 0.01));
}

/** The dots of the ground: how far apart they are at this zoom, never so close that they turn into a grey. */
export function dotStep(zoom: number, base = 24): number {
  let step = base * zoom;
  while (step < 16) step *= 2;
  return step;
}

/** Where a place comes back to within one step of the dots. */
export const within = (value: number, step: number): number => ((value % step) + step) % step;
