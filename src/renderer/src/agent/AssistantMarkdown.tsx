/**
 * The Markdown of an assistant message, block by block: while it streams, only its last block is parsed and drawn again.
 * Code gets its colours once the message was in view and the block is done.
 */
import { lazy, memo, Suspense, useEffect, useRef, useState, type JSX } from 'react';
import { renderMarkdown } from '../components/MarkdownPreview';
import { useI18n } from '../i18n';
import { Skeleton } from '../ui/Skeleton';
import { useCodeHighlight } from '../useCodeHighlight';
import { handleMarkdownClick } from './markdownClick';
import { chartSource, createBlockRenderer, createBlockSplitter, type MdBlock } from './markdownBlocks';
import './assistantMarkdown.css';

const ChartBlock = lazy(() => import('../ui/charts/ChartBlock').then((m) => ({ default: m.ChartBlock })));

type HighlightHtml = NonNullable<ReturnType<typeof useCodeHighlight>>['highlightHtml'];

/** Only fenced code names its language. */
const FENCE = /```|~~~/;

/** The html of the blocks of every thread in this window; another language of the app changes the copy buttons in it. */
let shared: { copyLabel: string; blocks: ReturnType<typeof createBlockRenderer> } | null = null;
let highlightHtml: HighlightHtml | undefined;

function blockHtml(block: MdBlock, copyLabel: string, highlight: HighlightHtml | undefined): string {
  if (shared?.copyLabel !== copyLabel) {
    shared = {
      copyLabel,
      blocks: createBlockRenderer((raw, highlighted) => renderMarkdown(raw, { copyLabel, highlight: highlighted ? highlightHtml : undefined })),
    };
  }
  highlightHtml = highlight ?? highlightHtml;
  // An open block would be coloured again with every piece of text.
  return shared.blocks.html(block, !!highlight && !block.open && FENCE.test(block.raw));
}

interface BlockProps {
  block: MdBlock;
  copyLabel: string;
  highlight: HighlightHtml | undefined;
}

const Block = memo(
  function Block({ block, copyLabel, highlight }: BlockProps) {
    if (block.chart && !block.open) {
      return <div className="chat-markdown__chart"><Suspense fallback={<Skeleton height={160} radius="lg" />}><ChartBlock source={chartSource(block.raw)} /></Suspense></div>;
    }
    return <div dangerouslySetInnerHTML={{ __html: blockHtml(block, copyLabel, highlight) }} />;
  },
  (a, b) => a.copyLabel === b.copyLabel && a.highlight === b.highlight
    && (a.block === b.block || (a.block.open === b.block.open && a.block.chart === b.block.chart && a.block.raw === b.block.raw)),
);

export function AssistantMarkdown({ text, streaming, cwd }: { text: string; streaming: boolean; cwd: string }): JSX.Element {
  const { tr } = useI18n();
  const [split] = useState(createBlockSplitter);
  const [seen, setSeen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const highlight = useCodeHighlight(seen && FENCE.test(text))?.highlightHtml;
  const copyLabel = tr('Kopiuj');

  useEffect(() => {
    if (seen) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(root.current!);
    return () => observer.disconnect();
  }, [seen]);

  return (
    <div ref={root} className="markdown-preview chat-markdown" onClick={(e) => handleMarkdownClick(e, cwd)} onAuxClick={(e) => handleMarkdownClick(e, cwd)}>
      {split(text, !streaming).map((block, i) => <Block key={i} block={block} copyLabel={copyLabel} highlight={highlight} />)}
    </div>
  );
}
