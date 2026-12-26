// Read-only unified diff of one file (working tree, index, an untracked file or a commit), shown in an editor tab. Loaded on demand (lazy) from FileEditor.
import { useEffect, useMemo, useRef, useState } from 'react';
import { GIT_DIFF_LINES, parseUnifiedDiff, type GitDiffResult, type GitDiffSource } from '../../../shared/git';
import { baseName, changeStarts } from '../../../shared/gitUi';
import { useI18n } from '../i18n';
import { Callout, IconButton, type MenuItem } from '../ui';
import { WorkHead } from '../ui/WorkHead';
import { DiffLines } from './DiffLines';
import { FileIcon } from './FileIcon';
import type { FileFinder } from './MarkdownPreview';
import './gitPanel.css';

interface Props { projectId: string; worktree?: string; source: GitDiffSource; path: string; oldPath?: string; hash?: string; finder?: FileFinder; more?: readonly MenuItem[] }

export default function GitDiffView({ projectId, worktree, source, path, oldPath, hash, finder, more }: Props) {
  const { tr, errorText } = useI18n();
  const [result, setResult] = useState<GitDiffResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stepper = useRef<((way: 1 | -1) => number) | null>(null);
  /** The change last gone to, counted from 1. */
  const [at, setAt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    window.mc.git.diff(projectId, { source, path, ...(oldPath ? { oldPath } : {}), ...(hash ? { hash } : {}), ...(worktree ? { worktree } : {}) })
      .then((r) => { if (cancelled) return; if (r.ok) setResult(r.data); else setError(r.error); })
      .catch((e) => { if (!cancelled) setError(String(e)); });
    return () => { cancelled = true; };
  }, [projectId, worktree, source, path, oldPath, hash]);

  const parsed = useMemo(() => (result ? parseUnifiedDiff(result.text) : null), [result]);
  const changes = useMemo(() => changeStarts(parsed?.lines ?? []).length, [parsed]);
  const sourceLabel = source === 'staged' ? tr('Do zatwierdzenia') : source === 'commit' ? (hash ?? '').slice(0, 7) : source === 'untracked' ? tr('Nowy plik') : tr('Zmiany');
  // A moved file is one file: its name stands in the head, where it was is said in words (the folder when the name is the same).
  const before = oldPath && oldPath !== path ? (baseName(oldPath) === baseName(path) ? oldPath : baseName(oldPath)) : null;
  const width = parsed ? String(Math.max(...parsed.lines.map((l) => Math.max(l.oldNo ?? 0, l.newNo ?? 0)), 1)).length : 1;
  const step = (way: 1 | -1) => setAt(stepper.current?.(way) ?? 0);

  return (
    <div data-testid="git-diff-view" className="git-diff-view" aria-label={tr('Zmiany w pliku')}>
      <WorkHead testId="file-editor-toolbar" mark={<FileIcon name={path} />} path={[{ label: baseName(path), title: [path, ...(before ? [tr('Wcześniej: {name}', { name: oldPath ?? '' })] : []), sourceLabel].join('\n') }]} state={before ? tr('Wcześniej: {name}', { name: before }) : sourceLabel} more={more} moreTestId="file-more">
        {changes > 0 && <>
          <span role="status" data-testid="git-diff-at" className="git-diff-at">{at ? `${at}/${changes}` : ''}</span>
          <IconButton icon="move-up" testId="git-diff-previous" label={tr('Poprzednia zmiana')} onClick={() => step(-1)} />
          <IconButton icon="move-down" testId="git-diff-next" label={tr('Następna zmiana')} onClick={() => step(1)} />
        </>}
      </WorkHead>
      {!result && !error && <div className="git-diff-message">{tr('Wczytywanie…')}</div>}
      {error && <Callout tone="danger" className="git-diff-callout">{tr('Nie udało się wczytać zmian: {error}', { error: errorText(error) })}</Callout>}
      {result && parsed && (
        <>
          {(result.truncated || parsed.cut) && <Callout tone="warning" className="git-diff-callout">{tr('Diff jest zbyt duży - pokazano tylko jego początek ({count} wierszy).', { count: parsed.lines.length || GIT_DIFF_LINES })}</Callout>}
          {result.binary || parsed.binary ? (
            <div className="git-diff-message">{tr('Plik binarny - brak podglądu zmian.')}</div>
          ) : !parsed.lines.length ? (
            <div className="git-diff-message">{tr('Brak różnic do pokazania.')}</div>
          ) : (
            <DiffLines lines={parsed.lines} width={width} label={tr('Zmiany w pliku')} finder={finder} stepper={stepper} />
          )}
        </>
      )}
    </div>
  );
}
