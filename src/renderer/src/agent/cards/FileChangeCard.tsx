import { useMemo, useState } from 'react';
import type { FileChangeEntry, FileChangeKind } from '../../../../shared/chatEvents';
import { parseUnifiedDiff } from '../../../../shared/git';
import type { MessageKey } from '../../../../shared/i18n';
import { DiffLines } from '../../components/DiffLines';
import { openLocalFile } from '../../files';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import type { Tone } from '../../ui/types';
import { itemKey, useExpanded, type CardProps } from './entries';
import { absolutePath, shownPath } from './paths';

const KINDS: Record<FileChangeKind, { text: MessageKey; tone: Tone }> = {
  add: { text: 'Dodany', tone: 'ok' },
  edit: { text: 'Zmodyfikowany', tone: 'neutral' },
  delete: { text: 'Usunięty', tone: 'danger' },
  rename: { text: 'Przeniesiony lub przemianowany', tone: 'neutral' },
};

/** Lines drawn when a diff opens; thousands at once would block the window. */
const FIRST_LINES = 500;

/** The lines of one file. Mounted only while open: a closed diff is never parsed. */
function Diff({ text, index }: { text: string; index: number }) {
  const { tr } = useI18n();
  const [all, setAll] = useState(false);
  const { lines, cut } = useMemo(() => parseUnifiedDiff(text), [text]);
  const width = useMemo(() => String(lines.reduce((max, l) => Math.max(max, l.oldNo ?? 0, l.newNo ?? 0), 1)).length, [lines]);
  const shown = useMemo(() => (all ? lines : lines.slice(0, FIRST_LINES)), [lines, all]);
  if (lines.length === 0) return <div className="chat-file__note">{tr('Brak różnic do pokazania.')}</div>;
  const more = shown.length < lines.length;
  return (
    <div className="chat-diff">
      <DiffLines lines={shown} width={width} label={tr('Zmiany w pliku')} />
      {more && <Button className="chat-card__more" variant="ghost" size="sm" icon="chevron-down" testId={`chat-diff-more-${index}`} onClick={() => setAll(true)}>{tr('Pokaż więcej')}</Button>}
      {!more && cut && <div className="chat-file__note">{tr('Diff przycięty')}</div>}
    </div>
  );
}

function FilePath({ path }: { path: string }) {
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
  const from = oldPath && oldPath !== path ? `${shownPath(oldPath, cwd)} → ` : '';
  const title = `${from}${path}`;
  const label = <>{from && <span className="chat-file__dir">{from}</span>}<FilePath path={shownPath(path, cwd)} /></>;
  return (
    <li className="chat-file">
      <div className="chat-file__head">
        {unifiedDiff
          ? <Button className="chat-file__path" variant="ghost" size="sm" icon={open ? 'chevron-down' : 'chevron-right'} title={title} aria-expanded={open} testId={`chat-diff-toggle-${index}`} onClick={toggle}>{label}</Button>
          : <span className="chat-file__path" title={title}>{label}</span>}
        <Chip tone={kind?.tone}>{kind ? tr(kind.text) : change.kind}</Chip>
        <span className="chat-file__stats">
          <span className="chat-file__added">{`+${stats.added}`}</span> <span className="chat-file__removed">{`-${stats.removed}`}</span>
        </span>
        {truncated && <span className="chat-card__note">{tr('Diff przycięty')}</span>}
        {change.kind !== 'delete' && !(proposed && change.kind === 'add') && (
          <Button variant="ghost" size="sm" icon="external" testId={`chat-open-file-${index}`} onClick={() => void openLocalFile(absolutePath(path, cwd))}>{tr('Otwórz plik')}</Button>
        )}
      </div>
      {open && unifiedDiff && <Diff text={unifiedDiff} index={index} />}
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
