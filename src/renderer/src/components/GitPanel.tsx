// The Git panel on the right: the state of the active project's repository (branch, changes) and its history, with the
// everyday actions: one button that gets and sends (a push always asks), stage, commit, switch branch. Nothing destructive lives here.
// A repository whose own configuration can start programs stays read-only (history only) until the user trusts it.
import { useCallback, useEffect, useRef, useState } from 'react';
import { activeProject } from '../../../shared/state';
import {
  projectRelativePath, type GitBranch, type GitFileChange, type GitOpResult, type GitResult, type GitStatus, type GitTrustInfo,
} from '../../../shared/git';
import { useI18n } from '../i18n';
import { askChoice, toast, useStore } from '../store';
import { openDiffTab, openFile } from '../files';
import { openBesideGrid } from '../splitView';
import { locateInFiles } from '../explorer';
import { useGitProbe } from '../git/gitProbe';
import { useWorktreeInView } from '../git/worktreeInView';
import { newRequestId, pushQuestion, syncPlan, syncText, type ChangesSort, type ChangesView } from '../../../shared/gitUi';
import { useGitRepo } from '../git/useGitRepo';
import { forgetRepo, recallPlace, recallRepo, rememberPlace, rememberRepo } from '../git/repoMemory';
import { Badge, Button, Callout, Icon, openMenu, openMenuAt, type MenuItem } from '../ui';
import { MoreButton } from '../ui/MoreButton';
import { GitChanges, type OperationOptions } from './GitChanges';
import { GitHistory } from './GitHistory';
import { GitSetup } from './GitSetup';
import { GitCloneDialog } from './GitClone';
import { GitPublishButton, useGitPublish } from './GitPublish';
import { refreshGitBadges } from '../git/gitBadges';
import { gitErrorToast } from '../git/gitErrorToast';
import { gitDoneText } from '../../../shared/gitSummary';
import './gitPanel.css';

export function GitPanel() {
  const { tr } = useI18n();
  const project = useStore((st) => activeProject(st.s));
  const probe = useGitProbe(project?.id);
  if (!project) return <div data-testid="git-panel" className="sidebar-content git-panel"><p className="git-note">{tr('Wybierz folder, w którym mają pracować agenci')}</p></div>;
  if (probe === 'no-repo' || probe === 'no-git') return <GitSetup key={`${project.id}:${probe}`} projectId={project.id} projectName={project.name} kind={probe} />;
  return <RepoView key={`${project.id}:${project.path}`} projectId={project.id} projectPath={project.path} />;
}

const MAX_KEYS_SHOWN = 8;

