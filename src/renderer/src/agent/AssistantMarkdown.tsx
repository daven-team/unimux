/**
 * The Markdown of an assistant message, block by block: while it streams, only its last block is parsed and drawn again.
 * Code gets its colours once the message was in view and the block is done.
 */
import { lazy, memo, Suspense, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type JSX, type MouseEvent } from 'react';
import type { ChatMedia } from '../../../shared/chatMedia';
import { renderMarkdown } from '../components/markdown';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { Skeleton } from '../ui/Skeleton';
import { cx } from '../ui/cx';
import { useCodeHighlight } from '../useCodeHighlight';
import { handleMarkdownClick } from './markdownClick';
import { chartSource, createBlockRenderer, createBlockSplitter, type MdBlock } from './markdownBlocks';
import { chatMarkdown, mediaKey, type AnswerMedia } from './markdownMedia';
import { pictureProblem, readUrl } from './mediaThumb';
import { useRemovedMedia } from './removedMedia';
import { useRowThread } from './cards/threadContext';
import './assistantMarkdown.css';
import './quotes.css';

const ChartBlock = lazy(() => import('../ui/charts/ChartBlock').then((m) => ({ default: m.ChartBlock })));

type HighlightHtml = NonNullable<ReturnType<typeof useCodeHighlight>>['highlightHtml'];

/** Only fenced code names its language. */
const FENCE = /```|~~~/;
const FENCED = /^ {0,3}(?:```|~~~)/;

/** Longer code stays plain: every word in a colour is an element, and 34,000 of them hold up the window. */
const COLOURED_CHARS = 30_000;

/** The html of the blocks of every thread in this window; another language of the app changes the texts in it. */
let shared: { language: string; blocks: ReturnType<typeof createBlockRenderer> } | null = null;
let highlightHtml: HighlightHtml | undefined;
/** Of the message whose block is drawn. */
let answer: AnswerMedia | undefined;

function blockHtml(block: MdBlock, language: string, highlight: HighlightHtml | undefined, media: AnswerMedia): string {
  if (shared?.language !== language) {
    shared = {
      language,
      blocks: createBlockRenderer((raw, highlighted) => (
        renderMarkdown(raw, { copyLabel: answer!.tr('Kopiuj'), highlight: highlighted ? highlightHtml : undefined }, undefined, undefined, chatMarkdown(answer!))
      )),
    };
  }
  highlightHtml = highlight ?? highlightHtml;
  answer = media;
  // An open block would be coloured again with every piece of text.
  return shared.blocks.html(block, !!highlight && !block.open && block.raw.length <= COLOURED_CHARS && FENCE.test(block.raw), mediaKey(block.raw, media));
}

/** Brings the small copies of large pictures, and puts the name in place of a picture that cannot be drawn. */
function fillPictures(root: HTMLElement, { threadId, media, tr }: AnswerMedia): () => void {
  const leave: (() => void)[] = [];
  const drop = async (image: Element) => {
    const frame = image.closest<HTMLElement>('.chat-md-picture');
    if (!frame) return;
    const problem = await pictureProblem({ thread: threadId }, { id: frame.dataset.mediaId! });
    const name = frame.getAttribute('aria-label') ?? (image as HTMLImageElement).alt;
    const note = document.createElement('span');
    note.className = 'chat-md-note';
    note.textContent = `${name}: ${tr(problem)}`;
    frame.replaceWith(note);
  };
  for (const image of root.querySelectorAll<HTMLImageElement>('img[data-small]')) {
    const one = media.find((m) => m.id === image.dataset.small);
    if (!one) continue;
    const { url, done } = readUrl({ thread: threadId }, one);
    let isHere = true;
    url.then((src) => { if (isHere) image.src = src; }, () => { if (isHere) void drop(image); });
    leave.push(() => { isHere = false; done(); });
  }
  // The error of an image does not bubble.
  const onError = (e: Event) => { if (e.target instanceof HTMLImageElement) void drop(e.target); };
  root.addEventListener('error', onError, true);
  leave.push(() => root.removeEventListener('error', onError, true));
  return () => leave.forEach((stop) => stop());
}

function HtmlBlock({ html, part, answer }: { html: string; part: MdBlock['part']; answer: AnswerMedia }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => (html.includes('chat-md-picture') ? fillPictures(root.current!, answer) : undefined), [html]);
  return <div ref={root} className={cx(part && 'chat-markdown__part', part === 'next' && 'is-next') || undefined} dangerouslySetInnerHTML={{ __html: html }} />;
}

interface BlockProps {
  block: MdBlock;
  language: string;
  highlight: HighlightHtml | undefined;
  answer: AnswerMedia;
}

const Block = memo(
  function Block({ block, language, highlight, answer }: BlockProps) {
    if (block.chart && !block.open) {
      return <div className="chat-markdown__chart"><Suspense fallback={<Skeleton height={160} radius="lg" />}><ChartBlock source={chartSource(block.raw)} /></Suspense></div>;
    }
    return <HtmlBlock html={blockHtml(block, language, highlight, answer)} part={block.part} answer={answer} />;
  },
  (a, b) => a.language === b.language && a.highlight === b.highlight
    && (a.block === b.block || (a.block.open === b.block.open && a.block.chart === b.block.chart && a.block.part === b.block.part && a.block.raw === b.block.raw && a.block.refs === b.block.refs))
    && (a.answer === b.answer || mediaKey(a.block.raw, a.answer) === mediaKey(b.block.raw, b.answer)),
);

