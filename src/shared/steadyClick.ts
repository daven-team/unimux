// A click with a hand that is not quite still. A program that takes the mouse (Claude Code on its full screen) hears a move into
// the next cell as the start of a selection, and a cell is only some eight pixels wide: at its edge a move of one pixel made of
// a click on a row "copied 2 chars". Up to DRAG_PX the press and the release are one click, where the press was.

/** The pointer moved this far with the left button down: a drag, no click. */
export const DRAG_PX = 4;

export interface Press {
  x: number;
  y: number;
  /** It went further than DRAG_PX once: from there on everything is reported as it is. */
  hasMoved: boolean;
  /** The cell the program heard of. */
  cell?: string;
}

export const pressAt = (x: number, y: number): Press => ({ x, y, hasMoved: false });

export function moveTo(press: Press, x: number, y: number): void {
  if (Math.hypot(x - press.x, y - press.y) > DRAG_PX) press.hasMoved = true;
}

const REPORT = /^\x1b\[<(\d+);(\d+;\d+)([Mm])$/;

/** The report of the left button as the program is to hear it; null: not at all. Other data stays as it is. */
export function steadyReport(press: Press | undefined, data: string): string | null {
  const report = press && !press.hasMoved ? REPORT.exec(data) : null;
  if (!press || !report) return data;
  const [, code, cell, end] = report;
  const button = Number(code) & ~0b11100; // without Shift, Alt and Ctrl
  if (button === 0 && end === 'M') { press.cell = cell; return data; }
  if (press.cell === undefined) return data;
  if (button === 32) return null;
  return button === 0 ? `\x1b[<${code};${press.cell}m` : data;
}
