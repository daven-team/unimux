import { useEffect, useMemo, useRef, type MouseEvent, type RefObject } from 'react';
import { openFile } from '../files';
import { useCodeHighlight } from '../useCodeHighlight';
import { copyMarkdownCode, externalMarkdownUrl, projectLinkPath, renderMarkdown, scrollToMarkdownAnchor, type MarkdownNoteOptions } from './markdown';
import { usePreviewFind } from './previewFind';

export * from './markdown';

/** Opens the find widget of the file tab on screen (Ctrl+F outside the text, see FileEditor.tsx); set by the editor or the preview. */
export type FileFinder = RefObject<((replace: boolean) => void) | null>;

export function MarkdownPreview({ text, projectId, path, finder, codeTools, note, onToggleTask, onTag, onDoubleClick }: {
  text: string; projectId: string; path: string; finder?: FileFinder;
  /** A note's preview (1.0.7): clickable tasks and its saved images. */
  note?: MarkdownNoteOptions;
  onToggleTask?: (index: number, checked: boolean) => void;
  onTag?: (tag: string) => void;
  onDoubleClick?: (e: MouseEvent<HTMLElement>) => void;
  /** Code blocks get a copy button and, once the languages loaded, colours (the note preview). */
  codeTools?: { copyLabel: string };
}) {
  const highlighter = useCodeHighlight(!!codeTools);
  const copyLabel = codeTools?.copyLabel;
  const tasks = note?.tasks;
  const noteImages = note?.noteImages;
  const tags = note?.tags;
  const html = useMemo(() => renderMarkdown(text, copyLabel === undefined ? undefined : { copyLabel, highlight: highlighter?.highlightHtml }, tasks === undefined && !noteImages && !tags ? undefined : { tasks, noteImages, tags }),
    [text, copyLabel, highlighter, tasks, noteImages, tags]);
  const scroller = useRef<HTMLDivElement>(null);
  const article = useRef<HTMLElement>(null);
  const find = usePreviewFind(article, scroller, html);
  useEffect(() => {
    if (!finder) return;
    finder.current = () => find.open();
    return () => { finder.current = null; };
  }, [finder, find.open]);
  useEffect(() => {
    if (!noteImages || !article.current) return;
    let live = true;
    article.current.querySelectorAll<HTMLImageElement>('img[data-note-image]').forEach((image) => {
      void loadNoteImage(image.dataset.noteImage!).then((url) => { if (live && url) image.src = url; else if (live) image.classList.add('missing'); });
    });
    return () => { live = false; };
  }, [html, noteImages]);
  const followLink = (event: MouseEvent<HTMLElement>) => {
    if (event.button !== 0 && event.button !== 1) return;
    const box = (event.target as Element).closest('input[data-task]') as HTMLInputElement | null;
    if (box) {
      if (event.button === 0) onToggleTask?.(Number(box.dataset.task), box.checked);
      return;
    }
    const chip = (event.target as Element).closest('.md-tag') as HTMLElement | null;
    if (chip) { if (event.button === 0) onTag?.(chip.dataset.tag ?? ''); return; }
    const copy = (event.target as Element).closest('.md-code-copy');
    if (copy) {
      if (event.button === 0) copyMarkdownCode(copy);
      return;
    }
    const anchor = (event.target as Element).closest('a');
    if (!anchor || !event.currentTarget.contains(anchor)) return;
    event.preventDefault();
    const href = anchor.getAttribute('href') ?? '';
    if (href.startsWith('#')) { scrollToMarkdownAnchor(event.currentTarget, href); return; }
    const external = externalMarkdownUrl(href);
    if (external) { window.mc.openExternal(external); return; }
    const relative = projectLinkPath(href, path);
    // A tab outside the projects (projectId '') has no project to resolve a relative link in.
    if (relative && projectId) void openFile(projectId, relative);
  };
  return <div className="markdown-preview-host find-host" onKeyDown={find.onKeyDown}>
    <div ref={scroller} data-testid="markdown-preview-scroll" className="markdown-preview-scroll" tabIndex={0}>
      <article ref={article} data-testid="markdown-preview" className="markdown-preview" aria-label={path} onClick={followLink} onAuxClick={followLink} onDoubleClick={onDoubleClick}
        dangerouslySetInnerHTML={{ __html: html }} />
    </div>
    {find.widget}
  </div>;
}

/** Images of the notes read once per run (a data: URL; null when the file is gone). */
const noteImageCache = new Map<string, Promise<string | null>>();
export function loadNoteImage(name: string): Promise<string | null> {
  let found = noteImageCache.get(name);
  if (!found) { found = window.mc.notes.readImage(name).catch(() => null); noteImageCache.set(name, found); }
  return found;
}
