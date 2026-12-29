import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { GitFileChange, GitOpResult, GitResult, GitStatus } from '../../../shared/git';
import { useI18n } from '../i18n';
import { toast } from '../store';
import { openFile } from '../files';
import { setCommitDraft, useCommitDraft } from '../git/commitDraft';
import {
  baseName, buildChangeTree, commitPlan, CONFLICT_LETTER, dirName, groupChanges, hasCommittable, letterOf, newRequestId, sortChanges,
  type ChangeGroup, type ChangeNode, type ChangesSort, type ChangesView, type Letter,
} from '../../../shared/gitUi';
import { Button, Icon, IconButton, openMenuAt, Textarea } from '../ui';
import { FileIcon } from './FileIcon';
import { matchesShortcut, titleWithShortcut, useShortcutText } from '../shortcuts';
import './gitPanel.css';

type Source = 'working' | 'staged' | 'untracked';

/**
 * `isQuiet`: no toast about what was done; `isIndexOnly`: only what the next commit takes changes, so the history and the trust stay;
 * `isNextStep`: it goes on with what the user started here, and ends that there also when the panel shows another folder by now.
 */
export interface OperationOptions { isQuiet?: boolean; isIndexOnly?: boolean; isNextStep?: boolean }
const INDEX_ONLY: OperationOptions = { isQuiet: true, isIndexOnly: true };

interface Props {
  projectId: string;
  status: GitStatus;
  busy: boolean;
  /** False in a repository above the project folder: files are listed but not staged or committed. */
  writable: boolean;
  /** Reminder that repository hooks and filters may run (a trusted repository with such configuration). */
  programsNote: string | null;
  opts: { worktree?: string };
  run(action: string, call: () => Promise<GitResult<GitOpResult>>, options?: OperationOptions): Promise<boolean>;
  /** `keep`: a double click keeps the diff tab; a single click opens it in the preview tab. */
  onOpen(file: GitFileChange, source: Source, keep?: boolean): void;
  onMenu(e: React.MouseEvent, file: GitFileChange, source: Source): void;
  /** The project-relative path to open a changed file in the editor; null when it has none (deleted, a folder, another worktree). */
  editPath(file: GitFileChange): string | null;
  view: ChangesView;
  sort: ChangesSort;
  /**
   * Shown in the place of the Commit button when given, e.g. a "Publish" action while there is nothing to commit and no remote.
   * The panel decides when; without it the Commit button (with its menu) is shown.
   */
  commitSlot?: ReactNode;
  /** Push after a commit ("Commit and push" in the Commit button's menu); absent while the branch has nowhere to push. */
  onPush?(): Promise<void>;
}

/** The message box grows with the text up to this many lines, then scrolls. */
const MESSAGE_ROWS = 6;

