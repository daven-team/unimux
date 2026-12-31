import { adoptSystemLanguage, chosenLanguage, loadLanguage, tr, useI18n } from './i18n';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { normalizePanelWidth, RAIL_WIDTH, WORK_MIN, type Panel } from '../../shared/panels';
import { activeProject, findCell, getProfile, updateCell } from '../../shared/state';
import { cellOwners, ownsCell } from '../../shared/detached';
import { ptyHostRestartToast } from '../../shared/ssh';
import type { McpInfo } from '../../shared/automation';
import { initQuitGuard } from './closeGuard';
import { followDetachedStatuses, initDetachFollow } from './detach';
import { initPromptQueue } from './promptQueue';
import { noteThreadOnDesk } from './agent/threadIndex';
import { initAgentPrompt } from './agentPrompt';
import { followCells, knownStatuses } from './statusFollow';
import { initWaitTracking, revealCell } from './waiting';
import { trackUsedCells } from './previousCell';
import { initTurnTracking } from './turnTimer';
import { initOpenFromOs } from './openFromOs';
import { initNotices, showNotices } from './notices';
import { tellOfToolless } from './toolless';
import { initMcpApp } from './mcpApp';
import { initMcpDialogs } from './mcpDialogs';
import { initBackgroundLoader } from './backgroundLoader';
import { applyCliStatus, flushPendingSaves, ensureStarted, focusAtStart, recheckBlockedClis, refreshSessionTitles, resetStarted, releaseCellTerminal, setAliveAtStart, takeOverRunning } from './actions';
import { CommandPalette } from './components/CommandPalette';
import { ContextMenuHost } from './ui/ContextMenu';
import { ErrorBoundary, PanelFallback, WindowFallback } from './components/ErrorBoundary';
import { reportError } from './errorReport';
import { useFeature } from './features';
import { GridView } from './components/GridView';
import { LanguageSetup } from './components/LanguageSetup';
import { LazyScreen } from './components/LazyScreen';
import { Modals } from './components/Modals';
import { Sidebar } from './components/Sidebar';
import { StatusBar } from './components/StatusBar';
import { TitleBar, WorkspaceTabs } from './components/TitleBar';
import { useShortcuts } from './shortcuts';
import { useAppliedAppearance } from './appearanceHooks';
import { TabSwitcher } from './components/TabSwitcher';
import { getS, getUi, setUi, toast, update, useStore } from './store';
import { followUnsavedState } from './notSaved';
import { followFontSize } from './terminals/fontSize';
import { terminals } from './terminals/TerminalManager';
import { isPermissionAnswer } from '../../shared/permissionAction';
import { adjacentGridCells } from '../../shared/webglPool';
// Rarely used screens load on demand: the editor alone (CodeMirror, language packs, Markdown preview) is about a third of the bundle.
const loadFileEditor = () => import('./components/FileEditor').then((m) => ({ default: m.FileEditor }));
const loadRedisTab = () => import('./components/redis/RedisTabView').then((m) => ({ default: m.RedisTabView }));
const loadSftpView = () => import('./components/sftp/SftpView').then((m) => ({ default: m.SftpView }));
const loadDbTab = () => import('./components/db/DbTabView').then((m) => ({ default: m.DbTabView }));
const loadNoteTab = () => import('./components/NoteTabView').then((m) => ({ default: m.NoteTabView }));
import { useFileStore, watchFilesOnDisk } from './files';
import { cancelReconnectAtStart, initSsh, markReconnectAtStart } from './ssh';
import { initSftp } from './sftp';
import { useSftpStore } from './sftpStore';
import { initRedis } from './redis/redisClient';
import { initDbTabs } from './db/tabs';
import { useSshStore } from './sshStore';
import { focusSplitSide, initSplitView, useShownFileId, useSplitStore } from './splitView';
import { clampSplitRatio } from '../../shared/splitView';
import { SplitDivider } from './components/SplitDivider';
import { FileDropZone } from './components/FileDropZone';
import { McpAppDialog } from './components/McpAppDialog';
import { ConsentDialogHost } from './dashboard/ConsentDialogHost';
import { initConsentQueue } from './dashboard/consentQueue';
import { isWindowShown, onWindowShown, whenFirstShown } from './windowShown';
import { useAppMode } from './shell/appModeActions';
import { useRailView } from './shell/railView';
import { frameNow, makeSplitRoom, subscribeFrame, useFrame, useRightPanel } from './shell/rightPanelStore';
import { RightPanel } from './shell/RightPanel';
import { ToolStrip } from './shell/ToolStrip';
import { showNewsOnce } from './components/news/newsSeen';
import { FormHost } from './shell/FormHost';
import { RailViewHost } from './shell/RailViewHost';
import { AgentWorkspace } from './shell/AgentWorkspace';
import { noteStart } from './shell/firstStart';
import { openingDone, uncoverApp } from './shell/opening';
import { AgentEditorHost } from './catalog/agentEditorHost';
import { initProviderLimits } from './shell/extraLimits';
import { followIsland } from './shell/islandSwitch';
import { showLimits } from './shell/usageActions';
import { SIDEBAR_PANELS } from './panelRegistry';
import { SettingsScreen } from './settings/SettingsScreen';
import './shell/shell.css';

