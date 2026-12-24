// The one card of the Library (1.3.0): a note and a prompt drawn the same way, with its kind, name (search hits marked),
// project badge, pin, relative time, a short preview and up to 4 tags. The panel owns the actions and the drag and drop; the
// card only reports them. Its markup (class, role, test id, data attributes) is what the panel and the real-app scripts use.
import { memo, useMemo, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { AppMode } from '../../../shared/appMode';
import type { LibraryFields, LibraryItem } from '../../../shared/library';
import type { DropEdge } from '../../../shared/state';
import type { Language } from '../../../shared/languages';
import { translate, type MessageKey } from '../../../shared/i18n';
import { hitRanges, noteExcerpt, taskProgress } from '../../../shared/noteTools';
import { snippetVarMatches } from '../../../shared/snippetVars';
import { useI18n } from '../i18n';
import { useAppMode } from '../shell/appModeActions';
import { useCodeHighlight } from '../useCodeHighlight';
import { Badge } from '../ui/Badge';
import { Chip } from '../ui/Chip';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { cx } from '../ui/cx';
import './library.css';

export interface LibraryCardProps {
  item: LibraryItem;
  fields: LibraryFields;
  /** The search words (folded, as `parseLibraryQuery` gives them): marked in the name and the note's excerpt. */
  terms: readonly string[];
  /** The tags the list is filtered by: their chips show as on. */
  activeTags: readonly string[];
  dragging: boolean;
  drop: DropEdge | null;
  /** The time the relative times are counted from (the panel ticks it, so a card re-renders only when it changes). */
  now: number;
  /** A click, Enter or Space on the card (a prompt is sent, a note opened; Shift sends a prompt to every cell). */
  onActivate(e: { shift: boolean }): void;
  /** The edit button of a prompt. */
  onEdit(): void;
  onTogglePin(): void;
  onTag(tag: string): void;
  onMenu(e: MouseEvent): void;
  drag: Pick<HTMLAttributes<HTMLDivElement>, 'draggable' | 'onDragStart' | 'onDragEnd' | 'onDragOver' | 'onDrop'>;
}

/** What a click on a prompt does. */
export const promptHint = (mode: AppMode): MessageKey => (mode === 'agent'
  ? 'Klik: wyślij do czatu · Shift+klik: do wszystkich komórek'
  : 'Klik: wyślij do aktywnej komórki · Shift+klik: do wszystkich · przeciągnij na komórkę');

/** Tags shown on a card. */
const TAGS_SHOWN = 4;
/** Lines of a prompt's preview, and the characters kept of each (the card clips them anyway). */
const PREVIEW_LINES = 3;
const PREVIEW_LINE_CHARS = 200;

/** The first lines of a prompt for its card, a leading blank line skipped. */
export function promptPreview(text: string): string {
  return text.replace(/^\s*\n/, '').split(/\r?\n/, PREVIEW_LINES).map((line) => line.slice(0, PREVIEW_LINE_CHARS)).join('\n');
}

/** "2 min ago" in the short form of the cards. */
export function shortAgo(language: Language, at: number, now: number): string {
  const seconds = Math.max(0, (now - at) / 1000);
  if (seconds < 60) return translate(language, 'przed chwilą');
  const f = new Intl.RelativeTimeFormat(language, { numeric: 'auto', style: 'short' });
  if (seconds < 3600) return f.format(-Math.floor(seconds / 60), 'minute');
  if (seconds < 86400) return f.format(-Math.floor(seconds / 3600), 'hour');
  if (seconds < 86400 * 7) return f.format(-Math.floor(seconds / 86400), 'day');
  return new Date(at).toLocaleDateString(language, { day: 'numeric', month: 'short' });
}

/** `text` with the search hits marked. */
function marked(text: string, terms: readonly string[]): ReactNode {
  const ranges = hitRanges(text, terms);
  if (!ranges.length) return text;
  const out: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([from, to], i) => {
    if (from > at) out.push(text.slice(at, from));
    out.push(<mark key={i}>{text.slice(from, to)}</mark>);
    at = to;
  });
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** A prompt's text with its `{{variables}}` marked, as plain text (before the highlighter loaded). */
function withVariables(text: string): ReactNode {
  const matches = snippetVarMatches(text);
  if (!matches.length) return text;
  const out: ReactNode[] = [];
  let at = 0;
  matches.forEach(({ from, to }, i) => {
    if (from > at) out.push(text.slice(at, from));
    out.push(<span key={i} className="lib-var">{text.slice(from, to)}</span>);
    at = to;
  });
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** The card's keys: Enter or Space on the card itself (not on a button inside it) activates it, Shift passed on. */
export function cardKeyDown(onActivate: (e: { shift: boolean }) => void) {
  return (e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'target' | 'currentTarget' | 'preventDefault'>): void => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    onActivate({ shift: e.shiftKey });
  };
}

const stop = (e: { stopPropagation(): void }) => e.stopPropagation();

/** The first lines of a prompt, highlighted in its language once the highlighter loaded, variables marked. */
const PromptPreview = memo(function PromptPreview({ text, language, empty }: { text: string; language: LibraryFields['language']; empty: string }) {
  const highlighter = useCodeHighlight();
  const preview = useMemo(() => promptPreview(text), [text]);
  const html = useMemo(() => {
    if (!highlighter || !preview) return null;
    const marks = snippetVarMatches(preview).map((m) => ({ from: m.from, to: m.to, cls: 'lib-var' }));
    return highlighter.highlightHtml(preview, language, marks);
  }, [highlighter, preview, language]);
  if (!preview.trim()) return <div className="lib-card-text lib-card-empty">{empty}</div>;
  return html === null
    ? <div className="lib-card-text lib-card-code">{withVariables(preview)}</div>
    : <div className="lib-card-text lib-card-code code-hl" dangerouslySetInnerHTML={{ __html: html }} />;
});

/** The excerpt of a note and its task progress. */
function NotePreview({ text, terms, empty, tasksLabel }: { text: string; terms: readonly string[]; empty: string; tasksLabel: (p: { done: number; total: number }) => string }) {
  const progress = useMemo(() => taskProgress(text), [text]);
  const excerpt = useMemo(() => noteExcerpt(text, terms, progress.total ? 1 : 2), [text, terms, progress.total]);
  return (
    <>
      {progress.total > 0 && (
        <div className={cx('lib-card-progress', progress.done === progress.total && 'is-done')} aria-label={tasksLabel(progress)}>
          <span className="lib-card-bar"><i style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} /></span>
          <span className="lib-card-count"><Icon name="checklist" size={12} />{`${progress.done}/${progress.total}`}</span>
        </div>
      )}
      {(excerpt || !progress.total) && (
        <div className={cx('lib-card-text', !excerpt && 'lib-card-empty')}>{excerpt ? marked(excerpt, terms) : empty}</div>
      )}
    </>
  );
}

