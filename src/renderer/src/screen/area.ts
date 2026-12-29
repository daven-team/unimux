/** The part of the picture the user chose, in whole pixels of the picture, and where the things around it stand. Pure. */
import type { ScreenWindow } from '../../../shared/screenPicture';

export interface Point { x: number; y: number }
export interface Size { width: number; height: number }
export type Area = Point & Size;

/** Smaller is no choice but a hand that shook. */
export const LEAST = 8;

export const clamp = (value: number, from: number, to: number): number => Math.min(Math.max(value, from), Math.max(from, to));

/** A place on the page as one in the picture. The size of the page says how much a pixel is, not the scale the browser tells: that
 *  one has the text size of Windows in it. */
export const toPicture = (at: Point, view: Size, picture: Size): Point => ({
  x: clamp(at.x * picture.width / view.width, 0, picture.width),
  y: clamp(at.y * picture.height / view.height, 0, picture.height),
});

/** An area of the picture as a place on the page. */
export function toPage({ x, y, width, height }: Area, view: Size, picture: Size): Area {
  const [across, down] = [view.width / picture.width, view.height / picture.height];
  return { x: x * across, y: y * down, width: width * across, height: height * down };
}

export const wholeOf = ({ width, height }: Size): Area => ({ x: 0, y: 0, width, height });

/** What was drawn from `a` to `b`: only pixels that lie in it as a whole. Null: too small. */
export function areaOf(a: Point, b: Point): Area | null {
  const [x, y] = [Math.ceil(Math.min(a.x, b.x)), Math.ceil(Math.min(a.y, b.y))];
  const [width, height] = [Math.floor(Math.max(a.x, b.x)) - x, Math.floor(Math.max(a.y, b.y)) - y];
  return width >= LEAST && height >= LEAST ? { x, y, width, height } : null;
}

const has = (area: Area, { x, y }: Point): boolean => x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height;

/** What a click takes: the front window there, on the desktop the whole display. */
export function windowAt(at: Point | null, windows: readonly ScreenWindow[], picture: Size): Area {
  const { x, y, width, height } = (at && windows.find((window) => has(window, at) && window.width >= LEAST && window.height >= LEAST)) ?? wholeOf(picture);
  return { x, y, width, height };
}

/** The side or corner of an area that the pointer has: compass letters; `in` and `out` of it otherwise. */
export type Grip = 'n' | 's' | 'w' | 'e' | 'nw' | 'ne' | 'sw' | 'se' | 'in' | 'out';

/** `reach`: how far from a line it still counts. Half of it inside, or a small area could not be drawn in. */
export function gripAt(area: Area, at: Point, reach: number): Grip {
  const [right, bottom] = [area.x + area.width, area.y + area.height];
  if (at.x < area.x - reach || at.x > right + reach || at.y < area.y - reach || at.y > bottom + reach) return 'out';
  const near = (value: number, line: number, inward: 1 | -1): boolean => (value - line) * inward <= reach / 2;
  const down = near(at.y, area.y, 1) ? 'n' : near(at.y, bottom, -1) ? 's' : '';
  const across = near(at.x, area.x, 1) ? 'w' : near(at.x, right, -1) ? 'e' : '';
  return `${down}${across}` as Grip || 'in';
}

/** Moves the sides that `grip` has by whole pixels; they stay in the picture and never pass each other. */
export function pullArea(area: Area, grip: Grip, by: Point, picture: Size): Area {
  let [left, top, right, bottom] = [area.x, area.y, area.x + area.width, area.y + area.height];
  if (grip.includes('w')) left = clamp(Math.round(left + by.x), 0, right - LEAST);
  if (grip.includes('e')) right = clamp(Math.round(right + by.x), left + LEAST, picture.width);
  if (grip.includes('n')) top = clamp(Math.round(top + by.y), 0, bottom - LEAST);
  if (grip.includes('s')) bottom = clamp(Math.round(bottom + by.y), top + LEAST, picture.height);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export const moveArea = (area: Area, by: Point, picture: Size): Area => ({
  ...area, x: clamp(area.x + by.x, 0, picture.width - area.width), y: clamp(area.y + by.y, 0, picture.height - area.height),
});

/** Where the bar stands: under the area at its right end, over it where there is no room, else in it. All in pixels of the page. */
export function placeBar(area: Area, bar: Size, view: Size, gap = 8): Point {
  const under = area.y + area.height + gap;
  const over = area.y - gap - bar.height;
  const y = under + bar.height + gap <= view.height ? under : over >= gap ? over : view.height - bar.height - gap;
  return { x: clamp(area.x + area.width - bar.width, gap, view.width - bar.width - gap), y };
}
