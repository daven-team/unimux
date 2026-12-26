// The SFTP tab: this computer on the left, the server on the right (the list of hosts until one is connected; its login questions
// appear there), the transfers in the foot. Where both have no room, one side shows at a time with a switch in its head. One
// session at a time (src/renderer/src/sftp.ts).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { planRemoteMove, safeEntryName, sftpErrorText, validRemoteName, posixBasename, posixJoin, posixParent, type SftpErrorCode, type TransferRequest } from '../../../../shared/sftp';
import {
  deleteCountText, deleteNames, DRIVES, dropRequest, isFolderLike, resolveDrop, SFTP_DRAG_MIME, transfersText, outsideFolder, localBasename, localCrumbs, localJoin, localParent, planLocalMove, rememberLocalPath, rememberRemotePath, remoteCrumbs,
  type PaneEntry, type SftpDragPayload,
} from '../../../../shared/sftpView';
import { needsHome, resolveLocalInput, resolveRemoteInput } from '../../../../shared/sftpPathInput';
import { paneMenu, type PaneAction, type PaneMenuInput } from '../../../../shared/sftpMenu';
import { displayCombo, parseDefault } from '../../../../shared/shortcuts';
import { sshErrorText, userAtEndpoint } from '../../../../shared/ssh';
import { useI18n } from '../../i18n';
import { askChoice, askText, getS, toast, update, useStore } from '../../store';
import { sshContext } from '../../ssh';
import { useSshStore } from '../../sshStore';
import { connectSftp, disconnectSftp, enqueueTransfer, openHostPicker, pathFlavor } from '../../sftp';
import { useSftpStore } from '../../sftpStore';
import type { MenuItem } from '../../ui/types';
import { cx } from '../../ui/cx';
import { Badge, Button, SegmentedControl, Spinner } from '../../ui';
import { AuthPrompt } from '../ssh/AuthPrompt';
import { HostKeyPrompt } from '../ssh/HostKeyPrompt';
import { sftpPromptReply } from '../ssh/promptReply';
import { endSftpDrag, FilePane, sftpDrag, type PaneOwnActions } from './FilePane';
import { HostPicker } from './HostPicker';
import { PermissionsDialog } from './PermissionsDialog';
import { TransferPanel } from './TransferPanel';
import { useFolder, type Listing } from './useFolder';
import type { PathInput, PathSubmit } from './PathBar';
import '../ssh/ssh.css';
import './sftp.css';
import { isFileLike } from '../../../../shared/editorSource';
import { openLocalEntry, openRemoteEntry } from '../../remoteOpen';
import { followMoves, markDeleted } from '../../files';

/** Sessions whose start folder a mounted view already showed (kept across remounts of the view). */
const shownSessions = new Set<string>();

/** Narrower than this (px), one side shows at a time. */
const BOTH_SIDES = 640;
type Side = 'local' | 'remote';

