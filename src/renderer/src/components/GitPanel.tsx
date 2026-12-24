// The Git panel of the left rail: the state of the active project's repository (branch, changes) and its history, with the
// everyday actions (fetch, pull --ff-only, push with confirmation, stage, commit, switch branch). Nothing destructive lives here.
// A repository whose own configuration can start programs stays read-only (history only) until the user trusts it.
import { useCallback, useEffect, useRef, useState } from 'react';
import { activeProject } from '../../../shared/state';
import {
  projectRelativePath, type GitBranch, type GitFileChange, type GitOpResult, type GitResult, type GitStatus, type GitTrustInfo, type GitWorktree,
} from '../../../shared/git';
import { useI18n } from '../i18n';
import { askChoice, toast, useStore } from '../store';
import { openDiffTab, openFile } from '../files';
import { openBesideGrid } from '../splitView';
import { locateInFiles } from '../explorer';
import { useGitProbe } from '../git/gitProbe';
import { useWorktreeInView } from '../git/worktreeInView';
import { newRequestId, type ChangesSort, type ChangesView } from '../../../shared/gitUi';
import { useGitRepo } from '../git/useGitRepo';
import { Badge, Button, Callout, Icon, IconButton, openMenu, openMenuAt, RefreshIcon, useHoldBusy } from '../ui';
import { GitChanges } from './GitChanges';
import { GitHistory } from './GitHistory';
import { GitSetup } from './GitSetup';
import { GitCloneDialog } from './GitClone';
import { GitPublishButton, useGitPublish } from './GitPublish';
import { refreshGitBadges } from '../git/gitBadges';
import './gitPanel.css';

export function GitPanel() {
  const { tr } = useI18n();
  const project = useStore((st) => activeProject(st.s));
  const probe = useGitProbe(project?.id);
  if (!project) return <div data-testid="git-panel" className="sidebar-content git-panel"><p className="git-note">{tr('Najpierw dodaj projekt')}</p></div>;
  if (probe === 'no-repo' || probe === 'no-git') return <GitSetup key={`${project.id}:${probe}`} projectId={project.id} projectName={project.name} kind={probe} />;
  return <RepoView key={`${project.id}:${project.path}`} projectId={project.id} projectPath={project.path} />;
}

const MAX_KEYS_SHOWN = 8;

/** Why the repository is read-only, what in its configuration can start programs, and the way out: an explicit "trust". */
function TrustBanner({ keys, folded, onFold, onTrust }: { keys: string[]; folded: boolean; onFold(): void; onTrust(): void }) {
  const { tr } = useI18n();
  if (folded) {
    return (
      <Callout tone="warning" className="git-callout" actions={<Button size="sm" onClick={onTrust}>{tr('Zaufaj temu repozytorium')}</Button>}>
        {tr('Tryb tylko do odczytu: historia działa, a zmiany, fetch, pull, push i commit są wyłączone, dopóki nie zaufasz repozytorium.')}
      </Callout>
    );
  }
  return (
    <div className="git-callout" role="alert">
      <Callout
        tone="warning" title={tr('To repozytorium ma w konfiguracji programy, które git może uruchomić')}
        actions={<>
          <Button variant="primary" size="sm" onClick={onTrust}>{tr('Zaufaj temu repozytorium')}</Button>
          <Button size="sm" onClick={onFold}>{tr('Tryb tylko do odczytu')}</Button>
        </>}
      >
        <ul className="git-trust-keys">
          {keys.slice(0, MAX_KEYS_SHOWN).map((key) => <li key={key}><code>{key}</code></li>)}
          {keys.length > MAX_KEYS_SHOWN && <li>+{keys.length - MAX_KEYS_SHOWN}</li>}
        </ul>
      </Callout>
    </div>
  );
}

