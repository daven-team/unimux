// Search in the text of every terminal at once: the lines of one of them that hold the words, the newest first.
import type { TerminalRow } from './terminalFind';

export interface TerminalLine {
  text: string;
  /** Its first row in the buffer. */
  row: number;
}
export interface TerminalHit extends TerminalLine {
  /** Where in the text the words are. */
  from: number;
  to: number;
}

/** The lines as they were printed: the rows of a wrapped one joined. */
export function terminalLines(rows: readonly TerminalRow[]): TerminalLine[] {
  const lines: TerminalLine[] = [];
  rows.forEach((row, index) => {
    const last = lines[lines.length - 1];
    if (row.wrapped && last) last.text += row.text;
    else lines.push({ text: row.text, row: index });
  });
  return lines;
}

/** `count`: the lines with the words in them; `hits`: at most `most` of these, the newest first. */
export function searchLines(lines: readonly TerminalLine[], query: string, most: number): { hits: TerminalHit[]; count: number } {
  const words = query.toLowerCase();
  const hits: TerminalHit[] = [];
  let count = 0;
  if (!words) return { hits, count };
  for (let i = lines.length - 1; i >= 0; i--) {
    const from = lines[i].text.toLowerCase().lastIndexOf(words);
    if (from < 0) continue;
    count++;
    if (hits.length < most) hits.push({ ...lines[i], from, to: from + words.length });
  }
  return { hits, count };
}

/** The part of a long line around the words, on one row of a list. */
export function hitExcerpt({ text, from, to }: Pick<TerminalHit, 'text' | 'from' | 'to'>, before = 40, length = 240): { before: string; match: string; after: string } {
  const start = from > before ? from - before : 0;
  return {
    before: (start > 0 ? '…' : '') + (start > 0 ? text.slice(start, from) : text.slice(0, from).trimStart()),
    match: text.slice(from, to),
    after: text.slice(to, start + length) + (text.length > start + length ? '…' : ''),
  };
}
