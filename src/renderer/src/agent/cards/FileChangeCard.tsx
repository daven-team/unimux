import type { FileChangeEntry, FileChangeKind } from '../../../../shared/chatEvents';
import type { MessageKey } from '../../../../shared/i18n';
import { DiffLines, useUnifiedDiff } from '../../components/DiffLines';
import { visibleText } from '../../dashboard/scriptText';
import { useI18n } from '../../i18n';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { IconButton } from '../../ui/IconButton';
import type { Tone } from '../../ui/types';
import { chatHost } from '../chatHost';
import { itemKey, useExpanded, type CardProps } from './entries';
import { absolutePath, shownPath } from './paths';

/** A new file and one that is gone are said aloud; a change is what everybody expects. */
const KINDS: Record<FileChangeKind, { text: MessageKey; tone?: Tone }> = {
  add: { text: 'Dodany', tone: 'ok' },
  edit: { text: 'Zmodyfikowany' },
  delete: { text: 'Usunięty', tone: 'danger' },
  rename: { text: 'Przeniesiony lub przemianowany' },
};

/** Lines drawn when a diff opens, when the user is asked about it, and with every click for more: 5000 at once hold up the window. */
const FIRST_LINES = 500;
const ASKED_LINES = 1500;
const MORE_LINES = 1500;

/** The lines of one file. Mounted only while open: a closed diff is never parsed. */
function Diff({ text, index, proposed }: { text: string; index: number; proposed?: boolean }) {
  const { tr } = useI18n();
  const { shown, width, total, more, cut, showMore } = useUnifiedDiff(text, proposed ? ASKED_LINES : FIRST_LINES, proposed, MORE_LINES);
  if (shown.length === 0) return <div className="chat-file__note">{tr('Brak różnic do pokazania.')}</div>;
  return (
    <div className="chat-diff">
      <DiffLines lines={shown} width={width} label={tr('Zmiany w pliku')} />
      {more && proposed && <div className="chat-file__note">{tr('Pokazano pierwsze {shown} z {total} linii różnic.', { shown: shown.length, total })}</div>}
      {more && <Button className="chat-card__more" variant="ghost" size="sm" icon="chevron-down" testId={`chat-diff-more-${index}`} onClick={showMore}>{tr('Pokaż więcej')}</Button>}
      {!more && cut && <div className="chat-file__note">{tr('Diff przycięty')}</div>}
    </div>
  );
}

function FilePath({ path: raw }: { path: string }) {
  const path = visibleText(raw);
  const name = path.search(/[^\\/]+$/);
  return <><span className="chat-file__dir">{path.slice(0, name)}</span><span className="chat-file__name">{path.slice(name)}</span></>;
}

interface FilesProps {
  changes: readonly FileChangeEntry[];
  /** Names the change in the whole app. */
  id: string;
  expanded?: boolean;
  cwd: string;
  /** The change waits for permission: a new file is not there yet. */
  proposed?: boolean;
}

function ChangedFile({ change, index, id, expanded, cwd, proposed }: Omit<FilesProps, 'changes'> & { change: FileChangeEntry; index: number }) {
  const { tr } = useI18n();
  const [open, toggle] = useExpanded(`${id}/${index}`, expanded);
  const { path, oldPath, unifiedDiff, stats, truncated } = change;
  const kind = KINDS[change.kind];
  const from = oldPath && oldPath !== path ? `${visibleText(shownPath(oldPath, cwd))} → ` : '';
  const title = `${from}${visibleText(path)}`;
  const label = <>{from && <span className="chat-file__dir">{from}</span>}<FilePath path={shownPath(path, cwd)} /></>;
  return (
    <li className="chat-file">
      <div className="chat-file__head">
        {unifiedDiff
          ? <Button className="chat-file__path" variant="ghost" size="sm" icon={open ? 'chevron-down' : 'chevron-right'} title={title} aria-expanded={open} testId={`chat-diff-toggle-${index}`} onClick={toggle}>{label}</Button>
          : <span className="chat-file__path" title={title}>{label}</span>}
        {kind?.tone ? <Badge tone={kind.tone}>{tr(kind.text)}</Badge> : <span className="chat-card__note">{kind ? tr(kind.text) : change.kind}</span>}
        <span className="chat-file__stats">
          <span className="chat-file__added">{`+${stats.added}`}</span> <span className="chat-file__removed">{`-${stats.removed}`}</span>
        </span>
        {truncated && <span className="chat-card__note">{tr('Diff przycięty')}</span>}
        {change.kind !== 'delete' && !(proposed && change.kind === 'add') && (
          <IconButton size="sm" icon="external" label={tr('Otwórz plik')} testId={`chat-open-file-${index}`} onClick={() => void chatHost().openFile(absolutePath(path, cwd))} />
        )}
      </div>
      {open && unifiedDiff && <Diff text={unifiedDiff} index={index} proposed={proposed} />}
    </li>
  );
}

export function ChangedFiles({ changes, ...rest }: FilesProps) {
  return <ul className="chat-files">{changes.map((change, i) => <ChangedFile key={i} change={change} index={i} {...rest} />)}</ul>;
}

export function FileChangeCard({ entry: { item }, expanded, cwd }: CardProps<'fileChange'>) {
  // A change that was declined or failed changed no file.
  if (item.changes.length === 0) return null;
  return (
    <Card padding="none" className="chat-card">
      <ChangedFiles changes={item.changes} id={itemKey(item)} expanded={expanded} cwd={cwd} />
    </Card>
  );
}
