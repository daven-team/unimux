/** What the user drew on the picture, in its pixels. One function draws it, for the page and for the picture that goes out. */
import { MARK_INK, type MarkColor } from '../../../shared/screenPicture';
import { clamp, type Area, type Point, type Size } from './area';

export const TOOLS = ['arrow', 'box', 'pen', 'text'] as const;
export type Tool = (typeof TOOLS)[number];

export type Mark =
  | { tool: 'arrow' | 'box'; color: MarkColor; from: Point; to: Point }
  | { tool: 'pen'; color: MarkColor; points: readonly Point[] }
  | { tool: 'text'; color: MarkColor; text: string } & Placed;

/** Where a text stands. `at`: the left end of the line, in the middle of its height. `scale`: 1 unless it had to be made smaller. */
export interface Placed { at: Point; scale: number }

/** The font size of a text, for a unit of 1. */
export const TEXT_SIZE = 20;
const FONT = '"Inter Variable", "Segoe UI", system-ui, sans-serif';
export const fontOf = (unit: number): string => `600 ${TEXT_SIZE * unit}px ${FONT}`;
/** The agent gets a picture of at most this many pixels a side (`AGENT_SIDE`), so on a larger one the lines have to be thicker. */
const SEEN_SIDE = 1600;

/** How large everything is drawn: by the pixels of the page, and by how much the picture is made smaller later. */
export const unitOf = (area: Size, perPagePixel: number): number => Math.max(perPagePixel, Math.max(area.width, area.height) / SEEN_SIDE);

/** Smaller than this nobody reads it. */
const LEAST_SCALE = 0.6;
/** How wide a text is in the font of a unit. */
export type Measure = (text: string, unit: number) => number;

/** The place of a text that was begun at `from`, as a whole in the area: it moves to the left as it grows, and gets smaller once it
 *  has the whole width. Null: there is no room for it. */
export function placeText(text: string, from: Point, area: Area, unit: number, measure: Measure): Placed | null {
  const margin = 4 * unit;
  const room = Math.max(0, area.width - 2 * margin);
  let [scale, width] = [1, measure(text, unit)];
  while (width > room) {
    if (scale <= LEAST_SCALE) return null;
    // A little less than what is right, or it could miss by a hair for ever.
    scale = Math.max(LEAST_SCALE, scale * room / width * 0.99);
    width = measure(text, unit * scale);
  }
  const half = TEXT_SIZE * 0.75 * unit * scale;
  return {
    at: {
      x: clamp(from.x, area.x + margin, area.x + area.width - margin - width),
      y: clamp(from.y, area.y + half, area.y + area.height - half),
    },
    scale,
  };
}

const distance = (a: Point, b: Point): number => Math.hypot(b.x - a.x, b.y - a.y);

/** What a pull with a tool draws. Null: hardly moved, so nothing was meant. */
export function markOf(tool: Tool, color: MarkColor, points: readonly Point[], unit: number): Mark | null {
  const [from, to] = [points[0], points[points.length - 1]];
  if (!from || !to || tool === 'text') return null;
  // A dot is a mark of the pen.
  if (tool === 'pen') return { tool, color, points };
  return distance(from, to) < 6 * unit ? null : { tool, color, from, to };
}

type Pen = Pick<CanvasRenderingContext2D, 'beginPath' | 'moveTo' | 'lineTo' | 'quadraticCurveTo' | 'closePath' | 'rect' | 'stroke' | 'fill' | 'strokeText' | 'fillText'>
  & { strokeStyle: unknown; fillStyle: unknown; lineWidth: number; lineCap: string; lineJoin: string; font: string; textBaseline: string };

/** The path of a mark; answers whether it is filled too. */
function trace(pen: Pen, mark: Exclude<Mark, { tool: 'text' }>, unit: number): boolean {
  pen.beginPath();
  if (mark.tool === 'box') {
    const { from, to } = mark;
    pen.rect(Math.min(from.x, to.x), Math.min(from.y, to.y), Math.abs(to.x - from.x), Math.abs(to.y - from.y));
    return false;
  }
  if (mark.tool === 'pen') {
    const [first, ...rest] = mark.points;
    pen.moveTo(first.x, first.y);
    if (rest.length === 0) pen.lineTo(first.x + 0.01, first.y);
    // Through the middle between two points, so a quick line has no corners.
    rest.forEach((point, i) => {
      const next = rest[i + 1];
      if (next) pen.quadraticCurveTo(point.x, point.y, (point.x + next.x) / 2, (point.y + next.y) / 2);
      else pen.lineTo(point.x, point.y);
    });
    return false;
  }
  const { from, to } = mark;
  const long = Math.min(16 * unit, distance(from, to) * 0.6);
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const back = (turn: number, by: number): Point => ({ x: to.x - Math.cos(angle + turn) * by, y: to.y - Math.sin(angle + turn) * by });
  const neck = back(0, long * 0.8);
  pen.moveTo(from.x, from.y);
  pen.lineTo(neck.x, neck.y);
  const [left, right] = [back(0.48, long), back(-0.48, long)];
  pen.moveTo(to.x, to.y);
  pen.lineTo(left.x, left.y);
  pen.lineTo(right.x, right.y);
  pen.closePath();
  return true;
}

/** Draws `marks` in the pixels of the picture: first the edge, then the mark. */
export function drawMarks(pen: Pen, marks: readonly Mark[], unit: number): void {
  pen.lineCap = 'round';
  pen.lineJoin = 'round';
  const line = 3 * unit;
  const edge = 2 * unit;
  for (const mark of marks) {
    const { ink, edge: around } = MARK_INK[mark.color];
    if (mark.tool === 'text') {
      pen.font = fontOf(unit * mark.scale);
      pen.textBaseline = 'middle';
      pen.strokeStyle = around;
      pen.lineWidth = 2 * edge * mark.scale;
      pen.strokeText(mark.text, mark.at.x, mark.at.y);
      pen.fillStyle = ink;
      pen.fillText(mark.text, mark.at.x, mark.at.y);
      continue;
    }
    for (const [color, width] of [[around, line + edge], [ink, line]] as const) {
      const isFilled = trace(pen, mark, unit);
      pen.strokeStyle = color;
      pen.lineWidth = width;
      pen.stroke();
      pen.fillStyle = color;
      if (isFilled) pen.fill();
    }
  }
}