let booted = false;
/** Asked once per renderer (main answers true only to the first renderer load of the app run); a retried boot reuses it. */
let appStartClaim: Promise<boolean> | undefined;
/** The listeners registered before the first state arrives; a retried boot must not add them twice. */
let listening = false;

/** Starts the window; a failure before the state arrived can be retried (the window would stay blank otherwise). */
async function boot(): Promise<void> {
  if (booted) return;
  booted = true;
  try {
    await bootSteps();
  } catch (error) {
    reportError('boot', error);
    // Before the state arrived the window is blank: the user may try again. Afterwards the app runs; the error is only logged.
    if (useStore.getState().ready) return;
    booted = false;
    throw error;
  }
}

async function bootSteps(): Promise<void> {
  if (!listening) { listening = true; listenEarly(); }
  // Listening first: the startup scan may finish before the first answer arrives.
  const [snapshot, alive, mcpInfo, cliStatus] = await Promise.all([
    window.mc.loadSnapshot(), window.mc.aliveCells(), window.mc.getMcpInfo(), window.mc.cliStatus().catch(() => ({})),
  ]);
  setAliveAtStart(alive);
  appStartClaim ??= window.mc.claimAppStart().catch(() => false);
  // Before the state reaches the store, so no cell view can mount before its app-start mark (Łącz ponownie po uruchomieniu).
  const isAppStart = await appStartClaim;
  if (isAppStart) markReconnectAtStart(snapshot.state);
  // The translations of the chosen language load before the first real render: no untranslated texts at start.
  await loadLanguage(snapshot.state.settings.language ?? chosenLanguage()).catch((error) => reportError('boot', error));
  const owners = cellOwners(snapshot.state);
  setUi({ cliStatus, ...await knownStatuses(alive, (id) => ownsCell(owners, null, id)) });
  useStore.getState().init(snapshot);
  bootStep(() => focusAtStart(isAppStart));
  noteStart();
  adoptSystemLanguage();
  // At once: agents may work already (a reload), and a quit asks only when the window said so.
  bootStep(initQuitGuard);
  followScrollback();
  // The agents of the grids that are not on screen are followed again too.
  bootStep(takeOverRunning);
  await bootRest(mcpInfo);
  window.mc.startupMark?.('renderer-boot');
}

/** The size of the scrollback applies to every terminal, the open ones included, and so does the size of the text. */
function followScrollback(): void {
  terminals.setScrollback(getS().settings.scrollbackLines);
  terminals.setCopyOnSelect(getS().settings.copyOnSelect !== false);
  if (scrollbackFollowed) return;
  scrollbackFollowed = true;
  followFontSize();
  useStore.subscribe((st, prev) => {
    if (st.s.settings.scrollbackLines !== prev.s.settings.scrollbackLines) terminals.setScrollback(st.s.settings.scrollbackLines);
    if (st.s.settings.copyOnSelect !== prev.s.settings.copyOnSelect) terminals.setCopyOnSelect(st.s.settings.copyOnSelect !== false);
  });
}
let scrollbackFollowed = false;

