/** Closes the emphasis a streaming text has open, so its marks never show as text while the rest is on its way. */

interface Mark {
  char: string;
  count: number;
  /** Opened inside a word ("2*3"): it may pair with a later mark, but is not taken for emphasis before that. */
  inWord: boolean;
}

/** This runs with every piece of a text the agent chooses: beyond these the marks show for a moment instead. */
const MAX_TEXT = 10_000;
const MAX_OPEN = 64;

const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})/;
/** A line that starts a text of its own: a list item, a heading, a table row. */
const STARTS_TEXT = /^\s*(?:[-*+]\s|\d{1,9}[.)]\s|#{1,6}\s|\|)/;
const RULE = /^\s*([*_])(?:\s*\1){2,}\s*$/;
/** `](address)` or a bare address, from `lastIndex` on. */
const ADDRESS = /\]\([^)\s]*\)?|https?:\/\/[^\s<*~]+/y;
const WORD = /[\p{L}\p{N}]/u;
/** What may stand before a mark that opens emphasis outside a word. */
const BEFORE_OPEN = /[\s([{"'\u201E\u201C\u201D\u00AB*_~>|:/-]/;

/** Whether the text ends inside a fenced code block. */
function endsInFence(lines: readonly string[]): boolean {
  let fence = '';
  for (const line of lines) {
    // A fence in a list item is indented.
    const mark = FENCE_LINE.exec(line.replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s+|^\s+/, ''))?.[1];
    if (!mark) continue;
    if (!fence) fence = mark;
    else if (mark[0] === fence[0] && mark.length >= fence.length) fence = '';
  }
  return fence !== '';
}

/** Where the inline text the end of `raw` belongs to starts: emphasis reaches over neither a blank line nor a list item. */
function tailStart(lines: readonly string[]): number {
  let i = lines.length - 1;
  while (i > 0 && !STARTS_TEXT.test(lines[i]) && lines[i - 1].trim() !== '' && !/^\s*#{1,6}\s/.test(lines[i - 1])) i--;
  const before = lines.slice(0, i).reduce((n, line) => n + line.length + 1, 0);
  // Each cell of a table is a text of its own.
  return before + (/^\s*\|/.test(lines[i]) ? lines[i].lastIndexOf('|') + 1 : 0);
}

/** Closes the marks on `stack` a run of `count` characters closes; the characters that closed nothing. */
function closeMarks(stack: Mark[], char: string, count: number): number {
  let left = count;
  while (left > 0) {
    let at = stack.length - 1;
    while (at >= 0 && !(stack[at].char === char && (stack[at].count <= left || stack[at].count === 3))) at--;
    if (at < 0) break;
    const mark = stack[at];
    const used = Math.min(mark.count, left);
    stack.length = used === mark.count ? at : at + 1;
    mark.count -= used;
    left -= used;
  }
  return left;
}

/** `raw`: the last block of a streaming message. Text without open emphasis, and code, comes back as it is. */
export function closeEmphasis(raw: string): string {
  if (!/[*_~]/.test(raw)) return raw;
  const lines = raw.split('\n');
  const text = raw.trimEnd();
  if (/^(?: {4}|\t)/.test(raw) || endsInFence(lines) || RULE.test(text.slice(text.lastIndexOf('\n') + 1))) return raw;
  const stack: Mark[] = [];
  let end = text.length;
  let i = tailStart(lines);
  if (text.length - i > MAX_TEXT) return raw;
  while (i < text.length) {
    const char = text[i];
    if (char === '\\') { i += 2; continue; }
    // The address of a link, also a bare one.
    if (char === ']' || char === 'h') {
      ADDRESS.lastIndex = i;
      i = ADDRESS.test(text) ? ADDRESS.lastIndex : i + 1;
      continue;
    }
    if (char !== '`' && char !== '*' && char !== '_' && char !== '~') { i++; continue; }
    let next = i + 1;
    while (text[next] === char) next++;
    const count = next - i;
    if (char === '`') {
      const ticks = '`'.repeat(count);
      let close = text.indexOf(ticks, next);
      while (close >= 0 && text[close + count] === '`') {
        // A longer run closes nothing.
        while (text[close] === '`') close++;
        close = text.indexOf(ticks, close);
      }
      // The code is not finished: whatever is in it is no mark.
      if (close < 0) break;
      i = close + count;
      continue;
    }
    if (count > 3 || (char === '~' && count !== 2)) {
      // A single "~" is "about", unless it is the last character: it may be the first half of a mark.
      const isHalf = char === '~' && count === 1 && next === text.length && (/^$|\s/.test(text[i - 1] ?? '') || stack.at(-1)?.char === '~');
      if (isHalf) end = i;
      i = next;
      continue;
    }
    const before = text[i - 1] ?? ' ';
    const after = text[next] ?? ' ';
    const isLast = next === text.length;
    const canClose = !/\s/.test(before) && (char !== '_' || !WORD.test(after));
    const canOpen = !/\s/.test(after) && (char !== '_' || !WORD.test(before));
    let left = canClose ? closeMarks(stack, char, count) : count;
    if (isLast) {
      // Nothing follows yet: the first half of a closing mark, or a mark that will open.
      if (left > 0 && (/\s/.test(before) || (left < count || stack.some((m) => m.char === char)))) { end = next - left; left = 0; }
    } else if (left > 0 && canOpen) {
      if (stack.length === MAX_OPEN) return raw;
      stack.push({ char, count: left, inWord: !BEFORE_OPEN.test(before) });
    }
    i = next;
  }
  const open = stack.filter((m) => !m.inWord).reverse().map((m) => m.char.repeat(m.count)).join('');
  if (open === '' && end === text.length) return raw;
  return text.slice(0, end).trimEnd() + open + raw.slice(text.length);
}
