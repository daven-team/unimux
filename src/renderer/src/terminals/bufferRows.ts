// The rows of a terminal's buffer as text (find in a terminal, search in all of them, the web addresses).
import type { Terminal } from '@xterm/xterm';
import type { TerminalRow } from '../../../shared/terminalFind';

/** The rows `from` to `to` (without it) of the active buffer, with the cell of each character where a character is not one cell wide. */
export function readRows(term: Terminal, from = 0, to = term.buffer.active.length): TerminalRow[] {
  const buffer = term.buffer.active;
  const rows: TerminalRow[] = [];
  const cell = buffer.getNullCell();
  for (let y = from; y < to; y++) {
    const line = buffer.getLine(y);
    if (!line) { rows.push({ text: '', wrapped: false }); continue; }
    const continued = buffer.getLine(y + 1)?.isWrapped === true;
    const text = line.translateToString(!continued);
    if (!/[^\x20-\x7e]/.test(text)) { rows.push({ text, wrapped: line.isWrapped }); continue; }
    // Wide (CJK, emoji) or combined characters: map every UTF-16 unit to the column of its cell.
    let chars = '';
    const columns: number[] = [];
    const ends: number[] = [];
    for (let x = 0; x < line.length; x++) {
      if (!line.getCell(x, cell)) break;
      const width = cell.getWidth();
      if (width === 0) continue;
      const value = cell.getChars() || ' ';
      for (let i = 0; i < value.length; i++) { columns.push(x); ends.push(x + width); }
      chars += value;
    }
    if (!continued) {
      let keep = chars.length;
      while (keep > 0 && chars[keep - 1] === ' ') keep--;
      chars = chars.slice(0, keep);
      columns.length = keep;
    }
    columns.push(chars.length ? ends[chars.length - 1] : 0);
    rows.push({ text: chars, wrapped: line.isWrapped, columns });
  }
  return rows;
}