function listenEarly(): void {
  initNotices();
  followCells((cellId) => {
    // A turn finished: the agent may have (re)titled the conversation.
    const found = findCell(getS(), cellId);
    if (found && !found.cell.name) refreshSessionTitles(found.project.path, 3000);
  });
  // A Codex turn end the tracker committed (notify followed by quiet) names the thread the cell is really on.
  terminals.onCodexBind((cellId, thread) => {
    const found = findCell(getS(), cellId);
    if (!found || getProfile(getS(), found.cell.profileId).cli !== 'codex') return;
    const current = found.cell.session;
    // Never downgrade: the same thread stays as it is unless this report confirms it.
    if (current?.cli === 'codex' && current.id.toLowerCase() === thread.id && (current.confirmed || !thread.confirmed)) return;
    update((s) => updateCell(s, cellId, { session: { cli: 'codex', id: thread.id, confirmed: thread.confirmed } }));
  });
  followDetachedStatuses();
  terminals.setWindowsBuild(window.mc.windowsBuild);
  window.mc.on('state:changed', (change) => useStore.getState().applyChange(change));
  followUnsavedState(tr);
  // A cell that disappears from the state (closed by main, MCP, a resync) loses its terminal, whichever way the state arrived.
  useStore.subscribe((st, prev) => {
    if (st.s.projects === prev.s.projects) return;
    const alive = new Set(st.s.projects.flatMap((p) => p.tabs.flatMap((t) => t.cells.map((c) => c.id))));
    for (const p of prev.s.projects) for (const t of p.tabs) for (const c of t.cells) if (!alive.has(c.id)) { releaseCellTerminal(c.id); useSshStore.getState().forgetCell(c.id); }
  });
  // Debounced edits (the font size of a wheel gesture) are sent before the window goes away or is reloaded.
  window.mc.on('app:before-quit', flushPendingSaves);
  window.addEventListener('beforeunload', flushPendingSaves);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushPendingSaves(); });
  onWindowShown((shown) => { if (!shown) flushPendingSaves(); });
  window.mc.on('automation:start-cells', (ids) => ids.forEach((id) => ensureStarted(id)));
  window.mc.on('cli:changed', applyCliStatus);
  // Before the start claim is asked: a Pty Host restart heard before bootRest registers its full handlers still stops the
  // app-start SSH reconnect (main also refuses the claim after a restart).
  window.mc.on('ptyhost:crashed', cancelReconnectAtStart);
  window.mc.on('ptyhost:fatal', cancelReconnectAtStart);
}

/** One step of the start after the state arrived: a failure is reported and the start goes on (the listeners after it still register). */
function bootStep(step: () => void): void {
  try { step(); } catch (error) { reportError('boot', error); }
}

/**
 * Marks the projects whose folder is not there. A folder on a drive that is away takes seconds to answer, so only what reads
 * the marks waits for this.
 */
async function checkFolders(): Promise<void> {
  const missing = (await Promise.all(getS().projects.map(async (p) => {
    // A project folder that cannot be checked counts as present (the cell reports a missing folder when it starts).
    const isThere = await window.mc.pathExists(p.path).catch((error) => { reportError('boot', error); return true; });
    return isThere ? [] : [p];
  }))).flat();
  // The user may have closed the project or chosen another folder for it meanwhile.
  const now = missing.filter((p) => getS().projects.some((other) => other.id === p.id && other.path === p.path));
  if (now.length) setUi((ui) => ({ missingPaths: { ...ui.missingPaths, ...Object.fromEntries(now.map((p) => [p.id, true as const])) } }));
}

