// The one row of the Library (1.3.0): a note and a prompt drawn the same way in two lines: its kind and name (search hits marked)
// with the time, and under them a line of its text and its tags. The panel owns the actions and the drag and drop; the
// row only reports them. Its markup (class, test id, data attributes) is what the panel and the real-app scripts use.
import { memo, useMemo, type CSSProperties, type HTMLAttributes, type MouseEvent, type ReactNode } from 'react';
import type { AppMode } from '../../../shared/appMode';
import type { LibraryFields, LibraryItem } from '../../../shared/library';
import type { DropEdge } from '../../../shared/state';
import type { Language } from '../../../shared/languages';
import { translate, type MessageKey } from '../../../shared/i18n';
import { hitRanges, noteExcerpt, taskProgress } from '../../../shared/noteTools';
import { snippetVarMatches } from '../../../shared/snippetVars';
import { useI18n } from '../i18n';
import { useAppMode } from '../shell/appModeActions';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Item } from '../ui/Item';
import { cx } from '../ui/cx';
import './library.css';

export interface LibraryCardProps {
  item: LibraryItem;
  fields: LibraryFields;
  /** The search words (folded, as `parseLibraryQuery` gives them): marked in the name and the note's excerpt. */
  terms: readonly string[];
  /** The tags the list is filtered by: those words are stronger. */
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
  drag: Pick<HTMLAttributes<HTMLDivElement>, 'onDragStart' | 'onDragEnd' | 'onDragOver' | 'onDrop'> & { draggable: boolean };
}

/** What a click on a prompt does. */
const promptHint = (mode: AppMode): MessageKey => (mode === 'agent'
  ? 'Klik: wyślij do czatu · Shift+klik: do wszystkich komórek'
  : 'Klik: wyślij do aktywnej komórki · Shift+klik: do wszystkich · przeciągnij na komórkę');

/** Tags shown in a row. */
const TAGS_SHOWN = 4;
/** Lines of a prompt that its row (as one line) and its tooltip have, and the characters kept of each. */
const PREVIEW_LINES = 3;
const PREVIEW_LINE_CHARS = 200;

/** The first lines of a prompt, a leading blank line skipped. */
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

/** A prompt's text with its `{{variables}}` in mono. */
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

const stop = (e: { stopPropagation(): void }) => e.stopPropagation();

/** One item of the Library list. */
export const LibraryCard = memo(function LibraryCard(props: LibraryCardProps) {
  const { item, fields, terms, activeTags, dragging, drop, now, onActivate, onEdit, onTogglePin, onTag, onMenu, drag } = props;
  const { tr, language } = useI18n();
  const mode = useAppMode();
  const { id, text } = fields;
  const prompt = item.kind === 'prompt';
  const title = fields.name.trim() || (prompt ? tr('Prompt bez nazwy') : tr('Notatka bez nazwy'));
  const emoji = prompt && typeof item.snippet.icon === 'string' && item.snippet.icon ? item.snippet.icon : null;
  const pinLabel = fields.pinned ? tr('Odepnij') : tr('Przypnij na górze');
  const progress = useMemo(() => (prompt ? null : taskProgress(text)), [prompt, text]);
  const preview = useMemo(() => (prompt ? promptPreview(text) : noteExcerpt(text, terms, 1)), [prompt, text, terms]);
  const hint = prompt ? tr(promptHint(mode)) : tr('Klik: otwórz · przeciągnij na komórkę, aby wkleić');
  const about = preview.trim() ? `${title}\n${preview}\n\n${hint}` : hint;
  return (
    <Item
      {...drag}
      className={cx('lib-card', dragging && 'dragging', drop && `drop-${drop}`)}
      testId={`library-card-${id}`}
      data-kind={fields.kind}
      data-pinned={String(fields.pinned)}
      aria-label={title}
      swapsMeta
      onClick={(e) => onActivate({ shift: e.shiftKey })}
      onContextMenu={onMenu}
      media={(
        <span className="lib-card-kind" data-colored={fields.color ? '' : undefined} style={fields.color ? ({ '--lib-color': fields.color } as CSSProperties) : undefined}>
          {emoji ? <span className="lib-card-emoji" aria-hidden="true">{emoji}</span> : <Icon name={prompt ? 'snippet' : 'note'} size={16} title={prompt ? tr('Prompt') : tr('Notatka')} />}
        </span>
      )}
      title={<span className="lib-card-title" title={about}>{marked(title, terms)}</span>}
      description={(
        <span className="lib-card-line" title={about}>
          {progress && progress.total > 0 && (
            <span className={cx('lib-card-count', progress.done === progress.total && 'is-done')} aria-label={tr('Zadania: {done} z {total}', progress)}>
              <Icon name="checklist" size={12} />{`${progress.done}/${progress.total}`}
            </span>
          )}
          {(preview.trim() || !progress?.total) && (
            <span className="lib-card-text">{!preview.trim() ? (prompt ? tr('Pusty prompt') : tr('Pusta notatka')) : prompt ? withVariables(preview) : marked(preview, terms)}</span>
          )}
          {fields.tags.length > 0 && (
            <span className="lib-card-tags">
              {fields.tags.slice(0, TAGS_SHOWN).map((tag) => (
                <span key={tag} className={cx('lib-card-tag', activeTags.includes(tag) && 'is-on')} onClick={(e) => { e.stopPropagation(); onTag(tag); }}>#{tag}</span>
              ))}
            </span>
          )}
        </span>
      )}
      meta={<>
        {fields.projectId && <Icon name="folder" size={12} className="lib-card-project" title={tr('Tylko w tym projekcie')} />}
        {fields.pinned && <Icon name="pin" size={12} title={tr('Przypięte')} />}
        {fields.updatedAt > 0 && <span>{shortAgo(language, fields.updatedAt, now)}</span>}
      </>}
      actions={<>
        {prompt && <IconButton className="lib-card-edit" testId={`library-edit-${id}`} icon="edit" size="sm" label={tr('Edytuj prompt {name}', { name: title })} onClick={onEdit} onKeyDown={stop} />}
        <IconButton icon="pin" size="sm" label={pinLabel} pressed={fields.pinned} onClick={onTogglePin} onKeyDown={stop} />
      </>}
    />
  );
});
