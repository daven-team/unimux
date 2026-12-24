/**
 * An assistant message as a list of top-level Markdown blocks. While it streams, only its last block still changes, so the
 * finished ones are parsed, sanitized and drawn once.
 */
import { Lexer, type Token, type Tokens } from 'marked';
import { closeEmphasis } from './openEmphasis';

/** `[label]: address`, with the label in the form in which `marked` compares labels. */
interface Definition {
  label: string;
  raw: string;
}

export interface MdBlock {
  /** FNV-1a (32-bit hex) of `raw`. */
  hash: string;
  raw: string;
  /** The last block of a message that still streams: more of it may come. */
  open: boolean;
  /** A fenced block with a chart (docs/dashboard-charts.md). */
  chart: boolean;
  /** The definitions in this block, also those in a list or a quote. A definition of its own is a block that draws nothing. */
  defines?: Definition[];
  /** The definitions from the whole message that this block names, as it is drawn alone. */
  refs?: string;
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** The line breaks `marked` works with. */
const normalized = (text: string): string => text.replace(/\r\n|\r/g, '\n');

/** The definitions in a token, in the order of the text; lists and quotes can hold them at any depth. */
function definitionsIn(token: Token): Definition[] {
  if (token.type === 'def') return [{ label: token.tag, raw: token.raw.trim() }];
  if (token.type === 'list') return (token as Tokens.List).items.flatMap((item) => item.tokens.flatMap(definitionsIn));
  if (token.type === 'blockquote') return (token as Tokens.Blockquote).tokens.flatMap(definitionsIn);
  return [];
}

/** The blocks of a normalized text from `from` on, each with where it starts. */
function lexBlocks(text: string, from: number, complete: boolean): { block: MdBlock; start: number }[] {
  const found: { block: MdBlock; start: number }[] = [];
  let start = from;
  // Only the block level: `marked.lexer` also parses the text inside the blocks, which takes most of its time.
  for (const token of new Lexer().blockTokens(text.slice(from))) {
    const { raw, type } = token;
    if (type !== 'space') {
      const block: MdBlock = { hash: fnv1a(raw), raw, open: false, chart: type === 'code' && token.lang === 'chart' };
      const defines = definitionsIn(token);
      if (defines.length > 0) block.defines = defines;
      found.push({ block, start });
    }
    start += raw.length;
  }
  const last = found.at(-1);
  if (last) last.block.open = !complete;
  return found;
}

/** Brackets in a fence are code. */
const FENCED = /^ {0,3}(?:```|~~~)/;

/** What stands in brackets, without brackets in it. */
const LABEL = /\[((?:\\.|[^\[\]\\])+)\]/g;

/** `blocks` with the definitions they name; one that names none stays the same object. */
function withRefs(blocks: MdBlock[]): MdBlock[] {
  const definitions = new Map<string, string>();
  // The first one counts, as in Markdown.
  for (const { label, raw } of blocks.flatMap(({ defines }) => defines ?? [])) if (!definitions.has(label)) definitions.set(label, raw);
  if (definitions.size === 0) return blocks;
  return blocks.map((block) => {
    const isDefinition = block.defines?.[0].raw === block.raw.trim();
    if (isDefinition || !block.raw.includes('[') || FENCED.test(block.raw)) return block;
    const text = block.raw.toLowerCase().replace(/\s+/g, ' ');
    const named = new Set([...text.matchAll(LABEL)].flatMap(([, label]) => definitions.get(label) ?? []));
    return named.size > 0 ? { ...block, refs: [...named].join('\n') } : block;
  });
}

export function splitMarkdownBlocks(text: string, complete: boolean): MdBlock[] {
  return withRefs(lexBlocks(normalized(text), 0, complete).map(({ block }) => block));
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
    return withRefs(blocks);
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
      // Before the text: the first definition of a label counts, and the block can have a later one of its own.
      const complete = (text: string) => (block.refs ? `${block.refs}\n\n${text}` : text);
      if (block.open) return render(complete(closeEmphasis(block.raw)), highlighted);
      const raw = complete(block.raw);
      const key = `${block.hash}${highlighted ? 'h' : 'p'}${kind}`;
      const known = kept.get(key);
      const entry = known?.raw === raw ? known : { raw, html: render(raw, highlighted) };
      kept.delete(key);
      kept.set(key, entry);
      if (kept.size > max) kept.delete(kept.keys().next().value!);
      return entry.html;
    },
    size: () => kept.size,
  };
}
