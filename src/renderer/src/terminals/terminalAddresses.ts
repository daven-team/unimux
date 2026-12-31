// The web addresses that a terminal shows as plain text: under the pointer (a link of xterm) and in its newest lines (the
// palette). An address over a wrapped line is one. The files it names are found the same way.
import type { IBufferRange, Terminal } from '@xterm/xterm';
import type { TerminalRow } from '../../../shared/terminalFind';
import { parsePrompt } from '../../../shared/agentInfer';
import { pathMentions } from '../../../shared/filePaths';
import { webLinks } from '../../../shared/webLinks';
import { readRows } from './bufferRows';

/** An address longer than this many rows is none. */
const MOST_ROWS = 20;

const columnOf = (row: TerminalRow, offset: number): number => row.columns?.[offset] ?? offset;

/** What `find` sees in the line that crosses row `y` (from 1, as xterm asks), with its place. */
function inLine<T extends { from: number; to: number }>(term: Terminal, y: number, find: (text: string) => T[]): Array<{ found: T; range: IBufferRange }> {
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
  return find(rows.map((row) => row.text).join(''))
    .map((found) => ({ found, range: { start: at(found.from), end: at(found.to - 1) } }))
    .filter(({ range }) => range.start.y <= y && range.end.y >= y);
}

/** The addresses that cross row `y`. */
export const linksAt = (term: Terminal, y: number): Array<{ url: string; range: IBufferRange }> => inLine(term, y, webLinks).map(({ found, range }) => ({ url: found.url, range }));

/** What looks like a file in the line that crosses row `y`. */
export const pathsAt = (term: Terminal, y: number): Array<{ text: string; range: IBufferRange }> => inLine(term, y, pathMentions).map(({ found, range }) => ({ text: found.text, range }));

const PROMPT_ROWS = 300;

/** The folder that the prompt above row `y` names (PowerShell, cmd): where the command ran that printed this row. */
export function folderAt(term: Terminal, y: number): string | undefined {
  const buffer = term.buffer.active;
  for (let row = y - 1; row >= Math.max(0, y - PROMPT_ROWS); row--) {
    const line = buffer.getLine(row);
    const folder = line && !line.isWrapped ? parsePrompt(line.translateToString(true))?.cwd : null;
    if (folder) return folder;
  }
  return undefined;
}

const RECENT_ROWS = 500;

const recentText = (term: Terminal): string => {
  const { length } = term.buffer.active;
  return readRows(term, Math.max(0, length - RECENT_ROWS), length).map((row, i) => (row.wrapped || i === 0 ? row.text : `\n${row.text}`)).join('');
};

/** Each address once, the newest first. */
export const recentLinks = (term: Terminal): string[] => [...new Set(webLinks(recentText(term)).map((link) => link.url).reverse())];

const MOST_PATHS = 60;

/** What looks like a file in the newest rows: each once, the newest first. */
export const recentPaths = (term: Terminal): string[] => [...new Set(recentText(term).split('\n').flatMap(pathMentions).map((path) => path.text).reverse())].slice(0, MOST_PATHS);