async function bootRest(mcpInfo: Awaited<ReturnType<typeof window.mc.getMcpInfo>>): Promise<void> {
  const foldersChecked = checkFolders().catch((error) => reportError('boot', error));
  // Session states and open prompts of SSH cells (a reload finds them in main, R7), beside those of the SFTP tab.
  await Promise.all([initSsh(), initSftp()].map((step) => step.catch((error) => reportError('boot', error))));
  bootStep(initRedis);
  // The DB port arrives when the DB Host starts: its listener and the tab hooks are there before any connect.
  try { initDbTabs(); } catch (error) { reportError('boot', error); }
  setUi({ mcpInfo });
  const state = getS();
  bootStep(() => refreshSessionTitles(activeProject(state)?.path));
  // The grids next to the active one keep (or get, in idle time) the WebGL contexts of their parked terminals.
  terminals.setNeighbours(adjacentGridCells(activeProject(state)));
  useStore.subscribe((st, prev) => {
    if (st.s.projects !== prev.s.projects || st.s.activeProjectId !== prev.s.activeProjectId) terminals.setNeighbours(adjacentGridCells(activeProject(st.s)));
  });
  let lastProject = state.activeProjectId;
  useStore.subscribe((st) => {
    if (st.s.activeProjectId === lastProject) return;
    lastProject = st.s.activeProjectId;
    refreshSessionTitles(activeProject(st.s)?.path);
  });

  // A conversation renamed inside the CLI (/rename) shows its new title in the cell header: look again now and then while the window is in use.
  // Titles show only on cells bound to a conversation: a project without any skips the periodic read.
  window.setInterval(() => {
    const project = activeProject(useStore.getState().s);
    if (document.hasFocus() && project?.tabs.some((t) => t.cells.some((c) => c.session))) refreshSessionTitles(project.path);
  }, 20000);
  window.addEventListener('focus', () => refreshSessionTitles(activeProject(useStore.getState().s)?.path, 800));

  // Coming back to the app (after installing a CLI in another window) is the moment to look again, but only if a cell waits for it.
  let focusTimer: number | undefined;
  window.addEventListener('focus', () => {
    window.clearTimeout(focusTimer);
    focusTimer = window.setTimeout(recheckBlockedClis, 500);
  });
  // Open editor tabs follow files an agent (or anything else) changed on disk.
  bootStep(watchFilesOnDisk);
  bootStep(() => initSplitView({ surface: () => frameNow().surface, makeRoom: makeSplitRoom, subscribe: subscribeFrame }));
  // Files opened from Explorer / Finder ("Open with unimux"): the ones that waited for this window, then every later one.
  bootStep(initOpenFromOs);
  // 1.2.8: the unimux tools for agents: their dialogs first, then the window says it runs their window actions.
  bootStep(initMcpDialogs);
  bootStep(initConsentQueue);
  bootStep(initMcpApp);
  window.mc.on('cell:session', (cellId, session) => {
    update((s) => updateCell(s, cellId, { session }));
    // A different conversation: its title may not be indexed yet.
    const found = findCell(getS(), cellId);
    if (found && session.cli === 'claude') refreshSessionTitles(found.project.path, 1500);
  });
  window.mc.on('cell:spawnError', (cellId, message) => setUi((ui) => ({ cellErrors: { ...ui.cellErrors, [cellId]: message } })));
  // 1.0.9: Zezwól / Odmów from a permission notification; a stale one (the cell changed since) only shows the cell.
  window.mc.on('notify:answer', (cellId, token, answer, command) => { if (!isPermissionAnswer(answer) || !terminals.answerPermission(cellId, token, answer, command)) window.mc.showCell(cellId); });
  window.mc.on('focus-cell', (cellId) => revealCell(cellId));
  // 1.3.0: a thread, a routine or a workflow run whose notification was clicked. Only Agent mode has them, so its code loads now.
  window.mc.on('notify:open', (target) => { void import('./openNotice').then(({ openNotice }) => openNotice(target)); });
  // The small chat on the desktop: which chat the user reads there, and what it has no room for.
  window.mc.on('desk:watching', noteThreadOnDesk);
  window.mc.on('desk:handover', () => { void import('./agent/fromDesk').then(({ openHandover }) => openHandover()); });
  // 1.1.1: a limit warning was clicked: the limits come to the front.
  window.mc.on('usage:open', showLimits);
  // 1.3.0: the limits that Agent-mode sessions report, for the rings of providers without accounts.
  bootStep(initProviderLimits);
  bootStep(followIsland);
  // Once more: a notice that came while the listener of listenEarly was still being registered said nothing.
  bootStep(showNotices);
  window.mc.on('ptyhost:crashed', (resumes) => {
    // D1: SSH cells do not resume (D5), so the toast promises conversations only when a Claude or Codex cell was running.
    toast(tr(ptyHostRestartToast(resumes !== false)), 'error');
    resetStarted();
  });
  // No restart by itself: the visible cells try to start and show why they cannot.
  window.mc.on('ptyhost:fatal', () => {
    toast(tr('Proces terminali wielokrotnie się wysypał.'), 'error');
    resetStarted();
  });

  // Restore background cells with unfinished assigned work, without changing the user's selection. Like every cell they wait
  // for the window to be opened.
  bootStep(() => whenFirstShown(() => {
    for (const task of state.automation.tasks) {
      if (!['completed', 'cancelled'].includes(task.status)) bootStep(() => ensureStarted(task.cellId));
    }
  }));
  // It starts no cell of a project whose folder is missing.
  void foldersChecked.then(() => bootStep(initBackgroundLoader));
  // Tabs in their own window (1.0.6): their cells' terminals leave this window and come back with them.
  bootStep(initDetachFollow);
  // 1.0.9: queued prompts of agent cells go out when their agent finished its turn.
  bootStep(initPromptQueue);
  // 1.1.1: one prompt to several agents: this window sends to the cells it holds.
  bootStep(initAgentPrompt);
  // 1.0.9: what the cells wait for (the "Czeka na Ciebie" list), this window's and the detached windows'.
  bootStep(initWaitTracking);
  bootStep(trackUsedCells);
  bootStep(initTurnTracking);
}

