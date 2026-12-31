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
  /** One of several blocks a very long list, table or paragraph was cut into, each a text of its own. */
  part?: 'first' | 'next';
}

/** So many items, rows or letters are one block: a longer one would be parsed and drawn whole with every piece of a text that streams. */
const PART_ITEMS = 300;
const PART_CHARS = 10_000;

/** A paragraph in parts of up to `PART_CHARS` letters, cut after a line, else a sentence, else a word. */
function paragraphParts(raw: string): string[] {
  const parts: string[] = [];
  let from = 0;
  while (raw.length - from > 2 * PART_CHARS) {
    const part = raw.slice(from, from + PART_CHARS);
    const end = [part.lastIndexOf('\n') + 1, part.lastIndexOf('. ') + 2, part.lastIndexOf(' ') + 1].find((at) => at > PART_CHARS / 2);
    // One endless word has no place to cut.
    if (!end) break;
    parts.push(part.slice(0, end));
    from += end;
  }
  return [...parts, raw.slice(from)];
}

/** The sources of the blocks a token is drawn as; most are one. */
function partsOf(token: Token): string[] {
  if (token.type === 'paragraph') return token.raw.length > 2 * PART_CHARS ? paragraphParts(token.raw) : [token.raw];
  if (token.type === 'table') {
    const rows = (token as Tokens.Table).rows.length;
    if (rows <= PART_ITEMS) return [token.raw];
    const [head, align, ...lines] = token.raw.trimEnd().split('\n');
    return slices(lines, PART_ITEMS).map((own) => [head, align, ...own].join('\n'));
  }
  if (token.type === 'list') {
    const { items, ordered, start } = token as Tokens.List;
    if (items.length <= PART_ITEMS) return [token.raw];
    return slices(items, PART_ITEMS).map((own, i) => {
      const raw = own.map((item) => item.raw).join('');
      // Markdown counts from the first number of a list, whatever the others say.
      return ordered && i > 0 ? raw.replace(/\d{1,9}/, String(Number(start) + i * PART_ITEMS)) : raw;
    });
  }
  return [token.raw];
}

function slices<T>(all: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));
}

/** The tokens of a text; one the parser cannot hold (thousands of quotes in each other) is one paragraph. */
function tokensOf(text: string): Token[] {
  try { return new Lexer().blockTokens(text); } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return [{ type: 'text', raw: text, text }];
  }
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

/** The blocks of a normalized text from `from` on, those of one token together with where it starts. */
function lexBlocks(text: string, from: number, complete: boolean): { blocks: MdBlock[]; start: number }[] {
  const found: { blocks: MdBlock[]; start: number }[] = [];
  let start = from;
  // Only the block level: `marked.lexer` also parses the text inside the blocks, which takes most of its time.
  for (const token of tokensOf(text.slice(from))) {
    const { type } = token;
    if (type !== 'space') {
      const blocks = partsOf(token).map((raw, i, all): MdBlock => (
        { hash: fnv1a(raw), raw, open: false, chart: type === 'code' && token.lang === 'chart', ...(all.length > 1 && { part: i === 0 ? 'first' : 'next' }) }
      ));
      const defines = definitionsIn(token);
      if (defines.length > 0) blocks[0].defines = defines;
      found.push({ blocks, start });
    }
    start += token.raw.length;
  }
  const last = found.at(-1);
  if (last) last.blocks.at(-1)!.open = !complete;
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
  return withRefs(lexBlocks(normalized(text), 0, complete).flatMap(({ blocks }) => blocks));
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
    const blocks = [...settled, ...tail.flatMap((own) => own.blocks)];
    if (tail.length > 2) {
      settled = blocks.slice(0, -tail.slice(-2).flatMap((own) => own.blocks).length);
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
