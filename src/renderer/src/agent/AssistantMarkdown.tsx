/**
 * The Markdown of an assistant message, block by block: while it streams, only its last block is parsed and drawn again.
 * Code gets its colours once the message was in view and the block is done.
 */
import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState, type JSX, type MouseEvent } from 'react';
import type { ChatMedia } from '../../../shared/chatMedia';
import { renderMarkdown } from '../components/MarkdownPreview';
import { useI18n } from '../i18n';
import { Skeleton } from '../ui/Skeleton';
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
  return shared.blocks.html(block, !!highlight && !block.open && FENCE.test(block.raw), mediaKey(block.raw, media));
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

function HtmlBlock({ html, answer }: { html: string; answer: AnswerMedia }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => (html.includes('chat-md-picture') ? fillPictures(root.current!, answer) : undefined), [html]);
  return <div ref={root} dangerouslySetInnerHTML={{ __html: html }} />;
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
    return <HtmlBlock html={blockHtml(block, language, highlight, answer)} answer={answer} />;
  },
  (a, b) => a.language === b.language && a.highlight === b.highlight
    && (a.block === b.block || (a.block.open === b.block.open && a.block.chart === b.block.chart && a.block.raw === b.block.raw && a.block.refs === b.block.refs))
    && (a.answer === b.answer || mediaKey(a.block.raw, a.answer) === mediaKey(b.block.raw, b.answer)),
);

const NO_MEDIA: readonly ChatMedia[] = [];

/** `media`: the pictures and files the service kept for this message. */
export function AssistantMarkdown({ text, streaming, media = NO_MEDIA }: { text: string; streaming: boolean; media?: readonly ChatMedia[] }): JSX.Element {
  const { tr, language } = useI18n();
  const threadId = useRowThread();
  const [split] = useState(createBlockSplitter);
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
      {split(text, !streaming).map((block, i) => <Block key={i} block={block} language={language} highlight={highlight} answer={answer} />)}
    </div>
  );
}