/** The changes: the commit box, and the files as conflicts, what the commit takes, and what it does not. */
export function GitChanges({ projectId, status, busy, writable, programsNote, opts, run, onOpen, onMenu, editPath, view, sort, commitSlot, onPush }: Props) {
  const { tr } = useI18n();
  useShortcutText(); // the commit shortcut in the tooltips and the placeholder follows the settings
  const message = useCommitDraft(projectId, opts.worktree);
  const messageBox = useRef<HTMLTextAreaElement>(null);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [folded, setFolded] = useState<Set<ChangeGroup>>(new Set());
  const toggleDir = (key: string) => setClosed((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const toggleGroup = (id: ChangeGroup) => setFolded((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const groups = useMemo(() => groupChanges(status.files), [status.files]);
  const committable = hasCommittable(groups);
  // With nothing added by hand the button takes every change, and says so. Never while conflicts are left: it refuses then.
  const takesAll = groups.staged.length === 0 && groups.changed.length > 0 && groups.conflict.length === 0;
  const commitLabel = takesAll ? tr('Zatwierdź wszystko') : tr('Zatwierdź zmiany');

  const stage = (paths: string[], all = false) => void run('Stage', () => window.mc.git.stage(projectId, { requestId: newRequestId(), paths, ...(all ? { all: true } : {}), ...opts }), INDEX_ONLY);
  const unstage = (paths: string[], all = false) => void run('Unstage', () => window.mc.git.unstage(projectId, { requestId: newRequestId(), paths, ...(all ? { all: true } : {}), ...opts }), INDEX_ONLY);
  const pathsOf = (files: GitFileChange[]) => files.flatMap((f) => (f.origPath ? [f.path, f.origPath] : [f.path]));

  /**
   * The Commit button and its shortcut: commits what is staged; without a message it asks for one,
   * with nothing staged it commits everything, as the button says then, never while conflicts are left. `andPush` pushes afterwards
   * (with the usual confirmation).
   */
  const commitNow = async (andPush = false) => {
    if (busy) return;
    const plan = commitPlan(message, groups);
    if (plan === 'conflicts') { toast(tr('Najpierw rozwiąż konflikty i dodaj rozwiązane pliki do commita.'), 'error'); return; }
    if (plan === 'nothing') { toast(tr('Brak zmian do zatwierdzenia.')); return; }
    if (plan === 'ask') { messageBox.current?.focus(); toast(tr('Wpisz opis commita.')); return; }
    if (plan === 'stage-all') {
      if (!await run('Stage', () => window.mc.git.stage(projectId, { requestId: newRequestId(), paths: [], all: true, ...opts }), INDEX_ONLY)) return;
    }
    const ok = await run('Commit', () => window.mc.git.commit(projectId, { requestId: newRequestId(), message, ...opts }), { isNextStep: plan === 'stage-all' });
    if (!ok) return;
    setCommitDraft(projectId, opts.worktree, '');
    if (andPush) await onPush?.();
  };

  const openCommitMenu = (button: HTMLElement) => openMenuAt(button, [
    { id: 'commit', label: commitLabel, icon: 'commit', onSelect: () => void commitNow() },
    { id: 'commit-push', label: takesAll ? tr('Zatwierdź wszystko i wyślij') : tr('Zatwierdź zmiany i wyślij'), icon: 'upload', onSelect: () => void commitNow(true) },
  ]);

  const letterOfGroup = (id: ChangeGroup, file: GitFileChange): Letter => (id === 'conflict' ? CONFLICT_LETTER : id === 'staged' ? letterOf(file.x) : letterOf(file.untracked ? '?' : file.y));
  const sourceOf = (id: ChangeGroup, file: GitFileChange): Source => (id === 'staged' ? 'staged' : file.untracked ? 'untracked' : 'working');

  const group = (id: ChangeGroup, title: string, files: GitFileChange[]) => {
    if (!files.length) return null;
    const letterFor = (file: GitFileChange): string => letterOfGroup(id, file).letter;
    const stageLabel = id === 'staged' ? tr('Usuń z commita') : tr('Dodaj do commita');
    const stageIcon = id === 'staged' ? 'minus' as const : 'plus' as const;
    const fileRow = (file: GitFileChange, depth: number, tree: boolean) => {
      const letter = letterOfGroup(id, file);
      const source = sourceOf(id, file);
      const folder = file.path.endsWith('/');
      const editable = editPath(file);
      return (
        <div
          key={`${id}:${file.path}`}
          data-testid={`git-change-${file.path}`}
          data-group={id}
          className={`ui-row git-file git-row ${letter.letter === 'D' ? 'deleted' : ''}`}
          role="button"
          tabIndex={0}
          style={tree ? { paddingLeft: 20 + depth * 12 } : undefined}
          title={file.origPath ? `${file.origPath} → ${file.path}` : file.path}
          onClick={(e) => onOpen(file, source, e.detail >= 2)}
          onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onOpen(file, source); }}
          onContextMenu={(e) => onMenu(e, file, source)}
        >
          {folder ? <Icon name="folder" size={16} /> : <FileIcon name={file.path} />}
          <span className="git-file-name"><span className="git-file-base">{baseName(file.path)}</span>{!tree && <span className="git-file-dir">{dirName(file.path)}</span>}</span>
          {(editable || writable) && (
            <span className="git-row-actions">
              {editable && <IconButton size="xs" icon="code-editor" label={tr('Otwórz w edytorze')} onClick={(e) => { e.stopPropagation(); void openFile(projectId, editable); }} />}
              {writable && <IconButton
                size="xs" icon={stageIcon} label={stageLabel} disabled={busy}
                onClick={(e) => { e.stopPropagation(); if (id === 'staged') unstage(pathsOf([file])); else stage(pathsOf([file])); }}
              />}
            </span>
          )}
          <span className={`git-letter ${letter.cls}`} title={tr(letter.title)}>{letter.letter}</span>
        </div>
      );
    };
    const renderNodes = (nodes: ChangeNode[], depth: number): React.ReactNode[] => nodes.map((node) => {
      if (node.file) return fileRow(node.file, depth, true);
      const key = `${id}:${node.path}`;
      const open = !closed.has(key);
      return (
        <div key={key}>
          <div data-testid="git-dir" className="ui-row git-file git-row git-dir" role="button" tabIndex={0} style={{ paddingLeft: 4 + depth * 12 }} aria-expanded={open} onClick={() => toggleDir(key)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleDir(key); } }}>
            <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
            <span className="git-file-name">{node.name}</span>
          </div>
          {open && renderNodes(node.children, depth + 1)}
        </div>
      );
    });
    const bulk = id === 'staged'
      ? { label: tr('Usuń wszystko z commita'), onClick: () => unstage([], true) }
      : { label: tr('Dodaj wszystko do commita'), onClick: () => stage([], true) };
    const shut = folded.has(id);
    // The whole row toggles the group (the button inside is its keyboard and screen reader handle); the actions stop the click.
    return (
      <div className="git-group" key={id}>
        <div className="ui-row git-group-head" onClick={() => toggleGroup(id)}>
          <Button variant="ghost" size="sm" icon={shut ? 'chevron-right' : 'chevron-down'} className="git-row-toggle" aria-expanded={!shut}>{title}</Button>
          {writable && id !== 'conflict' && (
            <span className="git-row-actions">
              <IconButton size="xs" icon={stageIcon} label={bulk.label} disabled={busy} onClick={(e) => { e.stopPropagation(); bulk.onClick(); }} />
            </span>
          )}
          <span className={id === 'conflict' ? 'git-count is-danger' : 'git-count'}>{files.length}</span>
        </div>
        {!shut && (view === 'tree' ? renderNodes(buildChangeTree(files), 0) : sortChanges(files, sort, letterFor).map((file) => fileRow(file, 0, false)))}
      </div>
    );
  };

  // The file rows are built again only when what they show changed: typing the commit message re-renders just the box.
  // No changes: nothing at all (no "no changes" line, no zero count), like Cursor.
  const list = useMemo(() => (
    <div data-testid="git-changes-body" className="git-changes-body">
      {group('conflict', tr('Konflikty'), groups.conflict)}
      {group('staged', tr('Do zatwierdzenia'), groups.staged)}
      {group('changed', tr('Zmiany'), groups.changed)}
      {status.truncated && <p className="git-note">{tr('Pokazano pierwsze {count} zmian.', { count: status.files.length })}</p>}
    </div>
  ), [groups, status.truncated, status.files.length, view, sort, closed, folded, busy, writable, tr, onOpen, onMenu, editPath, run, projectId, opts]); // eslint-disable-line react-hooks/exhaustive-deps

  // Filled once there is something to send off: a message, or files put into the commit by hand.
  const commitVariant = message.trim() || groups.staged.length > 0 ? 'primary' : 'secondary';
  const commitButton = (
    <div className="git-split">
      <Button variant={commitVariant} testId="git-submit" disabled={busy || !committable} onClick={() => void commitNow()} title={titleWithShortcut(takesAll ? tr('Zatwierdź wszystkie zmiany, także nowe pliki') : tr('Zatwierdź dodane pliki'), 'git.commit')}>{commitLabel}</Button>
      {onPush && (
        <Button variant={commitVariant} icon="chevron-down" className="git-split-more" disabled={busy || !committable} onClick={(e) => openCommitMenu(e.currentTarget)} title={tr('Więcej opcji commita')} aria-label={tr('Więcej opcji commita')} aria-haspopup="menu" />
      )}
    </div>
  );

  return (
    <section data-testid="git-changes" className="git-changes" aria-label={tr('Zmiany')}>
      {writable && (
        <div data-testid="git-message-box" className="git-commit-box" data-keeps-clear="">
          <Textarea
            ref={messageBox}
            testId="git-message"
            rows={1}
            autoGrow
            maxRows={MESSAGE_ROWS}
            value={message}
            placeholder={titleWithShortcut(tr('Opis commita'), 'git.commit')}
            aria-label={tr('Opis commita')}
            onChange={(next) => setCommitDraft(projectId, opts.worktree, next)}
            onKeyDown={(e) => { if (matchesShortcut('git.commit', e)) { e.preventDefault(); void commitNow(); } }}
          />
          {/* The commit slot: the Commit button, or what the panel shows in its place (commitSlot). */}
          <div className="git-commit-slot">{commitSlot ?? commitButton}</div>
          {programsNote && <span className="git-note">{programsNote}</span>}
        </div>
      )}
      {list}
    </section>
  );
}
