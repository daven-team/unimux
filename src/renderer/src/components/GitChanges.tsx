import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { GitFileChange, GitOpResult, GitResult, GitStatus } from '../../../shared/git';
import { useI18n } from '../i18n';
import { askChoice, toast } from '../store';
import { openFile } from '../files';
import { setCommitDraft, useCommitDraft } from '../git/commitDraft';
import {
  baseName, buildChangeTree, commitPlan, CONFLICT_LETTER, dirName, groupChanges, hasCommittable, letterOf, newRequestId, sortChanges,
  type ChangeGroup, type ChangeNode, type ChangesSort, type ChangesView, type Letter,
} from '../../../shared/gitUi';
import { Badge, Button, Icon, IconButton, openMenuAt, Textarea } from '../ui';
import { FileIcon } from './FileIcon';
import { matchesShortcut, titleWithShortcut, useShortcutText } from '../shortcuts';
import './gitPanel.css';

type Source = 'working' | 'staged' | 'untracked';

interface Props {
  projectId: string;
  status: GitStatus;
  busy: boolean;
  /** False in a repository above the project folder: files are listed but not staged or committed. */
  writable: boolean;
  /** Reminder that repository hooks and filters may run (a trusted repository with such configuration). */
  programsNote: string | null;
  opts: { worktree?: string };
  run(action: string, call: () => Promise<GitResult<GitOpResult>>, quiet?: boolean): Promise<boolean>;
  /** `keep`: a double click keeps the diff tab; a single click opens it in the preview tab. */
  onOpen(file: GitFileChange, source: Source, keep?: boolean): void;
  onMenu(e: React.MouseEvent, file: GitFileChange, source: Source): void;
  /** The project-relative path to open a changed file in the editor; null when it has none (deleted, a folder, another worktree). */
  editPath(file: GitFileChange): string | null;
  view: ChangesView;
  sort: ChangesSort;
  /** The right end of the Changes header: the branch switcher (and the conflict count). */
  branch?: ReactNode;
  /**
   * Shown in the place of the Commit button when given, e.g. a "Publish" action while there is nothing to commit and no remote.
   * The panel decides when; without it the Commit button (with its menu) is shown.
   */
  commitSlot?: ReactNode;
  /** Push after a commit ("Commit and push" in the Commit button's menu); absent while the branch has nowhere to push. */
  onPush?(): Promise<void>;
  /** The section is expanded; the panel keeps it, so the history can take the whole height while it is collapsed. */
  open: boolean;
  onToggle(): void;
}

/** The message box grows with the text up to this many lines, then scrolls. */
const MESSAGE_ROWS = 6;

