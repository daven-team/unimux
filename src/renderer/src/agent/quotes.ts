/**
 * Quotes in a message of the user. The agent, the logs and the queue have them as lines with "> " before the words; the
 * window draws them as blocks. A line belongs to a quote when it starts with "> " or is just ">", outside of fenced code, and
 * the lines around it that do so have a text: so ">=", ">>>" and the lone ">" that ends a tag in pasted code stay as they are.
 * `split_quotes` in `unimux-chat/src/thread_rules.rs` reads the start of a message the same way.
 */
export interface MessagePart {
  isQuote: boolean;
  /** Of a quote without its signs; one may hold another quote, with the signs of that. */
  text: string;
}

const isQuoteLine = (line: string): boolean => line === '>' || line.startsWith('> ');
const isBlank = (line: string): boolean => line.trim() === '';

/** The lines without the empty ones at the start (and at the end). */
function trimmed(lines: readonly string[], isStart: boolean, isEnd: boolean): string[] {
  const from = isStart ? lines.findIndex((line) => !isBlank(line)) : 0;
  let to = lines.length;
  while (isEnd && to > 0 && isBlank(lines[to - 1])) to--;
  return from < 0 ? [] : lines.slice(from, to);
}

/** The message as runs of lines that are a quote or not; together they are all of its lines. */
function runsOf(text: string): { isQuote: boolean; lines: string[] }[] {
  const runs: { isQuote: boolean; lines: string[] }[] = [];
  let fence = '';
  for (const line of text.split(/\r?\n/)) {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    const isQuote = fence === '' && isQuoteLine(line);
    // A fence ends with as many of its signs or more, and nothing behind them.
    if (fence !== '') {
      if (mark && mark[1].startsWith(fence) && isBlank(mark[2])) fence = '';
    } else if (mark && !(mark[1][0] === '`' && mark[2].includes('`'))) fence = mark[1];
    const last = runs.at(-1);
    if (last?.isQuote === isQuote) last.lines.push(line);
    else runs.push({ isQuote, lines: [line] });
  }
  const joined: typeof runs = [];
  for (const { isQuote, lines } of runs) {
    const is = isQuote && lines.some((line) => !isBlank(line.slice(1)));
    const last = joined.at(-1);
    // Not `push(...lines)`: a pasted log has more lines than a call takes arguments.
    if (last?.isQuote === is) for (const line of lines) last.lines.push(line);
    else joined.push({ isQuote: is, lines });
  }
  return joined;
}

const saidIn = (lines: readonly string[]): string => trimmed(lines.map((line) => line.slice(2)), true, true).join('\n');

/** The quotes of a message and the texts around them, in their order. A message without a quote is one text, unchanged. */
export function partsOf(text: string): MessagePart[] {
  const runs = isQuoted(text) ? runsOf(text) : [];
  if (!runs.some(({ isQuote }) => isQuote)) return [{ isQuote: false, text }];
  return runs.flatMap(({ isQuote, lines }, i) => {
    // The empty lines next to a quote are the space around it.
    const said = isQuote ? saidIn(lines) : trimmed(lines, i > 0, i < runs.length - 1).join('\n');
    return said === '' ? [] : [{ isQuote, text: said }];
  });
}

/** Whether a message may hold a quote at all: most do not. */
const isQuoted = (text: string): boolean => text.startsWith('>') || text.includes('\n>');

const asQuote = (text: string): string => text.trim().split(/\r?\n/).map((line) => (line ? `> ${line}` : '>')).join('\n');

/** The one text that is sent: the quotes above the words. */
export const withQuotes = (quotes: readonly string[] = [], words: string): string => [...quotes.map(asQuote), ...(words ? [words] : [])].join('\n\n');

export interface SplitMessage {
  quotes: string[];
  /** The words below the quotes. */
  text: string;
  /** What stands before `text` in the message as it is. */
  head: string;
}

/**
 * Takes a message apart into the quotes it starts with and the words below them, for a field to write in. A quote nothing
 * stands below stays text: a quote alone cannot be sent, a text can. `hasMore`: the message has pictures, so it can go anyway.
 */
export function splitQuotes(message: string, hasMore = false): SplitMessage {
  const runs = isQuoted(message) ? runsOf(message) : [];
  const quotes: { text: string; at: number }[] = [];
  let at = 0;
  let words = -1;
  for (const { isQuote, lines } of runs) {
    if (isQuote) quotes.push({ text: saidIn(lines), at });
    else if (quotes.length === 0 && !lines.every(isBlank)) break;
    else if (!lines.every(isBlank)) {
      words = at + lines.findIndex((line) => !isBlank(line));
      break;
    }
    at += lines.length;
  }
  if (quotes.length === 0) return { quotes: [], text: message, head: '' };
  if (words < 0) words = hasMore ? at : quotes.pop()!.at;
  const start = lineStart(message, words);
  return { quotes: quotes.map(({ text }) => text), text: message.slice(start), head: message.slice(0, start) };
}

/** Puts `words` below the quotes in `head`, which stay as they are: there is no empty line below the question of an agent. */
export const belowQuotes = (head: string, words: string): string =>
  (head && words && !head.endsWith('\n') ? `${head}\n\n${words}` : head + words);

/** Where the line `n` of a text begins. */
function lineStart(text: string, n: number): number {
  let start = 0;
  for (let i = 0; i < n; i++) {
    const end = text.indexOf('\n', start);
    if (end < 0) return text.length;
    start = end + 1;
  }
  return start;
}

/** A message as `withQuotes` writes it: the same one reads the same after a look into the composer. */
export function sameQuotes(message: string): string {
  const { quotes, text } = splitQuotes(message);
  return withQuotes(quotes, text);
}

/** How many quotes in one another are drawn; what is deeper keeps its signs. */
export const MAX_DEPTH = 6;

/** What a quote says, for a line or two of it: without the signs of the quotes in it. */
export function plainQuote(text: string, depth = 1): string {
  return partsOf(text).map((part) => (part.isQuote && depth < MAX_DEPTH ? plainQuote(part.text, depth + 1) : part.text)).join('\n');
}

/** What the user wrote in a message, without what it quotes; the quotes when there is nothing else. */
export function ownWords(message: string): string {
  const words = partsOf(message).filter(({ isQuote }) => !isQuote).map(({ text }) => text);
  return words.length > 0 ? words.join('\n\n') : plainQuote(message);
}

const FOLD_LINES = 3;
const FOLD_CHARS = 300;

/** Whether a quote in a message is folded until the user opens it. */
export const isLongQuote = (text: string): boolean => text.length > FOLD_CHARS || text.split('\n').length > FOLD_LINES;