/** One item of the Library list. */
export const LibraryCard = memo(function LibraryCard(props: LibraryCardProps) {
  const { item, fields, terms, activeTags, dragging, drop, now, onActivate, onEdit, onTogglePin, onTag, onMenu, drag } = props;
  const { tr, language } = useI18n();
  const mode = useAppMode();
  const prompt = item.kind === 'prompt';
  const title = fields.name.trim() || (prompt ? tr('Prompt bez nazwy') : tr('Notatka bez nazwy'));
  const emoji = prompt && typeof item.snippet.icon === 'string' && item.snippet.icon ? item.snippet.icon : null;
  const pinLabel = fields.pinned ? tr('Odepnij') : tr('Przypnij na górze');
  return (
    <div
      {...drag}
      className={cx('lib-card', dragging && 'dragging', drop && `drop-${drop}`)}
      role="button"
      tabIndex={0}
      data-testid={`library-card-${fields.id}`}
      data-kind={fields.kind}
      data-pinned={String(fields.pinned)}
      data-colored={fields.color ? '' : undefined}
      style={fields.color ? ({ '--lib-color': fields.color } as CSSProperties) : undefined}
      aria-label={title}
      title={prompt
        ? tr(promptHint(mode))
        : tr('Klik: otwórz · przeciągnij na komórkę, aby wkleić')}
      onClick={(e) => onActivate({ shift: e.shiftKey })}
      onKeyDown={cardKeyDown(onActivate)}
      onContextMenu={onMenu}
    >
      <div className="lib-card-head">
        <Icon className="lib-card-kind" name={prompt ? 'snippet' : 'note'} size={14} title={prompt ? tr('Prompt') : tr('Notatka')} />
        {emoji && <span className="lib-card-emoji" aria-hidden="true">{emoji}</span>}
        <span className="lib-card-title">{marked(title, terms)}</span>
        {fields.projectId && <Badge className="lib-card-project">{tr('Projekt')}</Badge>}
        {fields.updatedAt > 0 && <span className="lib-card-time">{shortAgo(language, fields.updatedAt, now)}</span>}
        {prompt && (
          <IconButton className="lib-card-edit" testId={`library-edit-${fields.id}`} icon="edit" size="sm" label={tr('Edytuj prompt {name}', { name: title })}
            onClick={(e) => { e.stopPropagation(); onEdit(); }} onKeyDown={stop} />
        )}
        <IconButton className="lib-card-pin" icon="pin" size="sm" label={pinLabel} pressed={fields.pinned}
          onClick={(e) => { e.stopPropagation(); onTogglePin(); }} onKeyDown={stop} />
      </div>
      {prompt
        ? <PromptPreview text={fields.text} language={fields.language} empty={tr('Pusty prompt')} />
        : <NotePreview text={fields.text} terms={terms} empty={tr('Pusta notatka')} tasksLabel={(p) => tr('Zadania: {done} z {total}', p)} />}
      {fields.tags.length > 0 && (
        <div className="lib-card-chips">
          {fields.tags.slice(0, TAGS_SHOWN).map((tag) => (
            <Chip key={tag} className={cx('lib-card-tag', activeTags.includes(tag) && 'is-on')} tone={activeTags.includes(tag) ? 'accent' : 'neutral'}
              onClick={(e) => { e.stopPropagation(); onTag(tag); }}>#{tag}</Chip>
          ))}
        </div>
      )}
    </div>
  );
});
