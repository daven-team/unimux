// The web addresses that a terminal shows as plain text: under the pointer (a link of xterm) and in its newest lines (the
// palette). An address over a wrapped line is one.
import type { IBufferRange, Terminal } from '@xterm/xterm';
import type { TerminalRow } from '../../../shared/terminalFind';
import { webLinks } from '../../../shared/webLinks';
import { readRows } from './bufferRows';

/** An address longer than this many rows is none. */
const MOST_ROWS = 20;

const columnOf = (row: TerminalRow, offset: number): number => row.columns?.[offset] ?? offset;

/** The addresses that cross row `y` (from 1, as xterm asks). */
export function linksAt(term: Terminal, y: number): Array<{ url: string; range: IBufferRange }> {
  const buffer = term.buffer.active;
  let from = y - 1;
  while (from > 0 && y - from < MOST_ROWS && buffer.getLine(from)?.isWrapped) from--;
  let to = y;
  while (to - from < 2 * MOST_ROWS && buffer.getLine(to)?.isWrapped) to++;
  const rows = readRows(term, from, to);
  /** The cell of a character of the joined text. */
  const at = (offset: number) => {
    let row = 0;
    while (row < rows.length - 1 && offset >= rows[row].text.length) offset -= rows[row++].text.length;
    return { x: columnOf(rows[row], offset) + 1, y: from + row + 1 };
  };
  return webLinks(rows.map((row) => row.text).join(''))
    .map(({ url, from: first, to: end }) => ({ url, range: { start: at(first), end: at(end - 1) } }))
    .filter(({ range }) => range.start.y <= y && range.end.y >= y);
}

const RECENT_ROWS = 500;

/** Each address once, the newest first. */
export function recentLinks(term: Terminal): string[] {
  const { length } = term.buffer.active;
  const text = readRows(term, Math.max(0, length - RECENT_ROWS), length).map((row, i) => (row.wrapped || i === 0 ? row.text : `\n${row.text}`)).join('');
  return [...new Set(webLinks(text).map((link) => link.url).reverse())];
}