function RepoView({ projectId, projectPath }: { projectId: string; projectPath: string }) {
  const { tr, errorText } = useI18n();
  /** The last answer about the worktrees, with the folder it was asked for: the one of another chat says nothing about this one. */
  const [listed, setListed] = useState<{ of: string | undefined; list: GitWorktree[]; error?: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [cloning, setCloning] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const spinning = useHoldBusy(refreshing, 700);
  const panel = useRef<HTMLDivElement>(null);
  const [historyLayout, setHistoryLayout] = useState(readHistoryLayout);
  const [changesLayout, setChangesLayout] = useState(readChangesLayout);
  const changesOpen = !changesLayout.collapsed;
  const updateChangesLayout = (next: ChangesLayout) => { setChangesLayout(next); try { localStorage.setItem(CHANGES_KEY, JSON.stringify(next)); } catch { /* the choice just is not remembered */ } };
  const updateHistoryLayout = (next: HistoryLayout) => { setHistoryLayout(next); try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch { /* the layout just is not remembered */ } };
  const [trust, setTrust] = useState<GitTrustInfo | null>(null);
  const [trustError, setTrustError] = useState<string | null>(null);
  const [folded, setFolded] = useState(false);
  const [readOnlyHead, setReadOnlyHead] = useState<{ name: string | null; hash: string } | null>(null);
  const inView = useWorktreeInView();

  // The worktree to show: the one of the focused cell or of the chat on screen, else the project folder itself.
  // Folders are matched in main by canonical path (short names, links and letter case do not matter), the answer comes as flags.
  const known = inView ? listed?.list.find((w) => w.preferred && w.allowed) : undefined;
  const isKnown = !inView || listed?.of === inView;
  const worktree = known && !known.isProject ? known.path : undefined;
  const opts = worktree ? { worktree } : {};

  // Trust first: the status runs the repository's filters, so it is only asked for in a repository that is safe or trusted.
  const loadTrust = useCallback(async () => {
    try {
      const result = await window.mc.git.trust(projectId, worktree ? { worktree } : {});
      if (result.ok) { setTrust(result.data); setTrustError(null); }
      else setTrustError(result.error);
    } catch (e) { setTrustError(String(e)); }
  }, [projectId, worktree]);
  useEffect(() => {
    setTrust(null);
    void loadTrust();
    let timer: number | undefined;
    const onFocus = (): void => { window.clearTimeout(timer); timer = window.setTimeout(() => void loadTrust(), 300); };
    window.addEventListener('focus', onFocus);
    return () => { window.clearTimeout(timer); window.removeEventListener('focus', onFocus); };
  }, [loadTrust]);

  const untrusted = trust?.state === 'untrusted';
  const repo = useGitRepo(projectId, worktree, trust !== null && !untrusted);
  const { status } = repo;
  // The configuration changed under an open panel (the status was refused): look at the trust again.
  useEffect(() => { if (repo.error?.code === 'untrusted') void loadTrust(); }, [repo.error, loadTrust]);

  useEffect(() => {
    let cancelled = false;
    // What was read before for the same folder stays.
    const failed = (error: string): void => { if (!cancelled) setListed((now) => (now?.of === inView && !now?.error ? now : { of: inView, list: [], error })); };
    window.mc.git.worktrees(projectId, inView ? { prefer: inView } : {})
      .then((r) => { if (!r.ok) failed(r.error); else if (!cancelled) setListed({ of: inView, list: r.data }); }, (e: unknown) => failed(String(e)));
    return () => { cancelled = true; };
  }, [projectId, inView, status?.branch, status?.head, trust?.state, nonce]);

  // Read-only mode has no status: the branch comes from the branch list (which starts nothing).
  useEffect(() => {
    if (!untrusted) { setReadOnlyHead(null); return; }
    let cancelled = false;
    window.mc.git.branches(projectId, worktree ? { worktree } : {})
      .then((r) => { if (!cancelled && r.ok) { const current = r.data.find((b) => b.current); setReadOnlyHead(current ? { name: current.name, hash: current.hash } : { name: null, hash: '' }); } })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [projectId, worktree, untrusted, nonce]);

  const trustedWithPrograms = trust?.state === 'trusted' && trust.keys.length > 0;
  const programsNote = trustedWithPrograms ? tr('Hooki i filtry repozytorium mogą się przy tym uruchomić.') : null;
  const canWrite = !!status && !status.parent && !untrusted;

  /** Runs one user-initiated operation: one at a time, with its result (or git's own message) as a toast, then a refresh. */
  const run = useCallback(async (action: string, call: () => Promise<GitResult<GitOpResult>>, quiet = false): Promise<boolean> => {
    if (busy) return false;
    setBusy(action);
    let done = false;
    try {
      const result = await call();
      if (result.ok) { if (!quiet) toast(`${action}: ${result.data.message}`); done = true; }
      else toast(tr('Git: {error}', { error: errorText(result.error) }), 'error');
    } catch (e) {
      toast(tr('Git: {error}', { error: String(e) }), 'error');
    } finally {
      setBusy(null);
      setNonce((n) => n + 1);
      repo.refresh(0);
      void loadTrust();
      refreshGitBadges(projectId, 400);
    }
    return done;
  }, [busy, tr, errorText, repo, loadTrust]);

  // "Publish to GitHub" (GitPublish.tsx): offered while the repository has no remote. The name is suggested from the project
  // folder even while a worktree is shown (its folder is "<project>-wt-<name>"; it shares the project's repository).
  const publish = useGitPublish({
    projectId, folder: projectPath, branch: status?.branch ?? null, opts,
    onChanged: () => { setNonce((n) => n + 1); repo.refresh(0); refreshGitBadges(projectId, 400); },
  });

  /** The explicit "trust this repository": a confirmation naming the keys, then the dedicated request (main scans again and stores it). */
  const grantTrust = async () => {
    if (!trust) return;
    const keys = trust.keys.join(', ');
    const choice = await askChoice(
      tr('Zaufać temu repozytorium?'),
      tr('Git będzie mógł uruchamiać programy z konfiguracji tego repozytorium (hooki, filtry, polecenia) przy statusie, dodawaniu, commitach, fetch, pull i push. Zaufaj tylko repozytoriom, których autorom ufasz. Zmiana tej konfiguracji ponownie zapyta o zgodę.\n\nKlucze: {keys}', { keys }),
      [{ label: tr('Zaufaj'), value: 'trust', primary: true }],
    );
    if (choice !== 'trust') return;
    try {
      const result = await window.mc.git.trustGrant(projectId, { requestId: newRequestId(), ...opts });
      if (result.ok) { setTrust(result.data); setFolded(false); setNonce((n) => n + 1); }
      else toast(tr('Git: {error}', { error: errorText(result.error) }), 'error');
    } catch (e) { toast(tr('Git: {error}', { error: String(e) }), 'error'); }
  };

  /** The refresh button: reads everything again and shows it (the arrow turns for at least a moment). */
  const refreshNow = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setNonce((n) => n + 1);
    try { await Promise.all([repo.reload(), loadTrust()]); } finally { setRefreshing(false); }
  };

  /** Dragging the divider resizes the history (up = bigger); the arrow keys do the same in steps. */
  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    const total = panel.current?.clientHeight ?? 600;
    const start = { y: e.clientY, height: historyLayout.height ?? Math.round(total * 0.45) };
    const move = (ev: PointerEvent) => updateHistoryLayout({ ...historyLayout, collapsed: false, height: clampHistory(start.height - (ev.clientY - start.y), total) });
    const stop = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    e.preventDefault();
  };
  const resizeKey = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowUp' ? 24 : e.key === 'ArrowDown' ? -24 : 0;
    if (!step) return;
    e.preventDefault();
    const total = panel.current?.clientHeight ?? 600;
    updateHistoryLayout({ ...historyLayout, collapsed: false, height: clampHistory((historyLayout.height ?? Math.round(total * 0.45)) + step, total) });
  };
  // The saved height splits the panel only while both sections are open; with Changes collapsed the history fills the rest.
  const historyProps = { collapsed: historyLayout.collapsed, height: changesOpen ? historyLayout.height : null, onToggle: () => updateHistoryLayout({ ...historyLayout, collapsed: !historyLayout.collapsed }) };

  const hasLocalChanges = !!status?.files.some((f) => !f.untracked);

  const fetchNow = () => void run('Fetch', () => window.mc.git.fetch(projectId, { requestId: newRequestId(), ...opts }));
  const pullNow = () => void run('Pull', () => window.mc.git.pull(projectId, { requestId: newRequestId(), ...opts }));
  /** Push with a confirmation naming the target; `current` is the status it describes (the one on screen unless given). */
  const pushNow = async (current: GitStatus | null = status) => {
    const push = current?.push;
    if (!current || !push) { toast(tr('Brak zdalnego repozytorium, do którego można wypchnąć tę gałąź.'), 'error'); return; }
    const lines = [
      tr('Gałąź {branch} zostanie wysłana do {target}.', { branch: current.branch ?? '', target: `${push.remote}/${push.branch}` }),
      tr('Adres docelowy: {url}', { url: push.url }),
    ];
    if (current.ahead) lines.push(tr('Commitów do wysłania: {count}', { count: current.ahead }));
    if (push.setUpstream) lines.push(tr('Ustawione zostanie też śledzenie gałęzi zdalnej.'));
    if (programsNote) lines.push(programsNote);
    const choice = await askChoice(tr('Wypchnąć zmiany?'), lines.join('\n'), [{ label: 'Push', value: 'push', primary: true }]);
    if (choice !== 'push') return;
    void run('Push', () => window.mc.git.push(projectId, { requestId: newRequestId(), remote: push.remote, branch: push.branch, urlId: push.urlId, ...opts }));
  };
  /** "Commit and push": the confirmation counts the commits from a fresh status (the one on screen is from before the commit). */
  const pushAfterCommit = async () => {
    const fresh = await window.mc.git.status(projectId, opts).catch(() => null);
    await pushNow(fresh?.ok ? fresh.data : status);
  };

  const switchBranch = async (branch: GitBranch) => {
    if (hasLocalChanges) { toast(tr('Masz niezatwierdzone zmiany. Zatwierdź je lub odłóż, zanim zmienisz gałąź.'), 'error'); return; }
    const body = [tr('Zmieni się zawartość plików w folderze projektu.'), ...(programsNote ? [programsNote] : [])].join('\n');
    const choice = await askChoice(tr('Przełączyć na gałąź „{branch}”?', { branch: branch.name }), body, [{ label: tr('Przełącz'), value: 'go', primary: true }]);
    if (choice !== 'go') return;
    void run(tr('Gałąź'), () => window.mc.git.checkout(projectId, { requestId: newRequestId(), branch: branch.name, ...(branch.remote ? { remote: true } : {}), ...opts }));
  };

  const openBranches = async (button: HTMLElement) => {
    const result = await window.mc.git.branches(projectId, opts);
    if (!result.ok) { toast(tr('Git: {error}', { error: errorText(result.error) }), 'error'); return; }
    const local = result.data.filter((b) => !b.remote).slice(0, 60);
    const remote = result.data.filter((b) => b.remote).slice(0, 40);
    openMenuAt(button, [
      { header: tr('Gałęzie') },
      ...local.map((b) => ({ id: `local-${b.name}`, label: b.name, shortcut: b.current ? tr('bieżąca') : b.track || undefined, disabled: b.current || !canWrite, onSelect: () => void switchBranch(b) })),
      ...(remote.length ? [{ separator: true as const }, { header: tr('Zdalne') }, ...remote.map((b) => ({ id: `remote-${b.name}`, label: b.name, disabled: !canWrite, onSelect: () => void switchBranch(b) }))] : []),
    ]);
  };

  const openDiff = (file: GitFileChange, source: 'working' | 'staged' | 'untracked', keep = false) => {
    if (file.path.endsWith('/')) return;
    openDiffTab(projectId, { source, path: file.path, ...(file.origPath && source === 'staged' ? { oldPath: file.origPath } : {}), ...(worktree ? { worktree } : {}) }, keep ? 'keep' : 'preview');
  };

  /** Where a changed file lies in the project, to open it in the editor or the Files panel; null for a deleted file, a folder or another worktree. */
  const editPath = (file: GitFileChange): string | null => {
    if (!status || worktree || file.path.endsWith('/') || file.x === 'D' || file.y === 'D') return null;
    return projectRelativePath(status.projectRelation, file.path, window.mc.platform === 'win32');
  };

  const fileMenu = (e: React.MouseEvent, file: GitFileChange, source: 'working' | 'staged' | 'untracked') => {
    e.preventDefault();
    const relative = editPath(file);
    const folder = file.path.endsWith('/');
    openMenu(e.clientX, e.clientY, [
      { id: 'diff', label: tr('Pokaż zmiany'), icon: 'diff', disabled: folder, onSelect: () => openDiff(file, source) },
      { id: 'diff-beside', label: tr('Pokaż zmiany obok siatki'), icon: 'split', disabled: folder, onSelect: () => { openDiff(file, source, true); openBesideGrid(); } },
      { id: 'edit', label: tr('Otwórz w edytorze'), icon: 'code-editor', disabled: !relative, onSelect: () => { if (relative) void openFile(projectId, relative); } },
      { id: 'locate', label: tr('Pokaż w panelu plików'), icon: 'file', disabled: !relative, onSelect: () => { if (relative) locateInFiles(projectId, relative); } },
      { separator: true },
      { id: 'copy-path', label: tr('Kopiuj ścieżkę względną'), icon: 'link', onSelect: () => window.mc.clipboardWrite(file.path) },
    ]);
  };

  /** The "..." menu of the panel: how the changes are shown and ordered, and the everyday actions (Cursor's menu, limited to what the panel can do). */
  const openOverflow = (button: HTMLElement) => {
    const idle = !busy && canWrite;
    openMenuAt(button, [
      { header: tr('Widok zmian') },
      { id: 'view-list', label: tr('Lista'), checked: changesLayout.view === 'list', onSelect: () => updateChangesLayout({ ...changesLayout, view: 'list' }) },
      { id: 'view-tree', label: tr('Drzewo'), checked: changesLayout.view === 'tree', onSelect: () => updateChangesLayout({ ...changesLayout, view: 'tree' }) },
      { separator: true },
      { header: tr('Sortuj zmiany') },
      { id: 'sort-name', label: tr('Według nazwy'), checked: changesLayout.sort === 'name', onSelect: () => updateChangesLayout({ ...changesLayout, sort: 'name' }) },
      { id: 'sort-path', label: tr('Według ścieżki'), checked: changesLayout.sort === 'path', onSelect: () => updateChangesLayout({ ...changesLayout, sort: 'path' }) },
      { id: 'sort-status', label: tr('Według statusu'), checked: changesLayout.sort === 'status', onSelect: () => updateChangesLayout({ ...changesLayout, sort: 'status' }) },
      { separator: true },
      { id: 'pull', label: 'Pull', icon: 'download', disabled: !idle || !status?.upstream, onSelect: pullNow },
      { id: 'push', label: 'Push', icon: 'upload', disabled: !idle || !status?.push || (!status.ahead && !status.push.setUpstream), onSelect: () => void pushNow() },
      { id: 'fetch', label: 'Fetch', icon: 'fetch', disabled: !idle, onSelect: fetchNow },
      ...publish.menu({ hasRemote: status?.hasRemote, initial: !!status?.initial, branch: status?.branch ?? null, idle }),
      { id: 'branch', label: tr('Przełącz na gałąź…'), icon: 'branch', onSelect: () => void openBranches(button) },
      { id: 'clone', label: tr('Klonuj repozytorium…'), icon: 'folder', testId: 'git-menu-clone', onSelect: () => setCloning(true) },
      { separator: true },
      { id: 'refresh', label: tr('Odśwież'), icon: 'refresh', onSelect: () => void refreshNow() },
    ]);
  };

  /** `inMenu`: the "..." menu next to it has Refresh too, so a narrow panel may hide the button (gitPanel.css). */
  const refreshButton = (inMenu = false) => (
    <Button variant="ghost" size="sm" className={`git-repo-action ${inMenu ? 'git-refresh' : ''}`} onClick={() => void refreshNow()} title={spinning ? tr('Odświeżanie…') : tr('Odśwież')} aria-label={tr('Odśwież')} aria-busy={spinning}><RefreshIcon spinning={spinning} /></Button>
  );

  if (trustError && !trust) {
    return (
      <div data-testid="git-panel" className="sidebar-content git-panel">
        <Callout tone="danger" className="git-callout" actions={<Button size="sm" onClick={() => void loadTrust()}>{tr('Spróbuj ponownie')}</Button>}>{errorText(trustError)}</Callout>
      </div>
    );
  }
  // Not known yet where the chat or cell in view works: nothing of the one before it, which could be changed by mistake.
  if (inView && listed?.of === inView && listed.error) {
    return (
      <div data-testid="git-panel" className="sidebar-content git-panel">
        <Callout tone="danger" className="git-callout" actions={<Button size="sm" onClick={() => setNonce((n) => n + 1)}>{tr('Spróbuj ponownie')}</Button>}>{errorText(listed.error)}</Callout>
      </div>
    );
  }
  if (!trust || !isKnown) return <div data-testid="git-panel" className="sidebar-content git-panel"><p className="git-note">{tr('Wczytywanie…')}</p></div>;

  // ----- read-only: not trusted yet
  if (untrusted) {
    const branchLabel = readOnlyHead ? readOnlyHead.name ?? 'HEAD' : '';
    return (
      <div data-testid="git-panel" className="sidebar-content git-panel">
        <div className="git-bar">
          <span className="git-bar-branch" title={branchLabel}><Icon name="branch" size={12} /><span className="git-bar-name">{branchLabel}</span></span>
          <Badge tone="warning">{tr('Tryb tylko do odczytu')}</Badge>
        </div>
        <TrustBanner keys={trust.keys} folded={folded} onFold={() => setFolded(true)} onTrust={() => void grantTrust()} />
        <GitHistory projectId={projectId} historyKey={`ro:${readOnlyHead?.name ?? ''}:${readOnlyHead?.hash ?? ''}`} initial={false} opts={opts} nonce={nonce} actions={refreshButton()} />
      </div>
    );
  }

  if (repo.error && !status) {
    return (
      <div data-testid="git-panel" className="sidebar-content git-panel">
        <Callout tone="danger" className="git-callout" actions={<Button size="sm" onClick={() => repo.refresh(0)}>{tr('Spróbuj ponownie')}</Button>}>{errorText(repo.error.message)}</Callout>
      </div>
    );
  }
  if (!status) return <div data-testid="git-panel" className="sidebar-content git-panel"><p className="git-note">{tr('Wczytywanie…')}</p></div>;

  const branchLabel = status.branch ?? tr('Odłączony HEAD ({head})', { head: status.head });
  const conflicts = status.files.filter((f) => f.conflict).length;
  const historyKey = `${status.branch ?? ''}:${status.head}:${status.upstream ?? ''}:${status.ahead}:${status.behind}`;
  // One word each, git's own (the slang everyone uses); the pull and push buttons carry the counts, the label says it too.
  const pullLabel = status.behind > 0 ? `Pull (${status.behind})` : 'Pull';
  const pushLabel = status.ahead > 0 ? `Push (${status.ahead})` : 'Push';
  // No remote and nothing to commit: "Publish to GitHub" takes the Commit button's place under the message box (VS Code's "Publish Branch").
  const publishFirst = canWrite && status.hasRemote === false && !status.initial && !!status.branch && !status.files.length;
  const commitSlot = publishFirst ? <GitPublishButton disabled={!!busy} onClick={publish.open} /> : undefined;

  // The branch switcher sits at the right end of the Changes header (commits go to it); the conflict count stays next to it.
  const branchControl = (
    <>
      {conflicts > 0 && <Badge tone="danger" title={tr('Konflikt scalania')}>!{conflicts}</Badge>}
      <Button variant="ghost" size="sm" icon="branch" iconRight="chevron-down" className="git-branch" onClick={(e) => void openBranches(e.currentTarget)} title={status.upstream ? `${tr('Zmień gałąź')}\n${tr('Śledzi: {upstream}', { upstream: status.upstream })}` : tr('Zmień gałąź')} aria-haspopup="menu">{branchLabel}</Button>
    </>
  );
  // The repository buttons live in the History header, like the ones of Cursor's graph header.
  const repoActions = (
    <>
      <Button variant="ghost" size="sm" icon="fetch" className="git-repo-action git-fetch" loading={busy === 'Fetch'} disabled={!!busy || !canWrite} onClick={fetchNow} aria-label="Fetch" title="Fetch" />
      <Button variant="ghost" size="sm" icon="download" className="git-repo-action" loading={busy === 'Pull'} disabled={!!busy || !canWrite || !status.upstream} onClick={pullNow} aria-label={pullLabel} title={pullLabel}>
        {status.behind > 0 && <span className="git-behind">{status.behind}</span>}
      </Button>
      <Button variant="ghost" size="sm" icon="upload" className="git-repo-action" loading={busy === 'Push'} disabled={!!busy || !canWrite || !status.push || (!status.ahead && !status.push.setUpstream)} onClick={() => void pushNow()} aria-label={pushLabel} title={pushLabel}>
        {status.ahead > 0 && <span className="git-ahead">{status.ahead}</span>}
      </Button>
      {refreshButton(true)}
      <IconButton size="sm" icon="more-horizontal" testId="git-more" label={tr('Więcej akcji Git')} onClick={(e) => openOverflow(e.currentTarget)} aria-haspopup="menu" />
    </>
  );

  return (
    <div data-testid="git-panel" className="sidebar-content git-panel" ref={panel}>
      {repo.error && <Callout tone="danger" className="git-callout">{errorText(repo.error.message)}</Callout>}
      {status.parent && <Callout tone="warning" className="git-callout">{tr('Repozytorium nadrzędne: ten projekt jest podfolderem większego repozytorium ({root}). Zmiany w nim są wyłączone.', { root: status.root })}</Callout>}
      {publish.notice}
      <GitChanges
        view={changesLayout.view} sort={changesLayout.sort} projectId={projectId} status={status} busy={!!busy} writable={canWrite} programsNote={programsNote}
        opts={opts} run={run} onOpen={openDiff} onMenu={fileMenu} editPath={editPath} branch={branchControl}
        onPush={status.push ? pushAfterCommit : undefined} commitSlot={commitSlot}
        open={changesOpen} onToggle={() => updateChangesLayout({ ...changesLayout, collapsed: changesOpen })}
      />
      {publish.dialog}
      {cloning && <GitCloneDialog target={{ kind: 'new' }} onClose={() => setCloning(false)} />}
      {changesOpen && <div className="git-splitter" role="separator" aria-orientation="horizontal" aria-label={tr('Zmień wysokość historii')} tabIndex={0} onPointerDown={startResize} onKeyDown={resizeKey} />}
      <GitHistory projectId={projectId} historyKey={historyKey} initial={status.initial} opts={opts} nonce={nonce} actions={repoActions} {...historyProps} />
    </div>
  );
}

const HISTORY_KEY = 'mc-git-history-v1';
interface HistoryLayout { collapsed: boolean; height: number | null }
function readHistoryLayout(): HistoryLayout {
  try {
    const value = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? 'null') as Partial<HistoryLayout> | null;
    return { collapsed: value?.collapsed === true, height: typeof value?.height === 'number' && value.height > 0 ? value.height : null };
  } catch { return { collapsed: false, height: null }; }
}
const clampHistory = (height: number, total: number): number => Math.round(Math.max(72, Math.min(total - 170, height)));

const CHANGES_KEY = 'mc-git-changes-v1';
/** The look of the Changes section; collapsed (the section folded to its header) is remembered too. */
interface ChangesLayout { view: ChangesView; sort: ChangesSort; collapsed: boolean }
function readChangesLayout(): ChangesLayout {
  try {
    const value = JSON.parse(localStorage.getItem(CHANGES_KEY) ?? 'null') as Partial<ChangesLayout> | null;
    return {
      view: value?.view === 'tree' ? 'tree' : 'list',
      sort: value?.sort === 'name' || value?.sort === 'status' ? value.sort : 'path',
      collapsed: value?.collapsed === true,
    };
  } catch { return { view: 'list', sort: 'path', collapsed: false }; }
}