// Parts without props, created once: when the app re-renders (a side panel edge dragged, a view switched) React skips them;
// they follow the store through their own selectors.
const titleBar = <TitleBar />;
// The bar of a spoken conversation: in its chat, and at the bottom of every other page.
const VoiceBar = lazy(() => import('./agent/voice/VoiceBarHost').then((m) => ({ default: m.VoiceBarHost })));
function VoiceBarPlace() {
  return useFeature('voice') ? <Suspense fallback={null}><VoiceBar /></Suspense> : null;
}
const voiceBar = <ErrorBoundary name="voice" fallback={() => null}><VoiceBarPlace /></ErrorBoundary>;
const workspaceTabs = <WorkspaceTabs />;
const gridView = <GridView />;
// Files dragged over the grid: the zone at its edge opens them beside the grid (main window only; cells keep their own drops).
const fileDropZone = <FileDropZone />;
// If it fails, its row stays: the terminals are not fitted again.
const statusBar = <ErrorBoundary name="statusbar" fallback={() => <footer className="statusbar" />}><StatusBar /></ErrorBoundary>;
const settingsScreen = <SettingsScreen />;
const commandPalette = <ErrorBoundary name="palette" fallback={() => null}><CommandPalette /></ErrorBoundary>;
const modals = <ErrorBoundary name="modals" fallback={(retry) => <PanelFallback retry={() => { setUi({ modal: null }); retry(); }} />}><Modals /></ErrorBoundary>;
const contextMenuHost = <ContextMenuHost />;
const agentEditorHost = <AgentEditorHost />;
const mcpAppDialog = <ErrorBoundary name="mcp-app" fallback={() => null}><McpAppDialog /></ErrorBoundary>;
const consentDialog = <ErrorBoundary name="dashboard-consent" fallback={() => null}><ConsentDialogHost /></ErrorBoundary>;
const tabSwitcher = <ErrorBoundary name="tab-switcher" fallback={() => null}><TabSwitcher /></ErrorBoundary>;