/** An open block from this many characters on may take longer to draw than a frame. */
const LARGE_BLOCK = 2000;
/** Draws up to this long may come with every frame. */
const QUICK_DRAW_MS = 8;
/** After a longer one the window has this many times as long for everything else. */
const REST = 3;
const MAX_REST_MS = 400;

const restAfter = (cost: number): number => (cost <= QUICK_DRAW_MS ? 0 : Math.min(MAX_REST_MS, cost * REST));

/**
 * The blocks of a text that may grow. An open block is drawn whole with every piece of text, and a list of 300 items takes
 * longer than a frame: the pieces of a large one wait for each other. The end of the message is drawn at once.
 */
function useBlocks(text: string, streaming: boolean): MdBlock[] {
  const [split] = useState(createBlockSplitter);
  const last = useRef({ text: '', cost: 0, at: 0 });
  const [looks, look] = useReducer((n: number) => n + 1, 0);
  const began = performance.now();
  const isDue = !streaming || began >= last.current.at + restAfter(last.current.cost) || !text.startsWith(last.current.text);
  const drawn = isDue ? text : last.current.text;
  const blocks = useMemo(() => split(drawn, !streaming), [drawn, streaming]);
  // The blocks are in the page then; what the list around them does is not counted.
  useLayoutEffect(() => {
    if (drawn === last.current.text) return;
    const now = performance.now();
    const isLarge = (blocks.at(-1)?.raw.length ?? 0) >= LARGE_BLOCK;
    last.current = { text: drawn, cost: isLarge ? now - began : 0, at: now };
  });
  const isLate = drawn !== text;
  useEffect(() => {
    if (!isLate) return;
    const timer = setTimeout(look, last.current.at + restAfter(last.current.cost) - performance.now());
    return () => clearTimeout(timer);
    // `looks`: again after a timer that came a moment too soon.
  }, [isLate, looks]);
  return blocks;
}

/** About how much of a message is drawn when a chat opens, in lines of text; the rest comes when the user asks for it. */
const SHOWN_LINES = 600;
/** Not worth a button. */
const FEW_LINES = 60;
const LINE_CHARS = 150;
/** Code is one text, whatever its length. */
const CODE_LINE_CHARS = 2000;

function linesOf({ raw }: MdBlock): number {
  if (FENCED.test(raw)) return Math.ceil(raw.length / CODE_LINE_CHARS);
  let lines = 1;
  for (let at = raw.indexOf('\n'); at >= 0 && at < raw.length - 1; at = raw.indexOf('\n', at + 1)) lines++;
  return Math.max(lines, Math.ceil(raw.length / LINE_CHARS));
}

/** How many of the blocks from `from` on, or before it, are `SHOWN_LINES`; at least one, while there is one. */
function countShown(blocks: readonly MdBlock[], from: number, step: 1 | -1): number {
  let count = 0;
  for (let i = from, lines = 0; i >= 0 && i < blocks.length && (count === 0 || lines < SHOWN_LINES); i += step, count++) lines += linesOf(blocks[i]);
  return count;
}

/**
 * The part of a very long message that is drawn, and what draws more of it. One that comes while it is on screen stays whole:
 * its blocks are drawn one by one. Of a message that was already long when the chat opened the start is there, or its end
 * while more of it comes.
 */
function useShown(blocks: readonly MdBlock[], streaming: boolean): { from: number; to: number; showBefore: () => void; showMore: () => void } {
  const [shown, setShown] = useState(() => (streaming
    ? { from: blocks.length - countShown(blocks, blocks.length - 1, -1), to: Infinity }
    : { from: 0, to: countShown(blocks, 0, 1) }));
  const rest = blocks.slice(shown.to).reduce((sum, block) => sum + linesOf(block), 0);
  const to = rest < FEW_LINES ? blocks.length : shown.to;
  return {
    from: shown.from, to,
    showBefore: () => setShown({ ...shown, from: shown.from - countShown(blocks, shown.from - 1, -1) }),
    showMore: () => setShown({ ...shown, to: to + countShown(blocks, to, 1) }),
  };
}

const NO_MEDIA: readonly ChatMedia[] = [];

function MoreButton({ onClick }: { onClick: () => void }) {
  const { tr } = useI18n();
  return <Button className="chat-more" variant="ghost" size="sm" inline icon="chevron-down" testId="chat-more" onClick={onClick}>{tr('Pokaż więcej')}</Button>;
}

/** `media`: the pictures and files the service kept for this message. */
export function AssistantMarkdown({ text, streaming, media = NO_MEDIA }: { text: string; streaming: boolean; media?: readonly ChatMedia[] }): JSX.Element {
  const { tr, language } = useI18n();
  const threadId = useRowThread();
  const blocks = useBlocks(text, streaming);
  const { from, to, showBefore, showMore } = useShown(blocks, streaming);
  const [seen, setSeen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const highlight = useCodeHighlight(seen && FENCE.test(text))?.highlightHtml;
  const removed = useRemovedMedia(media.length > 0 ? threadId : null);
  const answer = useMemo(() => ({ threadId, media, removed, isPending: streaming, tr }), [threadId, media, removed, streaming, language]);
  const onClick = (e: MouseEvent) => handleMarkdownClick(e, answer);

  useEffect(() => {
    if (seen) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(root.current!);
    return () => observer.disconnect();
  }, [seen]);

  return (
    <div ref={root} className="markdown-preview chat-markdown" onClick={onClick} onAuxClick={onClick}>
      {from > 0 && <MoreButton onClick={showBefore} />}
      {blocks.slice(from, to).map((block, i) => <Block key={from + i} block={block} language={language} highlight={highlight} answer={answer} />)}
      {to < blocks.length && <MoreButton onClick={showMore} />}
    </div>
  );
}
