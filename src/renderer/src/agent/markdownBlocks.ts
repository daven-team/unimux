/**
 * An assistant message as a list of top-level Markdown blocks. While it streams, only its last block still changes, so the
 * finished ones are parsed, sanitized and drawn once.
 */
import { Lexer } from 'marked';
import { closeEmphasis } from './openEmphasis';

export interface MdBlock {
  /** FNV-1a (32-bit hex) of `raw`. */
  hash: string;
  raw: string;
  /** The last block of a message that still streams: more of it may come. */
  open: boolean;
  /** A fenced block with a chart (docs/dashboard-charts.md). */
  chart: boolean;
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** The line breaks `marked` works with. */
const normalized = (text: string): string => text.replace(/\r\n|\r/g, '\n');

/** The blocks of a normalized text from `from` on, each with where it starts. */
function lexBlocks(text: string, from: number, complete: boolean): { block: MdBlock; start: number }[] {
  const found: { block: MdBlock; start: number }[] = [];
  let start = from;
  // Only the block level: `marked.lexer` also parses the text inside the blocks, which takes most of its time.
  for (const token of new Lexer().blockTokens(text.slice(from))) {
    const { raw, type } = token;
    if (type !== 'space') found.push({ block: { hash: fnv1a(raw), raw, open: false, chart: type === 'code' && token.lang === 'chart' }, start });
    start += raw.length;
  }
  const last = found.at(-1);
  if (last) last.block.open = !complete;
  return found;
}

export function splitMarkdownBlocks(text: string, complete: boolean): MdBlock[] {
  return lexBlocks(normalized(text), 0, complete).map(({ block }) => block);
}

/**
 * `splitMarkdownBlocks` for a text that grows: only its end is parsed again, and the blocks before it stay the same objects.
 * New text can still join the last block to the one before it ("1. a", then "2" and "2. b"), but reaches no further back.
 */
export function createBlockSplitter(): (text: string, complete: boolean) => MdBlock[] {
  let settled: MdBlock[] = [];
  let settledText = '';
  return (text, complete) => {
    const source = normalized(text);
    if (!source.startsWith(settledText)) {
      settled = [];
      settledText = '';
    }
    const tail = lexBlocks(source, settledText.length, complete);
    const blocks = [...settled, ...tail.map(({ block }) => block)];
    if (tail.length > 2) {
      settled = blocks.slice(0, -2);
      settledText = source.slice(0, tail[tail.length - 2].start);
    }
    return blocks;
  };
}

/** The chart text of a block with `chart`. */
export function chartSource(raw: string): string {
  const token = new Lexer().blockTokens(raw)[0];
  return token?.type === 'code' ? token.text : '';
}

/**
 * The html of blocks, kept for the `max` used last. An open block is rendered every time, as its text differs with every
 * call, and with the marks of its emphasis closed. `kind` tells apart blocks of the same text that are drawn differently.
 */
export function createBlockRenderer(render: (raw: string, highlighted: boolean) => string, max = 2000): {
  html(block: MdBlock, highlighted: boolean, kind?: string): string;
  size(): number;
} {
  // `raw` tells apart two blocks with the same hash. A Map keeps the order of insertion: the first one was used longest ago.
  const kept = new Map<string, { raw: string; html: string }>();
  return {
    html(block, highlighted, kind = '') {
      if (block.open) return render(closeEmphasis(block.raw), highlighted);
      const key = `${block.hash}${highlighted ? 'h' : 'p'}${kind}`;
      const known = kept.get(key);
      const entry = known?.raw === block.raw ? known : { raw: block.raw, html: render(block.raw, highlighted) };
      kept.delete(key);
      kept.set(key, entry);
      if (kept.size > max) kept.delete(kept.keys().next().value!);
      return entry.html;
    },
    size: () => kept.size,
  };
}