export function App() {
  const { language } = useI18n();
  const isUnderSettings = useStore((st) => st.ui.settingsActive);
  // An id and a kind, not the documents: typing in the editor must not re-render the whole app.
  // Tabs of files outside the projects (remote and local SFTP files, projectId '') show in every project.
  // The tab on screen: the one in front, or with the split view on the one beside the grid (shared/splitView.ts).
  const shownFileId = useShownFileId();
  const shownKind = useFileStore((st) => { const doc = st.documents.find((d) => d.id === shownFileId); return !doc ? null : doc.redis ? 'redis' : doc.db ? 'db' : doc.note ? 'note' : 'file'; });
  const splitRatio = useSplitStore((st) => st.ratio);
  const splitSwapped = useSplitStore((st) => st.swapped);
  const isSftpOpen = useSftpStore((st) => st.isOpen);
  // 1.3.0: what the main area shows (shared/mainSurface.ts). Hidden workspaces stay mounted: grid cells keep running.
  const appMode = useAppMode();
  const railView = useRailView();
  const { surface, left, right, strip, over, foot } = useFrame((frame) => frame);
  // The Agent workspace mounts on the first switch to Agent mode and then stays (a CLI-only user never loads its chunk).
  const agentSeen = useRef(false);
  if (appMode === 'agent') agentSeen.current = true;
  const ready = useStore((st) => st.ready);
  const languageChosen = useStore((st) => st.s.settings.language !== null);
  const sidebarWidth = useStore((st) => st.s.sidebarWidth);
  const available = useRightPanel((st) => st.available);
  const body = useRef<HTMLDivElement>(null);
  const [bootFailed, setBootFailed] = useState(false);
  useEffect(() => {
    // The retry card is translated too: its language loads first (the state may not have arrived, so the system language).
    if (!bootFailed) boot().catch(() => loadLanguage(chosenLanguage()).catch(() => undefined).then(() => setBootFailed(true)));
  }, [bootFailed]);
  // The start screen goes once the first content is laid out, screens that load on demand included (a failed start
  // uncovers its own screen, WindowFallback).
  useEffect(() => {
    if (!ready) return;
    uncoverApp();
    void openingDone().then(showNewsOnce);
  }, [ready]);
  useEffect(() => {
    if (!ready) return;
    // Not while the window is hidden, and the store is only touched when the answer differs (every cell reads mcpInfo).
    const apply = (mcpInfo: McpInfo) => { tellOfToolless(mcpInfo); if (JSON.stringify(mcpInfo) !== JSON.stringify(getUi().mcpInfo)) setUi({ mcpInfo }); };
    const refresh = () => {
      if (!isWindowShown()) return;
      void window.mc.getMcpInfo().then(apply).catch(() => {});
    };
    // Main pushes every change; the slow poll only catches a connection that went quiet (it expires without an event).
    const off = window.mc.on('mcp:info', apply);
    refresh();
    const timer = window.setInterval(refresh, 15000);
    document.addEventListener('visibilitychange', refresh);
    const offShown = onWindowShown(refresh);
    return () => { off(); window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); offShown(); };
  }, [ready]);
  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dataset.platform = window.mc.platform;
  }, [language]);
  useLayoutEffect(() => {
    if (!ready || !body.current) return;
    const observer = new ResizeObserver(([entry]) => useRightPanel.setState({ available: entry.contentRect.width }));
    observer.observe(body.current);
    return () => observer.disconnect();
  }, [ready, languageChosen]);
  // The cell gap and density (settings.appearance) on the document, before the grid's first paint and on every change.
  useAppliedAppearance();
  useShortcuts();
  if (!ready) return bootFailed ? <WindowFallback message={tr('Nie udało się wczytać danych aplikacji.')} retry={() => setBootFailed(false)} /> : <div className="app" />;
  // Toasts show over it too (the ToastHost of main.tsx): a language that fails to load in the preview says so.
  if (!languageChosen) return <LanguageSetup />;
  // The width the panel has when it shows: one that stepped aside keeps it, so nothing in it is laid out again when it is back.
  const openLeft = left || normalizePanelWidth(sidebarWidth, 'sidebar');
  const setLive = (change: Partial<Record<Panel, number>>) => useRightPanel.setState(({ live }) => ({ live: { ...live, ...change } }));
  const resizeProps = (panel: Panel) => ({
    panel,
    // The sidebar handle sizes the panel content; the rail in front of it is not part of that width.
    width: panel === 'sidebar' ? openLeft : right,
    maxWidth: available - RAIL_WIDTH - strip - WORK_MIN - (panel === 'sidebar' ? right : left),
    onResize: (width: number) => setLive({ [panel]: width }),
    onFinish: (width: number | null) => {
      if (width !== null) update((s) => ({ ...s, [panel === 'sidebar' ? 'sidebarWidth' : 'snippetsWidth']: width }));
      setLive({ [panel]: undefined });
    },
  });
  // The panel widths are custom properties of the few parts that use them (display: contents wrappers), not of the whole app:
  // a custom property changed on the root restyled every element of the grid at each move of a panel edge (about 12 ms a
  // move with a 16-cell grid).
  const sidebarWidthVar = { '--sidebar-width': `${RAIL_WIDTH + left}px` } as CSSProperties;
  return (
    <div className="app">
      <div className="app-width-scope" data-under-settings inert={isUnderSettings}>{titleBar}</div>
      {voiceBar}
      <div className="app-body" ref={body} data-left={left ? 'open' : 'shut'} data-right={right && !over ? 'open' : 'shut'} data-under-settings inert={isUnderSettings}>
        <div className="app-width-scope" style={{ ...sidebarWidthVar, '--sidebar-open-width': `${RAIL_WIDTH + openLeft}px` } as CSSProperties}>
          <ErrorBoundary name="sidebar" fallback={(retry) => <PanelFallback retry={retry} className="sidebar" />}><Sidebar resize={resizeProps('sidebar')} /></ErrorBoundary>
        </div>
        <div data-testid="app-main" className="main" inert={over && !foot} data-under-panel={over && !foot ? '' : undefined} data-only-foot={foot ? '' : undefined}>
          {workspaceTabs}
          <div data-testid="workspace-content" className={`workspace-content ${surface === 'split' ? (splitSwapped ? 'split swapped' : 'split') : ''}`}>
            {/* Split view: the grid on the left, the tab beside it on the right; a click on a side puts it in front (keyboard, strip). */}
            <div data-testid="terminal-workspace" className="terminal-workspace" style={{ display: surface === 'grid' || surface === 'split' ? 'flex' : 'none', ...(surface === 'split' ? { flex: `0 1 ${clampSplitRatio(splitRatio, available - RAIL_WIDTH - strip - left - (over ? 0 : right)) * 100}%` } : {}) }}
              onPointerDownCapture={surface === 'split' ? () => focusSplitSide('grid', null) : undefined}>{gridView}{fileDropZone}</div>
            {surface === 'split' && <SplitDivider />}
            {agentSeen.current && <div data-testid="agent-workspace" className="shell-agent-workspace" style={{ display: surface === 'agent' ? 'flex' : 'none' }}><AgentWorkspace /></div>}
            {isSftpOpen && <div data-testid="sftp-workspace" className="sftp-workspace" style={{ display: surface === 'sftp' ? 'flex' : 'none' }}><LazyScreen load={loadSftpView} /></div>}
            <div className="shell-rail-view-host" style={{ display: surface === 'railView' ? 'flex' : 'none' }}><RailViewHost active={surface === 'railView' ? railView : null} pages={SIDEBAR_PANELS} /></div>
            <FormHost active={surface === 'form'} />
            {(surface === 'file' || surface === 'split') && <div data-testid="file-pane" className="file-pane" onPointerDownCapture={surface === 'split' ? () => focusSplitSide('file', shownFileId) : undefined}>
              <LazyScreen load={shownKind === 'redis' ? loadRedisTab : shownKind === 'db' ? loadDbTab : shownKind === 'note' ? loadNoteTab : loadFileEditor} key={shownKind} />
            </div>}
          </div>
        </div>
        <ErrorBoundary name="right-panel" fallback={(retry) => <PanelFallback retry={retry} />}><RightPanel resize={resizeProps('snippets')} /></ErrorBoundary>
        <ErrorBoundary name="tool-strip" fallback={() => null}><ToolStrip /></ErrorBoundary>
      </div>
      <div className="app-width-scope" data-under-settings inert={isUnderSettings}>{statusBar}</div>
      {settingsScreen}
      {commandPalette}
      {tabSwitcher}
      <div className="app-width-scope" style={sidebarWidthVar}>{modals}</div>
      {agentEditorHost}
      {mcpAppDialog}
      {consentDialog}
      {contextMenuHost}
    </div>
  );
}