/** Why the repository is read-only, what in its configuration can start programs, and the way out: an explicit "trust". */
function TrustBanner({ keys, disabled, folded, onFold, onTrust }: { keys: string[]; disabled: boolean; folded: boolean; onFold(): void; onTrust(): void }) {
  const { tr } = useI18n();
  if (folded) {
    return (
      <Callout tone="warning" className="git-callout" actions={<Button size="sm" disabled={disabled} onClick={onTrust}>{tr('Zaufaj temu repozytorium')}</Button>}>
        {tr('Tryb tylko do odczytu: historia działa, a zmiany, fetch, pull, push i commit są wyłączone, dopóki nie zaufasz repozytorium.')}
      </Callout>
    );
  }
  return (
    <div className="git-callout" role="alert">
      <Callout
        tone="warning" title={tr('To repozytorium ma w konfiguracji programy, które git może uruchomić')}
        actions={<>
          <Button variant="primary" size="sm" disabled={disabled} onClick={onTrust}>{tr('Zaufaj temu repozytorium')}</Button>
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
  const [listed, setListed] = useState<{ of: string; worktree?: string; error?: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [isSyncing, setSyncing] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [nonce, setNonce] = useState(0);
  /** The history of every branch, not only of the current one. */
  const [isAll, setAll] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const [historyLayout, setHistoryLayout] = useState(readHistoryLayout);
  const [changesLayout, setChangesLayout] = useState(readChangesLayout);
  const updateChangesLayout = (next: ChangesLayout) => { setChangesLayout(next); try { localStorage.setItem(CHANGES_KEY, JSON.stringify(next)); } catch { /* the choice just is not remembered */ } };
  const updateHistoryLayout = (next: HistoryLayout) => { setHistoryLayout(next); try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch { /* the layout just is not remembered */ } };
  const [readTrust, setReadTrust] = useState<{ of: string; info?: GitTrustInfo; error?: string } | null>(null);
  const [folded, setFolded] = useState(false);
  const [readOnlyHead, setReadOnlyHead] = useState<{ name: string | null; hash: string } | null>(null);
  const inView = useWorktreeInView();

  // The worktree to show: the one of the focused cell or of the chat on screen, else the project folder itself.
  // Folders are matched in main by canonical path (short names, links and letter case do not matter), the answer comes as flags.
  const placeKey = `${projectId}\n${projectPath}\n${inView ?? ''}`;
  const place = !inView ? {} : listed?.of === inView ? listed : recallPlace(placeKey);
  const isKnown = place !== undefined;
  /** The list has said it since this one came in view: what is only remembered may be the project folder by now, or not any more. */
  const isPlaceFresh = !inView || (listed?.of === inView && !listed.error);
  const worktree = place?.worktree;
  const opts = worktree ? { worktree } : {};
  const folder = `${projectId}\n${projectPath}\n${worktree ?? ''}`;
  const folderNow = useRef(folder);
  folderNow.current = folder;
  // Until this folder is read again the panel shows what it was the last time.
  const freshTrust = readTrust?.of === folder ? readTrust.info : undefined;
  const hasFreshTrust = useRef(!!freshTrust);
  hasFreshTrust.current = !!freshTrust;
  const trustError = readTrust?.of === folder ? readTrust.error : undefined;
  const trust = freshTrust ?? recallRepo(folder)?.trust ?? null;

  // Trust first: the status runs the repository's filters, so it is only asked for in a repository that is safe or trusted.
  const showTrust = useCallback((info: GitTrustInfo) => {
    // Nothing of a repository that is not trusted is shown from memory.
    if (info.state === 'untrusted') forgetRepo(folder); else rememberRepo(folder, { trust: info });
    if (folderNow.current === folder) setReadTrust({ of: folder, info });
  }, [folder]);
  const loadTrust = useCallback(async () => {
    const fail = (error: string): void => {
      // What was read since the folder came on screen stays; what is only remembered does not.
      if (folderNow.current !== folder || hasFreshTrust.current) return;
      forgetRepo(folder);
      setReadTrust({ of: folder, error });
    };
    try {
      const result = await window.mc.git.trust(projectId, worktree ? { worktree } : {});
      if (result.ok) showTrust(result.data);
      else fail(result.error);
    } catch (e) { fail(String(e)); }
  }, [projectId, worktree, folder, showTrust]);
  useEffect(() => {
    if (!isKnown) return;
    setReadTrust(null);
    void loadTrust();
    let timer: number | undefined;
    const onFocus = (): void => { window.clearTimeout(timer); timer = window.setTimeout(() => void loadTrust(), 300); };
    window.addEventListener('focus', onFocus);
    return () => { window.clearTimeout(timer); window.removeEventListener('focus', onFocus); };
  }, [loadTrust, isKnown]);

  const untrusted = trust?.state === 'untrusted';
  const repo = useGitRepo(projectId, worktree, folder, isKnown && !!freshTrust && !untrusted);
  const { status } = repo;
  /** The panel shows what it remembers: to look at, and nothing is written on the strength of it. */
  const isOld = !isPlaceFresh || !freshTrust || !repo.isFresh;
  const isOldNow = useRef(isOld);
  isOldNow.current = isOld;
  /** What is on screen: the project, and the folder of it that the panel shows. */
  const placeNow = useCallback((): string => `${activeProject(useStore.getState().s)?.id}\n${folderNow.current}`, []);
  const ownPlace = `${projectId}\n${folder}`;
  /** A menu or a question can stay open while the panel goes on to another folder: its answer was about this one, and does nothing then. */
  const isElsewhere = useCallback((asked: string = ownPlace): boolean => {
    if (placeNow() === asked) return false;
    toast(tr('Panel Git pokazuje już inny folder, więc nic więcej nie zrobiono.'), 'error');
    return true;
  }, [placeNow, ownPlace, tr]);
  // The configuration changed under an open panel (the status was refused): look at the trust again.
  useEffect(() => { if (repo.error?.code === 'untrusted') void loadTrust(); }, [repo.error, loadTrust]);

  useEffect(() => {
    if (!inView) return;
    let cancelled = false;
    // What the list said since this one came in view stays; what is only remembered does not.
    const failed = (error: string): void => { if (!cancelled) setListed((now) => (now?.of === inView && !now.error ? now : { of: inView, error })); };
    window.mc.git.worktrees(projectId, { prefer: inView }).then((r) => {
      if (!r.ok) { failed(r.error); return; }
      if (cancelled) return;
      const found = r.data.find((w) => w.preferred && w.allowed);
      const next = found && !found.isProject ? { worktree: found.path } : {};
      rememberPlace(placeKey, next);
      setListed({ of: inView, ...next });
    }, (e: unknown) => failed(String(e)));
    return () => { cancelled = true; };
  }, [projectId, inView, placeKey, nonce]);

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

  /** Runs one user-initiated operation: one at a time, with what it did (or git's own error) as a toast, then a refresh. Null when it failed. */
  const perform = useCallback(async (action: string, call: () => Promise<GitResult<GitOpResult>>, { isQuiet = false, isIndexOnly = false, isNextStep = false }: OperationOptions = {}): Promise<GitOpResult | null> => {
    if (busy || (!isNextStep && (isElsewhere() || isOldNow.current))) return null;
    setBusy(action);
    let done: GitOpResult | null = null;
    try {
      const result = await call();
      if (result.ok) { if (!isQuiet) toast(gitDoneText(tr, action, result.data)); done = result.data; }
      else gitErrorToast(result.error);
    } catch (e) {
      gitErrorToast(String(e));
    } finally {
      setBusy(null);
      repo.refresh(0);
      // The status looks at the trust by itself, and says when it is gone.
      if (!isIndexOnly || !done) { setNonce((n) => n + 1); void loadTrust(); }
      refreshGitBadges(projectId, 400);
    }
    return done;
  }, [busy, isElsewhere, tr, repo, loadTrust]);
  const run = useCallback(async (...args: Parameters<typeof perform>): Promise<boolean> => (await perform(...args)) !== null, [perform]);

  // "Publish to GitHub" (GitPublish.tsx): offered while the repository has no remote. The name is suggested from the project
  // folder even while a worktree is shown (its folder is "<project>-wt-<name>"; it shares the project's repository).
  const publish = useGitPublish({
    projectId, folder: projectPath, branch: status?.branch ?? null, opts, place: folder, isReady: !isOld,
    onChanged: () => { setNonce((n) => n + 1); repo.refresh(0); refreshGitBadges(projectId, 400); },
  });

  /** The explicit "trust this repository": a confirmation naming the keys, then the dedicated request (main scans again and stores it). */
  const grantTrust = async (asked: GitTrustInfo | null = trust) => {
    if (!asked) return;
    const keys = asked.keys.join(', ');
    const choice = await askChoice(
      tr('Zaufać temu repozytorium?'),
      tr('Git będzie mógł uruchamiać programy z konfiguracji tego repozytorium (hooki, filtry, polecenia) przy statusie, dodawaniu, commitach, fetch, pull i push. Repozytorium może też wskazać, jak git łączy się z serwerem, a wtedy ktoś po drodze może poznać Twoje dane logowania. Zaufaj tylko repozytoriom, których autorom ufasz. Zmiana tej konfiguracji ponownie zapyta o zgodę.\n\nKlucze: {keys}', { keys }),
      [{ label: tr('Zaufaj'), value: 'trust', primary: true }],
    );
    if (choice !== 'trust' || isElsewhere()) return;
    try {
      // The answer is about what the question named. That may be old: what the repository says now is asked about anew.
      const result = await window.mc.git.trustGrant(projectId, { requestId: newRequestId(), seen: asked.hash, ...opts });
      if (result.ok) { showTrust(result.data); setFolded(false); setNonce((n) => n + 1); return; }
      if (result.code !== 'untrusted') { gitErrorToast(result.error); return; }
      const now = await window.mc.git.trust(projectId, opts);
      if (!now.ok) { gitErrorToast(now.error); return; }
      showTrust(now.data);
      if (now.data.state === 'untrusted' && !isElsewhere()) await grantTrust(now.data);
    } catch (e) { gitErrorToast(String(e)); }
  };

  const refreshNow = async () => {
    setNonce((n) => n + 1);
    await Promise.all([repo.reload(), loadTrust()]);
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
  const historyProps = { collapsed: historyLayout.collapsed, height: historyLayout.height, onToggle: () => updateHistoryLayout({ ...historyLayout, collapsed: !historyLayout.collapsed }) };

  const hasLocalChanges = !!status?.files.some((f) => !f.untracked);

  const labels = { fetch: tr('Sprawdź nowości (fetch)'), pull: tr('Pobierz (pull)'), push: tr('Wyślij (push)') };
  const fetchNow = (quiet = false) => perform(labels.fetch, () => window.mc.git.fetch(projectId, { requestId: newRequestId(), ...opts }), { isQuiet: quiet });
  /** `merge`: both sides have something new, so they are joined; without it git only moves the branch forward. */
  const pullNow = (merge = false, isNextStep = false) => perform(labels.pull, () => window.mc.git.pull(projectId, { requestId: newRequestId(), ...(merge ? { merge } : {}), ...opts }), { isNextStep });
  /** Push with a confirmation naming the target; `current` is the status it describes (the one on screen unless given), `merged`: a pull has just joined both sides. */
  const pushNow = async (current: GitStatus | null = status, merged = false, isNextStep = false) => {
    const push = current?.push;
    if (!current || !push) { toast(tr('Brak zdalnego repozytorium, do którego można wypchnąć tę gałąź.'), 'error'); return; }
    const { title, body } = pushQuestion(tr, current, push, merged);
    // The last step of what was started here, asked while the panel shows another folder: it names its own, and the answer is good
    // as long as that is what is on screen.
    const asked = placeNow();
    const lines = [body, programsNote, asked === ownPlace ? null : worktree ?? projectPath].filter(Boolean);
    const choice = await askChoice(title, lines.join('\n'), [{ label: tr('Wyślij'), value: 'push', primary: true }]);
    if (choice !== 'push' || isElsewhere(asked)) return;
    void run(labels.push, () => window.mc.git.push(projectId, { requestId: newRequestId(), remote: push.remote, branch: push.branch, urlId: push.urlId, ...opts }), { isNextStep });
  };
  /** After a commit or a pull: the question counts the commits of a fresh status (the one on screen is from before it). */
  const pushFresh = async (merged = false) => {
    const fresh = await window.mc.git.status(projectId, opts).catch(() => null);
    await pushNow(fresh?.ok ? fresh.data : status, merged, true);
  };
  /**
   * The one button. It asks the server first: what is on screen may be old, and a push without the commits of somebody else is
   * refused each time (which tells git nothing new, so the next press would end the same way).
   */
  const syncNow = async () => {
    setSyncing(true);
    try {
      const news = await fetchNow(true);
      if (!news) return;
      const fresh = await window.mc.git.status(projectId, opts);
      if (!fresh.ok) { gitErrorToast(fresh.error); return; }
      const now = fresh.data;
      const steps = syncPlan(now);
      if (steps.includes('look')) { toast(gitDoneText(tr, labels.fetch, news)); return; }
      const isPush = steps.includes('push');
      if (!steps.includes('pull')) { await pushNow(now, false, true); return; }
      const pulled = await pullNow(isPush && now.ahead > 0, true);
      if (pulled && isPush) await pushFresh(pulled.summary?.kind === 'pulled' && pulled.summary.merged === true);
    } catch (e) {
      gitErrorToast(String(e));
    } finally { setSyncing(false); }
  };

  const switchBranch = async (branch: GitBranch) => {
    if (hasLocalChanges) { toast(tr('Masz niezatwierdzone zmiany. Zatwierdź je lub odłóż, zanim zmienisz gałąź.'), 'error'); return; }
    // The click was the answer, except where a switch runs programs of the repository.
    if (programsNote && await askChoice(tr('Przełączyć na gałąź „{branch}”?', { branch: branch.name }), programsNote, [{ label: tr('Przełącz'), value: 'go', primary: true }]) !== 'go') return;
    void run(tr('Gałąź'), () => window.mc.git.checkout(projectId, { requestId: newRequestId(), branch: branch.name, ...(branch.remote ? { remote: true } : {}), ...opts }));
  };

  const openBranches = async (button: HTMLElement) => {
    const result = await window.mc.git.branches(projectId, opts);
    if (!result.ok) { gitErrorToast(result.error); return; }
    const local = result.data.filter((b) => !b.remote).slice(0, 60);
    const remote = result.data.filter((b) => b.remote).slice(0, 40);
    openMenuAt(button, [
      { header: tr('Gałęzie') },
      ...local.map((b) => ({ id: `local-${b.name}`, label: b.name, shortcut: b.current ? tr('bieżąca') : b.track || undefined, disabled: b.current || !canWrite || isOld, onSelect: () => void switchBranch(b) })),
      ...(remote.length ? [{ separator: true as const }, { header: tr('Zdalne') }, ...remote.map((b) => ({ id: `remote-${b.name}`, label: b.name, disabled: !canWrite || isOld, onSelect: () => void switchBranch(b) }))] : []),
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

  const refreshItem: MenuItem = { id: 'refresh', label: tr('Odśwież'), icon: 'refresh', onSelect: () => void refreshNow() };
  const allItem: MenuItem = { id: 'all-branches', label: tr('Pokaż commity wszystkich gałęzi'), checked: isAll, onSelect: () => setAll(!isAll) };

  /** The "..." of the panel: the single commands, how the changes are shown, and what is needed once in a while. */
  const moreItems = (now: GitStatus): MenuItem[] => {
    const idle = !busy && !isOld && !isSyncing && canWrite;
    const look = (change: Partial<ChangesLayout>) => updateChangesLayout({ ...changesLayout, ...change });
    return [
      { id: 'pull', label: labels.pull, icon: 'download', disabled: !idle || !now.upstream, onSelect: () => void pullNow() },
      { id: 'push', label: labels.push, icon: 'upload', disabled: !idle || !now.push || (!now.ahead && !now.push.setUpstream), onSelect: () => void pushNow() },
      { id: 'fetch', label: labels.fetch, icon: 'fetch', disabled: !idle, onSelect: () => void fetchNow() },
      ...publish.menu({ hasRemote: now.hasRemote, initial: now.initial, branch: now.branch, idle }),
      { id: 'clone', label: tr('Klonuj repozytorium…'), icon: 'folder', testId: 'git-menu-clone', onSelect: () => setCloning(true) },
      { separator: true },
      { id: 'view', label: tr('Widok zmian'), submenu: [
        { id: 'view-list', label: tr('Lista'), checked: changesLayout.view === 'list', onSelect: () => look({ view: 'list' }) },
        { id: 'view-tree', label: tr('Drzewo'), checked: changesLayout.view === 'tree', onSelect: () => look({ view: 'tree' }) },
        { separator: true },
        { id: 'sort-name', label: tr('Według nazwy'), checked: changesLayout.sort === 'name', onSelect: () => look({ sort: 'name' }) },
        { id: 'sort-path', label: tr('Według ścieżki'), checked: changesLayout.sort === 'path', onSelect: () => look({ sort: 'path' }) },
        { id: 'sort-status', label: tr('Według statusu'), checked: changesLayout.sort === 'status', onSelect: () => look({ sort: 'status' }) },
      ] },
      allItem,
      { separator: true },
      refreshItem,
    ];
  };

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
          <MoreButton testId="git-more" label={tr('Więcej akcji Git')} items={[allItem, refreshItem]} />
        </div>
        <TrustBanner keys={trust.keys} disabled={!isPlaceFresh} folded={folded} onFold={() => setFolded(true)} onTrust={() => void grantTrust()} />
        <GitHistory key={folder} projectId={projectId} folder={folder} historyKey={`ro:${readOnlyHead?.name ?? ''}:${readOnlyHead?.hash ?? ''}`} initial={false} opts={opts} nonce={nonce} all={isAll} />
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
  const historyKey = `${status.branch ?? ''}:${status.head}:${status.upstream ?? ''}:${status.ahead}:${status.behind}`;
  // No remote and nothing to commit: "Publish to GitHub" takes the Commit button's place under the message box (VS Code's "Publish Branch").
  const publishFirst = canWrite && status.hasRemote === false && !status.initial && !!status.branch && !status.files.length;
  const commitSlot = publishFirst ? <GitPublishButton disabled={!!busy || isOld} onClick={publish.open} /> : undefined;

  const syncs = syncText(tr, status);
  const syncTitle = syncs ? `${tr('Synchronizuj')}: ${syncs}` : tr('Synchronizuj');

  return (
    <div data-testid="git-panel" className="sidebar-content git-panel" ref={panel}>
      <div data-testid="git-bar" className="git-bar" ref={keepSyncWord}>
        <Button variant="ghost" size="sm" icon="branch" iconRight="chevron-down" className="git-branch" onClick={(e) => void openBranches(e.currentTarget)} title={status.upstream ? `${tr('Zmień gałąź')}\n${tr('Śledzi: {upstream}', { upstream: status.upstream })}` : tr('Zmień gałąź')} aria-haspopup="menu">{branchLabel}</Button>
        {canWrite && status.hasRemote !== false && (
          <Button variant="ghost" size="sm" icon="sync" testId="git-sync" className="git-sync" loading={isSyncing || Object.values(labels).includes(busy ?? '')} disabled={!!busy || isOld} onClick={() => void syncNow()} aria-label={syncTitle} title={syncTitle}>
            <span className="git-sync-word">{tr('Synchronizuj')}</span>
            {status.behind > 0 && <span className="git-sync-count">{'\u2193'}{status.behind}</span>}
            {status.ahead > 0 && <span className="git-sync-count">{'\u2191'}{status.ahead}</span>}
          </Button>
        )}
        <MoreButton testId="git-more" label={tr('Więcej akcji Git')} items={moreItems(status)} />
      </div>
      {repo.error && <Callout tone="danger" className="git-callout">{errorText(repo.error.message)}</Callout>}
      {status.parent && <Callout tone="warning" className="git-callout">{tr('Repozytorium nadrzędne: ten projekt jest podfolderem większego repozytorium ({root}). Zmiany w nim są wyłączone.', { root: status.root })}</Callout>}
      {publish.notice}
      <GitChanges
        key={folder} view={changesLayout.view} sort={changesLayout.sort} projectId={projectId} status={status} busy={!!busy || isOld || isSyncing} writable={canWrite} programsNote={programsNote}
        opts={opts} run={run} onOpen={openDiff} onMenu={fileMenu} editPath={editPath}
        onPush={status.push ? pushFresh : undefined} commitSlot={commitSlot}
      />
      {publish.dialog}
      {cloning && <GitCloneDialog target={{ kind: 'new' }} onClose={() => setCloning(false)} />}
      <div className="git-splitter" role="separator" aria-orientation="horizontal" aria-label={tr('Zmień wysokość historii')} tabIndex={0} onPointerDown={startResize} onKeyDown={resizeKey} />
      <GitHistory key={`history:${folder}`} projectId={projectId} folder={folder} historyKey={historyKey} initial={status.initial} opts={opts} nonce={nonce} all={isAll} {...historyProps} />
    </div>
  );
}

/** What the name of the branch keeps before the word of the button beside it goes (px, about ten letters). */
const BRANCH_MIN = 72;

/** The ref of the row: the word of its button shows wherever it fits (the branch and the language decide that, not a width of the panel). */
function keepSyncWord(bar: HTMLDivElement | null): (() => void) | undefined {
  const branch = bar?.querySelector('.git-branch');
  const name = branch?.querySelector('.ui-button__label');
  if (!bar || !branch || !name) return undefined;
  const fit = (): void => {
    bar.classList.remove('is-tight');
    bar.classList.toggle('is-tight', name.clientWidth < Math.min(name.scrollWidth, BRANCH_MIN));
  };
  fit();
  const observer = new ResizeObserver(fit);
  observer.observe(bar);
  // Another branch, or the button that comes and goes.
  observer.observe(branch);
  return () => observer.disconnect();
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
/** The look of the changes. Up to 1.2.8 their section could be folded away (`collapsed`); they always show now. */
interface ChangesLayout { view: ChangesView; sort: ChangesSort }
function readChangesLayout(): ChangesLayout {
  try {
    const value = JSON.parse(localStorage.getItem(CHANGES_KEY) ?? 'null') as Partial<ChangesLayout> | null;
    return {
      view: value?.view === 'tree' ? 'tree' : 'list',
      sort: value?.sort === 'name' || value?.sort === 'status' ? value.sort : 'path',
    };
  } catch { return { view: 'list', sort: 'path' }; }
}