/** The Changes section: a Cursor-like pane with the commit box and the files grouped as conflicts, staged, changed and untracked. */
export function GitChanges({ projectId, status, busy, writable, programsNote, opts, run, onOpen, onMenu, editPath, view, sort, branch, commitSlot, onPush, open, onToggle }: Props) {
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

  const stage = (paths: string[], all = false) => void run('Stage', () => window.mc.git.stage(projectId, { requestId: newRequestId(), paths, ...(all ? { all: true } : {}), ...opts }), true);
  const unstage = (paths: string[], all = false) => void run('Unstage', () => window.mc.git.unstage(projectId, { requestId: newRequestId(), paths, ...(all ? { all: true } : {}), ...opts }), true);
  const pathsOf = (files: GitFileChange[]) => files.flatMap((f) => (f.origPath ? [f.path, f.origPath] : [f.path]));

  /**
   * The Commit button, its shortcut and the check mark of the header: commits what is staged; without a message it asks for one,
   * without staged files it offers to add everything first, never while conflicts are left. `andPush` pushes afterwards (with the
   * usual confirmation).
   */
  const commitNow = async (andPush = false) => {
    const plan = commitPlan(message, groups);
    if (plan === 'conflicts') { toast(tr('Najpierw rozwiąż konflikty i dodaj rozwiązane pliki do commita.'), 'error'); return; }
    if (plan === 'nothing') { toast(tr('Brak zmian do zatwierdzenia.')); return; }
    if (plan === 'ask') { messageBox.current?.focus(); toast(tr('Wpisz opis commita.')); return; }
    if (plan === 'stage-all') {
      const choice = await askChoice(tr('Dodać wszystkie zmiany do commita?'), tr('Żadne pliki nie są jeszcze dodane. Wszystkie zmiany (także nowe pliki) zostaną dodane i zatwierdzone razem.'), [{ label: tr('Dodaj i zatwierdź'), value: 'all', primary: true }]);
      if (choice !== 'all') return;
      if (!await run('Stage', () => window.mc.git.stage(projectId, { requestId: newRequestId(), paths: [], all: true, ...opts }), true)) return;
    }
    const ok = await run('Commit', () => window.mc.git.commit(projectId, { requestId: newRequestId(), message, ...opts }));
    if (!ok) return;
    setCommitDraft(projectId, opts.worktree, '');
    if (andPush) await onPush?.();
  };

  const openCommitMenu = (button: HTMLElement) => openMenuAt(button, [
    { id: 'commit', label: tr('Commit'), icon: 'commit', onSelect: () => void commitNow() },
    { id: 'commit-push', label: tr('Commit i push'), icon: 'upload', onSelect: () => void commitNow(true) },
  ]);

  const letterOfGroup = (id: ChangeGroup, file: GitFileChange): Letter => (id === 'conflict' ? CONFLICT_LETTER : id === 'staged' ? letterOf(file.x) : letterOf(file.untracked ? '?' : file.y));

  const group = (id: ChangeGroup, title: string, files: GitFileChange[]) => {
    if (!files.length) return null;
    const source: Source = id === 'staged' ? 'staged' : id === 'untracked' ? 'untracked' : 'working';
    const letterFor = (file: GitFileChange): string => letterOfGroup(id, file).letter;
    const stageLabel = id === 'staged' ? tr('Usuń z commita') : tr('Dodaj do commita');
    const stageIcon = id === 'staged' ? 'minus' as const : 'plus' as const;
    const fileRow = (file: GitFileChange, depth: number, tree: boolean) => {
      const letter = letterOfGroup(id, file);
      const folder = file.path.endsWith('/');
      const editable = editPath(file);
      return (
        <div
          key={`${id}:${file.path}`}
          data-testid={`git-change-${file.path}`}
          data-group={id}
          className={`git-file git-row ${letter.letter === 'D' ? 'deleted' : ''}`}
          role="button"
          tabIndex={0}
          style={tree ? { paddingLeft: 24 + depth * 12 } : undefined}
          title={file.origPath ? `${file.origPath} → ${file.path}` : file.path}
          onClick={(e) => onOpen(file, source, e.detail >= 2)}
          onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onOpen(file, source); }}
          onContextMenu={(e) => onMenu(e, file, source)}
        >
          {folder ? <Icon name="folder" size={16} /> : <FileIcon name={file.path} />}
          <span className="git-file-name"><span className="git-file-base">{baseName(file.path)}</span>{!tree && <span className="git-file-dir">{dirName(file.path)}</span>}</span>
          {(editable || writable) && (
            <span className="git-row-actions">
              {editable && <IconButton size="sm" icon="code-editor" label={tr('Otwórz w edytorze')} onClick={(e) => { e.stopPropagation(); void openFile(projectId, editable); }} />}
              {writable && <IconButton
                size="sm" icon={stageIcon} label={stageLabel} disabled={busy}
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
          <div data-testid="git-dir" className="git-file git-row git-dir" role="button" tabIndex={0} style={{ paddingLeft: 8 + depth * 12 }} aria-expanded={open} onClick={() => toggleDir(key)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleDir(key); } }}>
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
        <div className="git-group-head" onClick={() => toggleGroup(id)}>
          <Button variant="ghost" size="sm" icon={shut ? 'chevron-right' : 'chevron-down'} className="git-row-toggle" aria-expanded={!shut}>{title}</Button>
          {writable && id !== 'conflict' && (
            <span className="git-row-actions">
              <IconButton size="sm" icon={stageIcon} label={bulk.label} disabled={busy} onClick={(e) => { e.stopPropagation(); bulk.onClick(); }} />
            </span>
          )}
          <Badge tone={id === 'conflict' ? 'danger' : 'neutral'} className="git-count">{files.length}</Badge>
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
      {group('unstaged', tr('Niedodane'), groups.unstaged)}
      {group('untracked', tr('Nieśledzone'), groups.untracked)}
      {status.truncated && <p className="git-note">{tr('Pokazano pierwsze {count} zmian.', { count: status.files.length })}</p>}
    </div>
  ), [groups, status.truncated, status.files.length, view, sort, closed, folded, busy, writable, tr, onOpen, onMenu, editPath, run, projectId, opts]); // eslint-disable-line react-hooks/exhaustive-deps

  const commitButton = (
    <div className="git-split">
      <Button variant="primary" icon="check" testId="git-submit" disabled={busy || !committable} onClick={() => void commitNow()} title={titleWithShortcut(tr('Zatwierdź dodane pliki'), 'git.commit')}>{tr('Commit')}</Button>
      {onPush && (
        <Button variant="primary" icon="chevron-down" className="git-split-more" disabled={busy || !committable} onClick={(e) => openCommitMenu(e.currentTarget)} title={tr('Więcej opcji commita')} aria-label={tr('Więcej opcji commita')} aria-haspopup="menu" />
      )}
    </div>
  );

  return (
    <section data-testid="git-changes" data-state={open ? 'open' : 'collapsed'} className={`git-changes ${open ? '' : 'collapsed'}`} aria-label={tr('Zmiany')}>
      <div data-testid="git-changes-head" className="git-pane-head with-branch is-toggle" onClick={onToggle}>
        <Button variant="ghost" size="sm" icon={open ? 'chevron-down' : 'chevron-right'} className="git-pane-toggle" aria-expanded={open}>{tr('Zmiany')}</Button>
        <span className="git-pane-actions" onClick={(e) => e.stopPropagation()}>
          {/* Only with the section open: the message it commits (or asks for) is in the box below. */}
          {open && writable && committable && (
            <IconButton size="sm" icon="check" className="git-hover-action" disabled={busy} onClick={() => void commitNow()} label={titleWithShortcut(tr('Zatwierdź zmiany (commit)'), 'git.commit')} />
          )}
          {branch}
        </span>
      </div>
      {open && writable && (
        <div data-testid="git-message-box" className="git-commit-box">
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
      {open && list}
    </section>
  );
}