export function SftpView() {
  const { tr } = useI18n();
  const flavor = pathFlavor();
  const hosts = useStore((st) => st.s.sshHosts);
  const sessionId = useSftpStore((st) => st.sessionId);
  const hostId = useSftpStore((st) => st.hostId);
  const session = useSftpStore((st) => st.session);
  const prompt = useSftpStore((st) => st.prompt);
  const pickerOpen = useSftpStore((st) => st.pickerOpen);
  const remoteGoto = useSftpStore((st) => st.remoteGoto);
  const serverSeq = useSftpStore((st) => st.serverSeq);
  const storage = useSshStore((st) => st.vault?.storage ?? 'unavailable');
  const host = hosts.find((h) => h.id === hostId);
  const connected = !!sessionId && session?.state === 'connected';
  const [front, setFront] = useState<Side>('remote');
  const [width, setWidth] = useState(0);
  const isSingle = width > 0 && width < BOTH_SIDES;
  const view = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = view.current;
    if (!el) return;
    // 0: the tab is at the back; it comes back as it was.
    const measure = () => { if (el.clientWidth) setWidth(el.clientWidth); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Files asked for from outside ("Pliki" of a host, a folder of a terminal) are on the server.
  useEffect(() => { setFront('remote'); }, [hostId, pickerOpen, remoteGoto, serverSeq]);
  const errorText = (code: SftpErrorCode) => { const t = sftpErrorText(code); return tr(t.key, t.params); };

  // ── local pane ──
  const [roots, setRoots] = useState<{ home: string; drives: string[] } | null>(null);
  const rootsRef = useRef(roots);
  rootsRef.current = roots;
  const listLocal = useCallback(async (path: string): Promise<Listing> => {
    if (path === DRIVES) {
      const drives = rootsRef.current?.drives ?? [];
      return { ok: true, path: DRIVES, truncated: false, entries: drives.map((d) => ({ name: d.replace(/\\$/, ''), path: d, kind: 'dir', size: 0, mtime: 0, permissions: '' })) };
    }
    const r = await window.mc.localFs.list(path);
    return r.ok ? { ok: true, path: r.value.path, entries: r.value.entries, truncated: r.value.truncated } : { ok: false, error: errorText(r.error), code: r.error };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tr]);
  const local = useFolder(listLocal, (p) => localParent(p, flavor), (p) => { if (p !== DRIVES) update((s) => ({ ...s, sftp: rememberLocalPath(s.sftp, p) })); });
  useEffect(() => {
    let live = true;
    void window.mc.localFs.roots().then(async (r) => {
      if (!live) return;
      setRoots(r);
      rootsRef.current = r;
      const saved = getS().sftp?.localPath;
      if (!(saved && await local.go(saved, { history: false }))) await local.go(r.home, { history: false });
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── remote pane ──
  const listRemote = useCallback(async (path: string): Promise<Listing> => {
    const id = useSftpStore.getState().sessionId;
    if (!id) return { ok: false, error: errorText('notConnected') };
    const r = await window.mc.sftp.list(id, path);
    return r.ok ? { ok: true, path: r.value.path, entries: r.value.entries, truncated: r.value.truncated } : { ok: false, error: errorText(r.error), code: r.error };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tr]);
  const remote = useFolder(listRemote, (p) => (p === '/' ? null : posixParent(p)), (p) => {
    const h = useSftpStore.getState().hostId;
    if (h) update((s) => ({ ...s, sftp: rememberRemotePath(s.sftp, h, p) }));
  });
  // A new session starts empty; once connected it shows its start folder.
  useEffect(() => { remote.reset(); }, [sessionId, remote.reset]);
  const startPath = connected ? session?.path ?? '/' : null;
  useEffect(() => {
    if (!startPath || !sessionId) return;
    const remembered = hostId ? getS().sftp?.remotePaths[hostId] : undefined;
    const seen = shownSessions.has(sessionId);
    shownSessions.add(sessionId);
    void (async () => {
      if (seen && remembered && remembered !== startPath && await remote.go(remembered, { history: false })) return;
      await remote.go(startPath, { history: false });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, startPath, remote.go]);
  useEffect(() => { if (remoteGoto && connected) void remote.go(remoteGoto.path); }, [remoteGoto, connected, remote.go]);

  // Finished transfers show up in the panes without a manual refresh.
  const transfers = useSftpStore((st) => st.transfers);
  const preparing = useSftpStore((st) => st.preparing);
  const transferRun = useSftpStore((st) => st.transferRun);
  const transfersOpen = useSftpStore((st) => st.transfersOpen);
  const failed = transfers.filter((i) => i.state === 'failed').length;
  const lastFailed = useRef(failed);
  useEffect(() => {
    if (failed > lastFailed.current) useSftpStore.setState({ transfersOpen: true });
    lastFailed.current = failed;
  }, [failed]);
  const done = transfers.filter((i) => i.state === 'done').length;
  const lastDone = useRef(done);
  useEffect(() => {
    if (done <= lastDone.current) { lastDone.current = done; return; }
    lastDone.current = done;
    const timer = setTimeout(() => { void local.refresh(); if (connected) void remote.refresh(); }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);

  // ── transfers ──
  const enqueue = (queue: string | null, req: TransferRequest) => enqueueTransfer(queue, req);
  const upload = (sources: string[], targetDir: string) => { if (sessionId && connected) void enqueue(sessionId, { direction: 'upload', sources, targetDir }); };
  const download = (sources: string[], targetDir: string) => { if (sessionId && targetDir !== DRIVES) void enqueue(sessionId, { direction: 'download', sources, targetDir }); };
  const onDropEntries = (payload: SftpDragPayload, onto: 'local' | 'remote', targetDir: string) => {
    const req = dropRequest(payload, onto, targetDir);
    if (!req || !sessionId) return;
    if (req.direction === 'upload') upload(req.sources, req.targetDir); else download(req.sources, req.targetDir);
  };

  // ── moves (0.9.9): a drag onto a folder of the same pane, or Cut and Paste ──
  /** Entries cut with Ctrl+X / "Wytnij" (one side at a time; a remote cut belongs to its session). */
  const [cut, setCut] = useState<{ side: 'local' | 'remote'; paths: string[]; sessionId: string | null } | null>(null);
  useEffect(() => { setCut((c) => (c?.side === 'remote' ? null : c)); }, [sessionId]);
  const cutOf = (side: 'local' | 'remote') => (cut && cut.side === side && (side === 'local' || cut.sessionId === sessionId) ? cut.paths : null);
  const localCut = useMemo(() => new Set(cutOf('local') ?? []), [cut]);
  const remoteCut = useMemo(() => new Set(cutOf('remote') ?? []), [cut, sessionId]);
  const moveEntries = (side: 'local' | 'remote', paths: string[], targetDir: string): boolean => {
    if (!paths.length || (side === 'local' && targetDir === DRIVES)) return false;
    const plan = side === 'remote' ? planRemoteMove(paths, targetDir) : planLocalMove(paths, targetDir, flavor);
    if (plan.problem) { toast(errorText(plan.problem), 'error'); return false; }
    if (!plan.sources.length) { toast(tr('Te elementy już są w tym folderze'), 'info'); return false; }
    if (side === 'remote') {
      if (!sessionId || !connected) return false;
      void enqueue(sessionId, { direction: 'move', sources: plan.sources, targetDir });
    } else void enqueue(null, { direction: 'local-move', sources: plan.sources, targetDir });
    return true;
  };
  const cutEntries = (side: 'local' | 'remote', sel: PaneEntry[]) => {
    if (!sel.length || (side === 'local' && local.folder.path === DRIVES)) return;
    setCut({ side, paths: sel.map((e) => e.path), sessionId: side === 'remote' ? sessionId : null });
    toast(tr('Wycięte: {count}', { count: sel.length }), 'info');
  };
  const paste = (side: 'local' | 'remote', targetDir: string | null) => {
    const paths = cutOf(side);
    if (!paths || targetDir === null) return;
    if (moveEntries(side, paths, targetDir)) setCut(null);
  };

  // ── permissions (0.9.9) ──
  const [perms, setPerms] = useState<PaneEntry[] | null>(null);

  // ── file operations ──
  const validName = (side: 'local' | 'remote', name: string) => (side === 'remote' ? validRemoteName(name) : safeEntryName(name, { windows: flavor === 'win32' }));
  const askName = async (side: 'local' | 'remote', title: string, value = ''): Promise<string | null> => {
    const name = (await askText(title, value))?.trim();
    if (!name || name === value) return null;
    if (!validName(side, name)) { toast(errorText('invalid'), 'error'); return null; }
    return name;
  };
  const localDir = local.folder.path;
  const remoteDir = remote.folder.path;

  const localNewFolder = async () => {
    if (!localDir || localDir === DRIVES) return;
    const name = await askName('local', tr('Nowy folder'));
    if (!name) return;
    const r = await window.mc.localFs.mkdir(localJoin(localDir, name, flavor));
    if (!r.ok) toast(errorText(r.error), 'error');
    await local.refresh();
  };
  const localRename = async (e: PaneEntry) => {
    if (!localDir || localDir === DRIVES) return;
    const name = await askName('local', tr('Zmień nazwę'), e.name);
    if (!name) return;
    const to = localJoin(localDir, name, flavor);
    const r = await window.mc.localFs.rename(e.path, to);
    if (!r.ok) toast(errorText(r.error), 'error');
    else followMoves({ kind: 'local' }, [{ from: e.path, to }]);
    await local.refresh();
  };
  const localDelete = async (sel: PaneEntry[]) => {
    if (!sel.length || localDir === DRIVES) return;
    const { shown, more } = deleteNames(sel.map((e) => e.name));
    const body = [...shown, ...(more ? [tr('i {count} innych', { count: more })] : [])].join('\n');
    const choice = await askChoice(tr('Przenieść do kosza ({count})?', { count: sel.length }), body, [{ label: tr('Przenieś do kosza'), value: 'yes', danger: true }]);
    if (choice !== 'yes') return;
    const r = await window.mc.localFs.trash(sel.map((e) => e.path));
    if (!r.ok) toast(errorText(r.error), 'error');
    else markDeleted({ kind: 'local' }, sel.map((e) => e.path));
    await local.refresh();
  };
  const remoteNewFolder = async () => {
    if (!sessionId || !remoteDir) return;
    const name = await askName('remote', tr('Nowy folder'));
    if (!name) return;
    const r = await window.mc.sftp.mkdir(sessionId, posixJoin(remoteDir, name));
    if (!r.ok) toast(errorText(r.error), 'error');
    await remote.refresh();
  };
  const remoteRename = async (e: PaneEntry) => {
    if (!sessionId || !remoteDir) return;
    const name = await askName('remote', tr('Zmień nazwę'), e.name);
    if (!name) return;
    const to = posixJoin(remoteDir, name);
    const r = await window.mc.sftp.rename(sessionId, e.path, to);
    if (!r.ok) toast(errorText(r.error), 'error');
    else if (hostId) followMoves({ kind: 'remote', hostId }, [{ from: e.path, to }]);
    await remote.refresh();
  };
  const remoteDelete = async (sel: PaneEntry[]) => {
    if (!sessionId || !sel.length) return;
    const paths = sel.map((e) => e.path);
    const count = await window.mc.sftp.deleteCount(sessionId, paths);
    if (!count.ok) { toast(errorText(count.error), 'error'); return; }
    const { shown, more } = deleteNames(sel.map((e) => e.name));
    const what = deleteCountText(count.value);
    const body = [...shown, ...(more ? [tr('i {count} innych', { count: more })] : []), '', tr(what.key, what.params), tr('Tej operacji nie można cofnąć.')].join('\n');
    const choice = await askChoice(tr('Usunąć z serwera ({count})?', { count: sel.length }), body, [{ label: tr('Usuń z serwera'), value: 'yes', danger: true }]);
    if (choice !== 'yes') return;
    const r = await window.mc.sftp.delete(sessionId, paths, count.value);
    if (!r.ok) toast(errorText(r.error), 'error');
    else if (hostId) markDeleted({ kind: 'remote', hostId }, paths);
    await remote.refresh();
  };

  // ── editor tabs (0.9.9): a file opens in a tab at the top ──
  const openRemote = (e: PaneEntry) => { if (hostId && connected && isFileLike(e)) void openRemoteEntry(hostId, e.path, e.kind === 'file' ? e.size : undefined); };
  const openLocal = (e: PaneEntry) => { if (isFileLike(e)) openLocalEntry(e.path); };

  const goLocal = (path: string) => void local.go(path);

  // ── typed paths (1.0.8): the path bar of a pane takes a path to go to ──
  /** The login folder of the session ("~" in the remote pane), asked once per session. */
  const remoteHome = useRef<{ sessionId: string; home: string } | null>(null);
  const homeOf = async (side: 'local' | 'remote'): Promise<string | null> => {
    if (side === 'local') return rootsRef.current?.home ?? null;
    if (!sessionId) return null;
    if (remoteHome.current?.sessionId === sessionId) return remoteHome.current.home;
    const r = await window.mc.sftp.realpath(sessionId, '.');
    if (!r.ok) return null;
    remoteHome.current = { sessionId, home: r.value };
    return r.value;
  };
  const resolveTyped = async (side: 'local' | 'remote', text: string): Promise<string | null> => {
    const home = needsHome(text) ? await homeOf(side) : null;
    return side === 'local' ? resolveLocalInput(text, localDir, home, flavor) : resolveRemoteInput(text, remoteDir, home);
  };
  /** A file (or a link to one) on the server: a typed path to it opens its folder. */
  const remoteIsFile = async (path: string): Promise<boolean> => {
    if (!sessionId) return false;
    const r = await window.mc.sftp.stat(sessionId, path);
    return r.ok && (r.value.kind === 'file' || (r.value.kind === 'symlink' && r.value.target === 'file'));
  };
  const submitPath = async (side: 'local' | 'remote', text: string): Promise<PathSubmit> => {
    if (side === 'remote' && !connected) return { ok: false, error: errorText('notConnected') };
    const nav = side === 'local' ? local : remote;
    const target = await resolveTyped(side, text);
    if (!target) return { ok: false, error: errorText('invalid') };
    const failed = (r: { error: string }): PathSubmit => ({ ok: false, error: r.error || errorText('failed') });
    const r = await nav.tryGo(target);
    if (r.ok || r.code === 'superseded') return { ok: true };
    const file = side === 'local' ? r.code === 'notADirectory' : r.code !== 'notConnected' && await remoteIsFile(target);
    if (!file) return failed(r);
    const parent = side === 'local' ? localParent(target, flavor) : posixParent(target);
    if (parent === null || parent === DRIVES) return failed(r);
    const there = await nav.tryGo(parent);
    if (!there.ok && there.code !== 'superseded') return failed(there);
    return { ok: true, select: side === 'local' ? localBasename(target, flavor) : posixBasename(target) };
  };
  const folderNames = async (side: 'local' | 'remote', dirText: string): Promise<string[] | null> => {
    const here = side === 'local' ? localDir : remoteDir;
    if (side === 'local' && !dirText && here === DRIVES) return (rootsRef.current?.drives ?? []).map((d) => d.replace(/\\$/, ''));
    const dir = dirText ? await resolveTyped(side, dirText) : here;
    if (!dir || dir === DRIVES) return null;
    if (side === 'local') {
      const r = await window.mc.localFs.list(dir);
      return r.ok ? r.value.entries.filter((e) => isFolderLike(e)).map((e) => e.name) : null;
    }
    if (!sessionId || !connected) return null;
    const r = await window.mc.sftp.list(sessionId, dir);
    return r.ok ? r.value.entries.filter((e) => isFolderLike(e)).map((e) => e.name) : null;
  };
  // The functions read the latest render through a ref, so the inputs stay the same objects (the bar's suggestions keep).
  const typed = useRef({ submitPath, folderNames });
  typed.current = { submitPath, folderNames };
  const localPathInput = useMemo<PathInput>(() => ({
    flavor, insensitive: flavor === 'win32' || window.mc.platform === 'darwin',
    submit: (text) => typed.current.submitPath('local', text), folders: (dir) => typed.current.folderNames('local', dir),
  }), [flavor]);
  const remotePathInput = useMemo<PathInput>(() => ({
    flavor: 'posix', insensitive: false,
    submit: (text) => typed.current.submitPath('remote', text), folders: (dir) => typed.current.folderNames('remote', dir),
  }), []);

  // ── menus: a right click on entries, on the empty list, and "..." (only what can run, see shared/sftpMenu.ts) ──
  const platform = window.mc.platform;
  const keyHint = (template: string): string | undefined => { const combo = parseDefault(template, platform); return combo ? displayCombo(combo, platform) : undefined; };
  const paneMenuItems = (side: 'local' | 'remote', place: PaneMenuInput['place'], sel: PaneEntry[], own?: PaneOwnActions): MenuItem[] => {
    const isLocal = side === 'local';
    const dir = isLocal ? localDir : remoteDir;
    const plan = paneMenu({
      side, place, selection: sel,
      live: isLocal || connected,
      writable: isLocal ? !!localDir && localDir !== DRIVES : connected && !!remoteDir,
      hasFolder: dir !== null && (isLocal || connected),
      canTransfer: isLocal ? connected && !!remoteDir : connected && !!localDir && localDir !== DRIVES,
      canPaste: !!cutOf(side),
      hasSession: !!sessionId,
      hasDrives: !!roots?.drives.length,
    });
    const reveal = tr(flavor === 'win32' ? 'Otwórz w Eksploratorze' : 'Pokaż w Finderze');
    const first = sel[0];
    const item = (action: Exclude<PaneAction, 'columns'>): MenuItem => {
      switch (action) {
        case 'open': return { id: action, label: tr('Otwórz'), shortcut: keyHint('Enter'), onSelect: () => {
          if (isFolderLike(first)) { if (isLocal) goLocal(first.path); else void remote.go(first.path); } else if (isLocal) openLocal(first); else openRemote(first);
        } };
        case 'transfer': return isLocal
          ? { id: action, label: tr('Wyślij na serwer'), onSelect: () => upload(sel.map((e) => e.path), remoteDir!) }
          : { id: action, label: tr('Pobierz'), onSelect: () => download(sel.map((e) => e.path), localDir!) };
        case 'rename': return { id: action, label: tr('Zmień nazwę'), shortcut: keyHint('F2'), onSelect: () => void (isLocal ? localRename(first) : remoteRename(first)) };
        case 'copyPath': return { id: action, label: tr('Kopiuj ścieżkę'), onSelect: () => window.mc.clipboardWrite(sel.map((e) => e.path).join('\n')) };
        case 'reveal': return { id: action, label: reveal, onSelect: () => void window.mc.localFs.reveal(first.path) };
        case 'cut': return { id: action, label: tr('Wytnij'), shortcut: keyHint('Mod+X'), onSelect: () => cutEntries(side, sel) };
        case 'pasteInto': return { id: action, label: tr('Wklej'), onSelect: () => paste(side, first.path) };
        case 'permissions': return { id: action, label: tr('Uprawnienia…'), onSelect: () => setPerms(sel) };
        case 'delete': return isLocal
          ? { id: action, label: tr('Przenieś do kosza'), danger: true, shortcut: keyHint('Delete'), onSelect: () => void localDelete(sel) }
          : { id: action, label: tr('Usuń'), danger: true, shortcut: keyHint('Delete'), onSelect: () => void remoteDelete(sel) };
        case 'newFolder': return { id: action, label: tr('Nowy folder'), onSelect: () => void (isLocal ? localNewFolder() : remoteNewFolder()) };
        case 'paste': return { id: action, label: tr('Wklej'), shortcut: keyHint('Mod+V'), onSelect: () => paste(side, dir) };
        case 'refresh': return { id: action, label: tr('Odśwież'), shortcut: keyHint('F5'), onSelect: () => void (isLocal ? local.refresh() : remote.refresh()) };
        case 'copyFolderPath': return { id: action, label: tr('Kopiuj ścieżkę'), onSelect: () => { if (dir) window.mc.clipboardWrite(dir); } };
        case 'revealFolder': return { id: action, label: reveal, onSelect: () => { if (localDir) void window.mc.localFs.reveal(localDir); } };
        case 'filter': return { id: action, label: tr('Filtruj'), onSelect: () => own?.filter() };
        case 'home': return { id: action, label: tr('Folder domowy'), onSelect: () => void homeOf(side).then((home) => { if (home) void (isLocal ? local : remote).go(home); }) };
        case 'drives': return { id: action, label: tr('Dyski'), submenu: [
          { id: 'all-drives', label: tr('Wszystkie dyski'), onSelect: () => goLocal(DRIVES) },
          { separator: true },
          ...(roots?.drives ?? []).map((d) => ({ id: d, label: d.replace(/\\$/, ''), onSelect: () => goLocal(d) })),
        ] };
        case 'changeHost': return { id: action, label: tr('Zmień host'), onSelect: openHostPicker };
        case 'disconnect': return { id: action, label: tr('Rozłącz'), onSelect: () => void disconnectSftp() };
      }
    };
    return plan.flatMap((a): MenuItem[] => {
      if (a === 'columns') return own ? [{ header: tr('Kolumny') }, ...own.columns] : [];
      return [a === 'sep' ? { separator: true } : item(a)];
    });
  };

  // ── the start of a head: whose files, or the switch between both sides ──
  const status = !session ? '' : session.state === 'connected' ? tr('połączono') : session.state === 'connecting' ? tr('łączenie…') : session.state === 'error' ? tr('błąd połączenia') : tr('rozłączono');
  const isPicking = pickerOpen || !session || (!sessionId && session.state !== 'error');
  const remoteName = !isPicking && host ? host.label : tr('Serwer');
  const remoteDot = !isPicking && host && <span data-testid="sftp-state" className={`sftp-dot ${session.state}`} role="img" aria-label={status} title={status} />;
  const sudoBadge = connected && !isPicking && session.sudo && <Badge tone="warning" testId="sftp-sudo-badge" title={`${tr('SFTP działa przez sudo')}. ${tr('Karty edytora otwierają pliki z uprawnieniami użytkownika SSH (bez sudo).')}`}>sudo</Badge>;
  /** The switch leaves with the side it stood on; the key that turned it goes on in the one that came. */
  const turned = useRef(false);
  useLayoutEffect(() => {
    if (!turned.current) return;
    turned.current = false;
    view.current?.querySelector<HTMLElement>('[data-testid="sftp-sides"] [aria-checked="true"]')?.focus();
  }, [front]);
  const dropLocalFiles = (paths: string[], dir: string) => {
    // Files dropped onto the folder they already live in would only conflict with themselves.
    const sources = outsideFolder(paths, dir, flavor);
    if (!sources.length) { toast(tr('Te pliki już są w tym folderze'), 'info'); return; }
    void enqueue(null, { direction: 'local-copy', sources, targetDir: dir });
  };
  const [overSide, setOverSide] = useState(false);
  /** The other word of the switch takes what a drop on that side would: entries of this one, files of the system. */
  const away: Side = front === 'local' ? 'remote' : 'local';
  const awayDir = away === 'local' ? (localDir === DRIVES ? null : localDir) : connected && !isPicking ? remoteDir : null;
  const takesDrop = (e: DragEvent): boolean => {
    if (awayDir === null || !(e.target as Element).closest(`[data-testid="sftp-side-${away}"]`)) return false;
    const types = Array.from(e.dataTransfer.types);
    return types.includes(SFTP_DRAG_MIME) ? sftpDrag()?.side === front : types.includes('Files');
  };
  const onSwitchOver = (e: DragEvent) => {
    const isTaken = takesDrop(e);
    if (overSide !== isTaken) setOverSide(isTaken);
    if (!isTaken) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onSwitchDrop = (e: DragEvent) => {
    setOverSide(false);
    if (!takesDrop(e) || awayDir === null) return;
    e.preventDefault();
    e.stopPropagation();
    const active = sftpDrag();
    endSftpDrag();
    const payload = resolveDrop(active, e.dataTransfer.getData(SFTP_DRAG_MIME), away);
    if (payload) { onDropEntries(payload, away, awayDir); return; }
    if (active) return;
    const files = Array.from(e.dataTransfer.files);
    void window.mc.pathsForFiles(files).then((all) => {
      const paths = all.filter(Boolean);
      if (!paths.length) return;
      if (away === 'local') dropLocalFiles(paths, awayDir); else upload(paths, awayDir);
    }, () => undefined);
  };
  const nameOf = (side: Side) => {
    if (isSingle) {
      // Both panes stay mounted: the switch stands only on the one that shows.
      return side === front && (
        <div className={cx('sftp-switch', overSide && 'over')} onDragOver={onSwitchOver} onDragLeave={() => setOverSide(false)} onDrop={onSwitchDrop}>
          <SegmentedControl testId="sftp-sides" ariaLabel="SFTP" value={front} onChange={(next: Side) => { turned.current = true; setFront(next); }}
            options={[{ value: 'local', label: tr('Ten komputer'), testId: 'sftp-side-local' }, { value: 'remote', label: remoteName, testId: 'sftp-side-remote' }]} />
          {remoteDot}{side === 'remote' && sudoBadge}
        </div>
      );
    }
    if (side === 'local') return <h2 className="sftp-title">{tr('Ten komputer')}</h2>;
    return (
      <h2 data-testid="sftp-host-name" className="sftp-title" title={!isPicking && host ? `${userAtEndpoint(host)} · ${status}` : undefined}>
        {remoteDot}<span className="sftp-title-name">{isPicking ? tr('Wybierz host') : remoteName}</span>{sudoBadge}
      </h2>
    );
  };

  // ── the remote pane without a listing ──
  const sessionError = session?.error ? sshErrorText(session.error, sshContext(session.hostId)) : null;
  const canLeavePicker = pickerOpen && !!sessionId;
  const closePicker = () => useSftpStore.setState({ pickerOpen: false });
  let remotePlaceholder: React.ReactNode = undefined;
  if (isPicking) {
    remotePlaceholder = <HostPicker hosts={hosts} currentHostId={connected ? hostId : null} onPick={(id) => void connectSftp(id)} onCancel={canLeavePicker ? closePicker : undefined} />;
  } else if (sessionId && prompt) {
    const respond = sftpPromptReply(sessionId);
    remotePlaceholder = (
      <div data-testid="sftp-prompt" className={`sftp-center sftp-prompt${prompt.kind === 'hostKey' && prompt.reason === 'changed' ? ' danger' : ''}`} role="group" aria-label={host?.label}>
        <div className="sftp-card">
          {prompt.kind === 'hostKey'
            ? <HostKeyPrompt key={prompt.id} cellId={sessionId} prompt={prompt} respond={respond} />
            : <AuthPrompt key={prompt.id} cellId={sessionId} prompt={prompt} storage={storage} respond={respond} />}
        </div>
      </div>
    );
  } else if (session.state === 'connecting') {
    remotePlaceholder = (
      <div className="sftp-center sftp-connecting" role="status">
        <Spinner size={20} />
        <p>{tr('Łączenie z {host}…', { host: host?.label ?? '' })}</p>
        <Button size="sm" onClick={() => void disconnectSftp()}>{tr('Anuluj')}</Button>
      </div>
    );
  } else if (session.state !== 'connected') {
    remotePlaceholder = (
      <div data-testid="sftp-ended" className="sftp-center sftp-ended" role="status">
        <h3>{session.state === 'error' ? tr('Nie udało się połączyć') : tr('Rozłączono')}</h3>
        {sessionError && <p data-testid="sftp-error" className="sftp-error">{tr(sessionError.key, sessionError.params)}</p>}
        <div className="ssh-actions">
          {host && <Button variant="primary" onClick={() => void connectSftp(host.id)}>{tr('Połącz ponownie')}</Button>}
          <Button onClick={openHostPicker}>{tr('Wybierz host')}</Button>
        </div>
      </div>
    );
  }

  const localCrumbList = useMemo(() => (localDir === null ? [] : localCrumbs(localDir, flavor)), [localDir, flavor]);
  const remoteCrumbList = useMemo(() => (remoteDir === null ? [] : remoteCrumbs(remoteDir)), [remoteDir]);
  // ── sending by a button and the transfers in the foot ──
  const sendOf = (side: Side) => {
    if (!isSingle || !connected) return undefined;
    // The folder it goes into is on the side that is not in view: the button names it.
    if (side === 'local') return remoteDir && localDir !== DRIVES ? { label: tr('Wyślij na serwer'), hint: tr('Wyślij do {folder}', { folder: remoteDir }), icon: 'upload' as const, run: (sel: PaneEntry[]) => upload(sel.map((e) => e.path), remoteDir) } : undefined;
    return localDir && localDir !== DRIVES ? { label: tr('Pobierz'), hint: tr('Pobierz do {folder}', { folder: localDir }), icon: 'download' as const, run: (sel: PaneEntry[]) => download(sel.map((e) => e.path), localDir) } : undefined;
  };
  const line = transfersText(transfers, transferRun, preparing.length, flavor);
  const lineText = line ? tr(line.key, line.params) : '';
  // A screen reader hears of the transfers when they start, when they end and when one fails, not with every file.
  const [said, setSaid] = useState('');
  const heard = useRef({ state: line?.state, failed });
  useEffect(() => {
    const before = heard.current;
    heard.current = { state: line?.state, failed };
    if (failed > before.failed) setSaid(tr('Nieudane: {count}', { count: transfers.filter((i) => i.state === 'failed' && transferRun.has(i.id)).length }));
    else if (line?.state !== before.state) setSaid(lineText);
  }, [line?.state, failed]); // eslint-disable-line react-hooks/exhaustive-deps
  const transfersButton = line && (
    <Button variant="ghost" size="sm" testId="sftp-transfers-toggle" className={cx('sftp-transfers-toggle', line.state)} aria-expanded={transfersOpen} iconRight="chevron-down"
      onClick={() => useSftpStore.setState({ transfersOpen: !transfersOpen })}>{lineText}</Button>
  );
  const footSide: Side = isSingle ? front : remotePlaceholder ? 'local' : 'remote';
  return (
    <div ref={view} data-testid="sftp-view" className="sftp-view">
      <div className={cx('sftp-panes', isSingle && 'single')}>
        <FilePane side="local" label={tr('Ten komputer')} name={nameOf('local')} isAway={isSingle && front !== 'local'} send={sendOf('local')} footEnd={footSide === 'local' ? transfersButton : undefined} folder={local.folder} crumbs={localCrumbList} pathInput={localPathInput}
          onOpen={goLocal} onOpenFile={openLocal} onBack={local.back} onForward={local.forward} onUp={local.up}
          menu={(place, sel, own) => paneMenuItems('local', place, sel, own)}
          onDelete={(sel) => void localDelete(sel)} onRename={(e) => void localRename(e)}
          onDropEntries={(payload, dir) => onDropEntries(payload, 'local', dir)}
          onMoveEntries={(paths, dir) => void moveEntries('local', paths, dir)}
          onRefresh={() => void local.refresh()} onCut={(sel) => cutEntries('local', sel)} onPaste={() => paste('local', localDir)} cutPaths={localCut}
          onDropFiles={dropLocalFiles}
          dropDisabled={localDir === DRIVES} />
        <FilePane side="remote" label={tr('Pliki na serwerze')} name={nameOf('remote')} isAway={isSingle && front !== 'remote'} send={sendOf('remote')} footEnd={footSide === 'remote' ? transfersButton : undefined}
          headEnd={canLeavePicker ? <Button size="sm" onClick={closePicker}>{tr('Anuluj')}</Button> : undefined} folder={remote.folder} crumbs={remoteCrumbList} pathInput={remotePathInput}
          onOpen={(p) => void remote.go(p)} onOpenFile={openRemote} onBack={remote.back} onForward={remote.forward} onUp={remote.up}
          menu={(place, sel, own) => paneMenuItems('remote', place, sel, own)}
          onDelete={(sel) => void remoteDelete(sel)} onRename={(e) => void remoteRename(e)}
          onDropEntries={(payload, dir) => onDropEntries(payload, 'remote', dir)}
          onDropFiles={(paths, dir) => upload(paths, dir)}
          onMoveEntries={(paths, dir) => void moveEntries('remote', paths, dir)}
          onRefresh={() => { if (connected) void remote.refresh(); }} onCut={(sel) => { if (connected) cutEntries('remote', sel); }} onPaste={() => paste('remote', remoteDir)} cutPaths={remoteCut}
          dropDisabled={!connected || !!remotePlaceholder} placeholder={remotePlaceholder} />
      </div>
      <span data-testid="sftp-transfers-said" className="sr-only" role="status">{said}</span>
      <TransferPanel />
      {perms && sessionId && connected && (
        <PermissionsDialog sessionId={sessionId} entries={perms} sudo={session?.sudo === true} onClose={(changed) => { setPerms(null); if (changed) void remote.refresh(); }} />
      )}
    </div>
  );
}
