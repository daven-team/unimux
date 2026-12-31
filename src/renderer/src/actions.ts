import { createElement } from 'react';
import { fileName } from './agent/chatText';
import type { MessageKey } from '../../shared/i18n';
import { errorText, tr } from './i18n';
// High-level user actions: they combine state transitions with pty/terminal side effects.
import type { Area, GridLayout } from '../../shared/layout';
import { relativeInside } from '../../shared/pathDrop';
import { normalizeProjectPath } from '../../shared/platform';
import { layoutForCount, readingOrder } from '../../shared/layout';
import { spotlightAreas } from '../../shared/spotlight';
import { CELL_HEAD_HEIGHT, cellBodyBox, chooseGridSize, type Size } from '../../shared/cellBox';
import { cellGapOf } from './appearance';
import {
  activeProject, activeTab, addCell, addProject, addTab, cellCwd, cellWorktreeUse, closeTab as closeTabState, ensureShellProfile, findCell, getProfile, nextTabName,
  removeCell as removeCellState, removeProject as removeProjectState, restoreTab, setActiveProject, setActiveTab, focusGrid,
  swapCells as swapCellsState, uid, updateCell, updateSettings,
  cleanCellNote, MAX_CELL_NOTE,
} from '../../shared/state';
import { canSwapCells, neighborSlot } from '../../shared/gridDrag';
import { isCliId, missingCli, profileAvailable, type CliStatusMap } from '../../shared/cliStatus';
import { PROVIDER_REGISTRY } from '../../shared/providers.gen';
import { spawnStartsPty } from '../../shared/restartMute';
import { snapshotCellRects } from './gridMotion';
import { sessionSearchPaths } from '../../shared/sessionTrack';
import { sshSpecName, sshStartEffects } from '../../shared/ssh';
import { providerDisplayName, providerProgram, type ProviderId, type ProviderNameSource } from '../../shared/providers';
import { addAgentPrompt, addToQueue, goOnCellQueue } from './promptQueue';
import type { ChatThread } from '../../shared/chat';
import type { CellSession, Profile, SessionInfo, Snippet, Tab, Worktree, WorktreeInspection, WorktreeInspectResult, WorktreeRemoveResult } from '../../shared/types';
import { askChoice, askText, getS, getUi, setUi, toast, update, type InstallThen } from './store';
import { addFolder, updateFolder } from '../../shared/projectFolders';
import { confirmCloseWorking } from './closeGuard';
import { chatWorkIn, namesList, splitChatWork } from '../../shared/agentWork';
import { initThreadIndex, listThreads } from './agent/threadIndex';
import { worktreeUser } from '../../shared/worktreeUse';
import { workingCells } from './cellNames';
import { featureOn } from './features';
import { flushDrafts, showTerminalTabs } from './files';
import { isServerGrid } from '../../shared/appMode';
import { getAppMode, setAppMode } from './shell/appModeActions';
import { leaveSettings } from './settings/openSettings';
import { leaveMainViews, showSidePanel } from './shell/railView';
import { frameNow, revealWork } from './shell/rightPanelStore';
import { visibleText } from './dashboard/scriptText';
import { requestConfirm } from './ui/ConfirmDialog';
import { hasModalLayer } from './ui/layers';
import { cancelReconnectAtStart, connectOnMount, reconnectCell, startSshCell } from './ssh';
import { terminals } from './terminals/TerminalManager';
import { activateWorkspaceKey, currentStrip } from './workspaceStrip';
import { neighbourAfterClose } from '../../shared/workspaceOrder';
import { fillSnippetForCells, snippetNeedsValues } from './snippetSend';
import { cellShownHere, detachedId, detachedWindowOf, windowOfCell } from './windowRole';
import { whenFirstShown } from './windowShown';

/** Cells whose pty was started (or found alive) during this renderer session. */
const started = new Set<string>();
let aliveAtStart = new Set<string>();
/** Cells the user chose to start although their CLI is detected as missing (an alias, a profile-defined PATH...). */
const forcedCells = new Set<string>();

// Held cells (start skipped, CLI missing) live in the store so the install card is only drawn for them.
const hold = (cellId: string): void => { if (!getUi().heldCells[cellId]) setUi((ui) => ({ heldCells: { ...ui.heldCells, [cellId]: true } })); };
const unhold = (cellId: string): void => {
  if (getUi().heldCells[cellId]) setUi((ui) => { const { [cellId]: _, ...rest } = ui.heldCells; return { heldCells: rest }; });
};

export function setAliveAtStart(ids: string[]): void {
  aliveAtStart = new Set(ids);
}

/**
 * 1.0.6: the cell now shows in a detached window: this window lets go of its terminal (the pty keeps running, its output goes
 * to that window) but keeps the status the detached window reports for it (badges, the quit question). Why it had that status
 * goes: no window reports it here, so it would be old when the cell comes back.
 */
export function handOverCell(cellId: string): void {
  commitFontSize(cellId);
  terminals.dispose(cellId, true);
  started.delete(cellId);
  skippedInBackground.delete(cellId);
  aliveAtStart.delete(cellId);
  setUi((ui) => {
    const { failures, statusDetails, endedClis } = withoutStatus(ui, cellId);
    return {
      failures, statusDetails, endedClis,
      focusedCellId: ui.focusedCellId === cellId ? null : ui.focusedCellId,
      maximizedCellId: ui.maximizedCellId === cellId ? null : ui.maximizedCellId,
    };
  });
}

/** 1.0.6: cells that come back from a detached window: their running ptys are adopted (replayed), never started again. */
export function adoptCells(cellIds: readonly string[]): void {
  for (const id of cellIds) if (!started.has(id)) aliveAtStart.add(id);
  takeOverRunning();
}

export function resetStarted(): void {
  started.clear();
  skippedInBackground.clear();
  aliveAtStart.clear();
  // D5: after a Pty Host crash no SSH cell connects by itself, not even one marked but not yet mounted.
  connectOnMount.clear();
  cancelReconnectAtStart(); // and no app-start reconnect either: a Pty Host restart is not an app start
  setUi((ui) => ({ epoch: ui.epoch + 1 }));
}

const basename = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;

// ── cells ───────────────────────────────────────────────────────────────────

/** Ctrl+wheel resizes the font on every notch; the saved value follows once the wheel rests (one edit instead of dozens). */
const fontSizeSaves = new Map<string, { timer: number; size: number }>();
function saveFontSize(cellId: string, size: number): void {
  const earlier = fontSizeSaves.get(cellId);
  if (earlier) window.clearTimeout(earlier.timer);
  fontSizeSaves.set(cellId, { size, timer: window.setTimeout(() => commitFontSize(cellId), 250) });
}
function commitFontSize(cellId: string): void {
  const save = fontSizeSaves.get(cellId);
  if (!save) return;
  window.clearTimeout(save.timer);
  fontSizeSaves.delete(cellId);
  update((s) => updateCell(s, cellId, { fontSize: save.size }));
}
/** Sends debounced edits now (window hidden, reload, app quitting), so the last wheel notch or keystroke is not lost. */
export function flushPendingSaves(): void {
  for (const cellId of [...fontSizeSaves.keys()]) commitFontSize(cellId);
  flushDrafts(); // unsaved editor drafts (written with a delay while typing)
}

export function ensureTerminal(cellId: string): void {
  const found = findCell(getS(), cellId);
  if (!found) return;
  const profile = getProfile(getS(), found.cell.profileId);
  // An SSH cell stays SSH whatever its profile says (R5).
  const ssh = !!found.cell.ssh;
  const cli = profile.cli;
  // Providers other than Claude and Codex report no turn end: their status is approximate, with the registry's idle time.
  const ui = PROVIDER_REGISTRY.find((p) => p.id === cli);
  const approximate = !ssh && cli !== 'shell' && !isCliId(cli);
  terminals.ensure(cellId, {
    fontSize: found.cell.fontSize ?? getS().settings.fontSize,
    agent: !ssh && cli !== 'shell',
    codex: !ssh && cli === 'codex',
    remote: ssh,
    idleMs: approximate ? ui?.idleMs ?? undefined : undefined,
    approximate,
    onFontSize: (size) => saveFontSize(cellId, size),
  });
}

/**
 * Starts the cell's terminal once per session (resuming its conversation when it has one). `fromView` is set by the cell view
 * when it mounts: only then may an SSH cell connect by itself at app start (never from automation or a path drop).
 */
export function ensureStarted(cellId: string, fromView = false): void {
  // Nobody opened the window yet (a start with the system): a cell that runs already is taken over, no other one starts.
  if (fromView && !aliveAtStart.has(cellId)) whenFirstShown(() => { if (findCell(getS(), cellId)) void startOnce(cellId, undefined, true); });
  else void startOnce(cellId, undefined, fromView);
}

/** The cell's start was requested in this renderer session. */
export const isStarted = (cellId: string): boolean => started.has(cellId);

function startOnce(cellId: string, beforeSpawn?: (cellId: string) => void, fromView = false): Promise<void> {
  if (started.has(cellId)) return Promise.resolve();
  // A cell another window shows (1.0.6, a detached grid) is that window's to start: starting it here would replace its pty.
  if (!cellShownHere(cellId)) return Promise.resolve();
  started.add(cellId);
  startListeners.forEach((l) => l());
  ensureTerminal(cellId);
  if (findCell(getS(), cellId)?.cell.ssh) {
    const decision = startSshCell(cellId, aliveAtStart.delete(cellId), fromView);
    // A start from outside the view that ends idle does not count: the cell's later mount decides again (app-start reconnect).
    if (!sshStartEffects(fromView, decision).keepStarted) started.delete(cellId);
    return Promise.resolve();
  }
  // pty survived a renderer reload; its output is replayed
  if (aliveAtStart.delete(cellId)) {
    // Its process ended before this window had a terminal for it: it stays ended, only the user starts it again.
    if (terminals.hasEnded(cellId)) {
      terminals.ended(cellId, 0);
      return Promise.resolve();
    }
    terminals.beginCodex(cellId, findCell(getS(), cellId)?.cell.session);
    // Its CLI says nothing twice: what it said to the window before, or to nobody, comes from the backend.
    terminals.awaitSignals(cellId);
    window.mc.cellSignals(cellId).catch(() => null).then((known) => {
      terminals.takeOver(cellId, known);
      followTaken(cellId);
    });
    return Promise.resolve();
  }
  beforeSpawn?.(cellId);
  const cell = findCell(getS(), cellId)?.cell;
  return spawnCell(cellId, cell?.session ? 'resume' : 'new', { byItself: true });
}

/**
 * What the store shows of a cell since the start of the page (statusFollow.ts) may be over by the time its terminal is taken
 * over. A terminal reports no "idle" that it began with; why it is idle (its CLI ended) stays.
 */
function followTaken(cellId: string): void {
  if (!terminals.has(cellId) || terminals.status(cellId) !== 'idle') return;
  const shown = getUi().statuses[cellId];
  if (shown !== 'working' && shown !== 'waiting') return;
  const detail = terminals.detail(cellId);
  setUi((ui) => {
    const { statuses, failures, statusDetails } = withoutStatus(ui, cellId);
    return { statuses: { ...statuses, [cellId]: 'idle' }, failures, statusDetails: detail ? { ...statusDetails, [cellId]: detail } : statusDetails };
  });
}

/** Between two terminals that are taken over: each one parses its history, and the grid on screen comes first. */
const TAKE_OVER_GAP_MS = 60;
let takingOver: ReturnType<typeof setTimeout> | undefined;

/**
 * 1.3.0: this window takes over the terminals of all its cells that run already, not only of the grid on screen: without a
 * terminal nobody sees that an agent asks something or ended its turn, and its prompt queue stands still. Nothing starts here,
 * so neither the limit of the background loader nor its wait for a visible window applies. Until a cell has its turn, the
 * backend keeps what its CLI says. SSH cells are followed by ssh.ts.
 */
export function takeOverRunning(): void {
  clearTimeout(takingOver);
  const next = [...aliveAtStart].filter((id) => {
    const cell = findCell(getS(), id)?.cell;
    return !!cell && !cell.ssh && !started.has(id) && cellShownHere(id);
  });
  if (!next.length) return;
  takingOver = setTimeout(() => {
    const { statuses } = getUi();
    const id = next.find((cell) => statuses[cell] === 'working' || statuses[cell] === 'waiting') ?? next[0];
    try { if (aliveAtStart.has(id)) ensureStarted(id); } finally { takeOverRunning(); }
  }, TAKE_OVER_GAP_MS);
}

/** "Stop all agents" ended the cell, maybe before it started: from now on only the user starts it. */
export function cellStopped(cellId: string): void {
  started.add(cellId);
  terminals.ended(cellId, 0);
}

/** Cells the background loader found it cannot start (missing worktree folder): they start, and report it, once opened. */
const skippedInBackground = new Set<string>();
export const needsBackgroundStart = (cellId: string): boolean => {
  if (started.has(cellId) || skippedInBackground.has(cellId) || !cellShownHere(cellId)) return false;
  const found = findCell(getS(), cellId);
  if (found?.cell.ssh) return false; // SSH cells never connect in the background (D5)
  return !!found && !getUi().missingPaths[found.project.id];
};

/**
 * Starts a cell that is not on screen, by the same rules as opening it (resume or new, held while its CLI is missing, MCP role,
 * one-shot startup prompt, alive pty survivors). Its terminal is created off-screen and fitted to the box the cell will get.
 */
export async function startCellInBackground(cellId: string): Promise<boolean> {
  if (!needsBackgroundStart(cellId)) return false;
  const found = findCell(getS(), cellId)!;
  if (found.cell.worktree && !(await window.mc.pathExists(found.cell.worktree.path))) {
    skippedInBackground.add(cellId);
    return false;
  }
  if (!needsBackgroundStart(cellId)) return false; // opened or closed meanwhile
  await startOnce(cellId, presizeForLayout);
  return true;
}

const startListeners = new Set<() => void>();
/** Called whenever a cell's start is requested (by a view or the loader). */
export const onCellStart = (listener: () => void): (() => void) => { startListeners.add(listener); return () => startListeners.delete(listener); };

let lastGridSize: Size | null = null;
const measure = (selector: string): Size | null => {
  const rect = document.querySelector(selector)?.getBoundingClientRect();
  return rect ? { width: rect.width, height: rect.height } : null;
};

/** The header height of a rendered cell, else the --cell-head-height token, else the shared constant. */
function cellHeadHeight(): number {
  const rendered = document.querySelector<HTMLElement>('.cell-head')?.offsetHeight;
  if (rendered) return rendered;
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--cell-head-height')) || CELL_HEAD_HEIGHT;
}

/** Fits the not yet shown terminal of a cell to the box it will get. The grid measures 0x0 while Settings or an editor covers it: the workspace (or the last size seen) stands in. */
function presizeForLayout(cellId: string): void {
  const found = findCell(getS(), cellId);
  if (!found) return;
  const grid = chooseGridSize([measure('.terminal-workspace .grid'), measure('.workspace-content')], lastGridSize);
  if (!grid) return;
  lastGridSize = grid;
  const box = cellBodyBox(found.tab.layout, found.tab.cells.findIndex((c) => c.id === cellId), grid, cellHeadHeight(), 0, cellGapOf(getS()));
  if (box) terminals.presize(cellId, box.width, box.height);
}

/**
 * `withTasks` (1.1.4): the user asked for this start; a resumed agent with an MCP role is told about its open tasks.
 * `byItself` (1.3.0): the user did not ask for it.
 */
export async function spawnCell(cellId: string, mode: 'new' | 'resume', opts: { withTasks?: boolean; byItself?: boolean } = {}): Promise<void> {
  const found = findCell(getS(), cellId);
  if (!found) return;
  const { project, cell } = found;
  const profile = getProfile(getS(), cell.profileId);
  started.add(cellId);
  // "Uruchom ponownie" of an SSH cell is "Połącz ponownie": kill and wait, then connect; the terminal is not reset (R13).
  if (cell.ssh) { void reconnectCell(cellId); return; }
  ensureTerminal(cellId);
  // A CLI known to be missing never gets a shell that only prints "command not found": the cell shows an install card.
  // Main answers for the providers beyond Claude and Codex: one that was turned off meanwhile starts a plain shell instead.
  if (isCliId(profile.cli) && !forcedCells.has(cellId) && !profileAvailable(profile, getUi().cliStatus)) return holdForCli(cellId);
  unhold(cellId);

  let sessionId: string | undefined;
  const sameCli = cell.session && cell.session.cli === profile.cli;
  if (mode === 'resume' && sameCli) sessionId = cell.session!.id;
  else mode = 'new';

  if (mode === 'new') {
    let session: CellSession | undefined;
    if (profile.cli === 'claude') {
      sessionId = uid();
      session = { cli: 'claude', id: sessionId };
    }
    update((s) => updateCell(s, cellId, { session }));
  }

  // The cell is named after the shell it starts with until its next start (Settings > Terminal may change meanwhile).
  const shell = getS().settings.shell;
  if (findCell(getS(), cellId)?.cell.shell !== shell) update((s) => updateCell(s, cellId, { shell }));
  terminals.prepareSpawn(cellId, mode === 'resume' && sameCli ? cell.session : undefined, { awaitReset: true });
  setUi((ui) => {
    const { [cellId]: _, ...rest } = ui.cellErrors;
    const { [cellId]: __, ...notices } = ui.cellNotices;
    return { cellErrors: rest, cellNotices: notices };
  });
  const { cols, rows } = terminals.size(cellId);
  let r: Awaited<ReturnType<typeof window.mc.spawnCell>>;
  try {
    r = await window.mc.spawnCell({
      cellId, cwd: cellCwd(project, cell), cols, rows, profile, mode, sessionId, ...(forcedCells.has(cellId) ? { force: true } : {}),
      sessionConfirmed: mode === 'resume' && cell.session?.confirmed === true,
      // 1.1.3: also with a "resume" of a session that never started (not confirmed): main starts it as a new conversation
      // then, and a worker created by create_grid must get its task in it instead of starting empty.
      startupPrompt: profile.cli !== 'shell' && (mode === 'new' || !cell.session?.confirmed) ? cell.startupPrompt : undefined,
      ...(opts.withTasks && cell.role ? { resumeWithTasks: true } : {}),
      agentRef: cell.agentRef,
      ...(opts.byItself ? { byItself: true } : {}),
    });
  } catch (error) {
    // The call itself failed (main threw): the cell says so instead of staying blank.
    r = { ok: false, error: tr('Nie udało się uruchomić terminala: {error}', { error: error instanceof Error ? error.message : String(error) }) };
  }
  // Without a new pty no reset frame comes: the terminal must not keep ignoring the cell's output.
  terminals.spawnAnswered(cellId, spawnStartsPty(r));
  // Its prompt stays for the start the user may ask for.
  if (r.ok && r.stopped) {
    if (terminals.status(cellId) !== 'exited') terminals.ended(cellId, 0);
    return;
  }
  // One of a conversation that did not begin yet starts it.
  if (r.ok && r.startedWithPrompt) terminals.promptGiven(cellId, mode === 'resume' && cell.session?.confirmed === true);
  if (r.ok) goOnCellQueue(cellId);
  // 1.3.0: a provider beyond Claude and Codex started without the prompt: it waits in the cell's prompt queue instead.
  // The instructions of its agent wait there too; a copy the last start left is not doubled.
  const queued = r.ok && r.promptViaQueue ? r.queuedPrompt ?? cell.startupPrompt : undefined;
  if (queued && r.ok && r.queuedInstructions) addAgentPrompt(cellId, queued, r.queuedInstructions);
  else if (queued && !findCell(getS(), cellId)?.cell.promptQueue?.items.some((item) => item.text === queued)) addToQueue(cellId, queued);
  // The startup prompt is a one-shot: once main started the CLI with it, later restarts must not send it again.
  if (r.ok && cell.startupPrompt && (r.startedWithPrompt || r.promptViaQueue || mode === 'new')) update((s) => updateCell(s, cellId, { startupPrompt: undefined }));
  if (r.ok && r.providerUnavailable) {
    const text = tr('Dostawca {name} jest niedostępny. Komórka uruchomiła zwykłą powłokę.', { name: providerDisplayName(r.providerUnavailable, getS().settings as ProviderNameSource) });
    setUi((ui) => ({ cellNotices: { ...ui.cellNotices, [cellId]: text } }));
  }
  if (r.ok && r.versionBlocked) {
    const { version, reason } = r.versionBlocked;
    const text = tr('{name} {version} ma znane problemy: {reason}. Zaktualizuj, gdy możesz.', { name: providerDisplayName(profile.cli, getS().settings as ProviderNameSource), version, reason: reason.trim().replace(/\.+$/, '') });
    setUi((ui) => ({ cellNotices: { ...ui.cellNotices, [cellId]: text } }));
  }
  if (!r.ok && r.cliMissing) {
    // The renderer's picture was stale (still unknown): main knows the CLI is missing.
    const cli = r.cliMissing;
    const known = r.cliStatus ?? { cli, state: 'missing' as const, checkedAt: Date.now() };
    setUi((ui) => ({ cliStatus: { ...ui.cliStatus, [cli]: known } }));
    return holdForCli(cellId);
  }
  if (!r.ok) setUi((ui) => ({ cellErrors: { ...ui.cellErrors, [cellId]: r.error } }));
  else terminals.syncSize(cellId);
}

function holdForCli(cellId: string): void {
  hold(cellId);
  window.mc.killCell(cellId); // a previous shell of this cell (profile switch) must not keep running behind the card
}

export const hasBlockedCells = (): boolean => Object.keys(getUi().heldCells).length > 0;

/** "Uruchom mimo to": starts a held cell although its CLI is detected as missing; later detections do not hold it again. */
export function startCellAnyway(cellId: string): void {
  const found = findCell(getS(), cellId);
  if (!found) return;
  forcedCells.add(cellId);
  unhold(cellId);
  void spawnCell(cellId, found.cell.session ? 'resume' : 'new');
}

/** Starts, exactly once, every held cell whose CLI is not known to be missing any more (resume rules unchanged). */
export function resumeBlockedCells(): void {
  for (const cellId of Object.keys(getUi().heldCells)) {
    const found = findCell(getS(), cellId);
    if (!found) { unhold(cellId); continue; }
    if (!profileAvailable(getProfile(getS(), found.cell.profileId), getUi().cliStatus)) continue;
    unhold(cellId);
    void spawnCell(cellId, found.cell.session ? 'resume' : 'new', { byItself: true });
  }
}

/** New detection results (push or answer to a recheck). Results are merged: an absent CLI is only "being checked". */
export function applyCliStatus(map: CliStatusMap): void {
  const before = getUi().cliStatus;
  setUi((ui) => ({ cliStatus: { ...ui.cliStatus, ...map } }));
  const recovered = Object.keys(map).filter((cli) => before[cli]?.state === 'missing' && map[cli]?.state === 'found');
  if (recovered.length && hasBlockedCells()) toast(tr('Wykryto: {name}', { name: [...new Set(recovered.map((cli) => providerProgram(cli, getS().settings).name))].join(', ') }));
  resumeBlockedCells();
}

/** Forgets cached detection and looks again; resolves with the new status of that CLI. */
export async function recheckCli(cli?: ProviderId): Promise<void> {
  try { applyCliStatus(await window.mc.cliRecheck(cli)); } catch { /* the next focus or click tries again */ }
}

/** Looks again for every CLI a held cell waits for: Claude and Codex in one check, each other provider by itself. */
export function recheckBlockedClis(): void {
  const lacking = new Set<ProviderId | undefined>();
  for (const cellId of Object.keys(getUi().heldCells)) {
    const found = findCell(getS(), cellId);
    const cli = found && missingCli(getProfile(getS(), found.cell.profileId), getUi().cliStatus);
    if (cli) lacking.add(isCliId(cli) ? undefined : cli);
  }
  for (const cli of lacking) void recheckCli(cli);
}

/** Opens the official instructions (address chosen in main from an allow-list); an endpoint: those of the program it runs in. */
export function showCliInstructions(cli: ProviderId): void {
  const { vendor } = providerProgram(cli, getS().settings);
  if (vendor) window.mc.cliOpenDocs(vendor);
}

/** "Zainstaluj": the single entry point of the install flow (cell card, new-grid banner, menus, palette, provider page). Opens the install window; nothing runs until the user confirms there. */
export function offerInstall(cli: ProviderId, then?: InstallThen): void {
  if (getUi().install?.locked) return; // an install is running: it is never replaced behind the user's back
  setUi({ install: { cli, locked: false, ...(then ? { then } : {}) } });
}

export function restartCell(cellId: string, mode: 'new' | 'resume'): void {
  // An agent with an MCP role that the user restarts and resumes continues its open tasks (1.1.4).
  if (mode === 'resume' && findCell(getS(), cellId)?.cell.role) restartAgentWithTasks(cellId);
  else void spawnCell(cellId, mode);
  requestAnimationFrame(() => focusTerminal(cellId));
}

/**
 * 1.1.4: the user's restart of an agent that has tasks (the cell menu, the tab "Zadania"). It resumes its conversation when it has one
 * and, when the agent has open tasks (a coordinator also the tasks it waits for), passes a short note telling it to go on
 * with them (main builds it, see shared/teamPrompts.ts); without a conversation it starts a new one with its unclaimed tasks.
 * The automatic resume at app start never goes through here: it must not spend usage by itself.
 */
export function restartAgentWithTasks(cellId: string): Promise<void> {
  const found = findCell(getS(), cellId);
  if (!found) return Promise.resolve();
  return spawnCell(cellId, found.cell.session ? 'resume' : 'new', { withTasks: true });
}

/** Restarts the cell with another profile in a new conversation; without `agentRef` it is no catalog agent any more. */
export function changeCellProfile(cellId: string, profileId: string, agentRef?: string): void {
  forcedCells.delete(cellId);
  update((s) => updateCell(s, cellId, { profileId, session: undefined, agentRef }));
  update((s) => updateSettings(s, { lastProfileId: profileId }));
  ensureTerminal(cellId);
  restartCell(cellId, 'new');
}

/** The open threads of a run without Agent mode: its thread index lists none, and nothing changes them. */
let savedThreads: readonly ChatThread[] = [];

/** Reads the chat threads, for `openThreads`. */
async function readThreads(): Promise<void> {
  if (featureOn('agentMode')) await initThreadIndex();
  else savedThreads = await window.mc.chat.saved();
}

const openThreads = (): readonly ChatThread[] => (featureOn('agentMode') ? listThreads() : savedThreads);

export async function removeCell(cellId: string): Promise<void> {
  const found = findCell(getS(), cellId);
  if (!found) return;
  const { project, tab, cell } = found;
  if (tab.cells.length === 1) { await closeTab(project.id, tab.id); return; }
  // A working agent asks first (before the worktree question, which stays separate).
  if (!(await confirmCloseWorking([cellId], 'cell'))) return;
  let removeWt: false | { confirmed?: WorktreeInspection } = false;
  const unread = cell.worktree ? await readThreads().then(() => null, (e: Error) => e.message) : null;
  // A worktree another cell (open or in a closed grid, e.g. after a resumed conversation) or an open thread still works in
  // stays without asking, and so does one of which that is not known.
  const use = cellWorktreeUse(getS(), cellId, openThreads(), window.mc.platform);
  if (use === 'gone') return;
  if (cell.worktree && use === 'own' && unread !== null) {
    toast(tr(COPY.checkFailed, { error: errorText(unread) }), 'error');
  } else if (cell.worktree && use === 'own') {
    const answer = await askWorktreeRemoval(project.path, cell.worktree, tr('Zamknąć komórkę z osobną kopią plików?'));
    if (answer === null) return;
    removeWt = answer;
  }
  // The grid as it is now: other cells may have been closed while a question was open.
  const now = findCell(getS(), cellId);
  if (!now) return;
  if (now.tab.cells.length === 1) {
    // It is the last cell now: the grid goes to the history with it, so its worktree stays (the archived grid uses it).
    killAndDispose(cellId);
    update((s) => closeTabState(s, now.project.id, now.tab.id));
    toast(tr('Zakładka „{name}” trafiła do historii', { name: now.tab.name }));
    return;
  }
  killAndDispose(cellId);
  update((s) => removeCellState(s, now.project.id, now.tab.id, cellId));
  if (use === 'cell' || use === 'thread') tellWorktreeUser(use);
  if (removeWt && cell.worktree) {
    // Windows can't delete a folder that is still some process's cwd: wait for the pty to exit.
    await window.mc.killCellAndWait(cellId);
    const { worktree } = cell;
    await deleteWorktree(project.path, worktree, removeWt.confirmed, () => worktreeStays(worktree));
  }
}

/** What the questions and the notes about a worktree say: a separate copy of the files (as routines/WorktreeCard.tsx). */
const COPY = {
  keep: 'Zostaw kopię', remove: 'Usuń kopię', removeOwned: 'Usuń kopię i gałąź', checkFailed: 'Nie udało się sprawdzić kopii plików: {error}',
  stays: 'Kopia zostanie na dysku.', nested: 'W tej kopii są inne. Najpierw usuń: {paths}', unsaved: 'Usunąć kopię z niezapisaną pracą?',
  newWork: 'W kopii pojawiła się nowa praca. Usunąć mimo to?', done: 'Usunięto kopię plików {branch}', branchStayed: 'Usunięto kopię plików, ale gałąź {branch} została: {error}',
  folderStayed: 'Usunięto kopię plików, ale jej folder został na dysku: {path}', failed: 'Nie udało się usunąć kopii plików: {error}', kept: 'Kopia plików {branch} została na dysku.',
  usedByCell: 'Kopia zostaje: używa jej komórka lub zamknięta siatka.', usedByThread: 'Kopia zostaje: pracuje w niej otwarty czat.',
} as const satisfies Record<string, MessageKey>;

/** Only branches unimux created for a cell go with its worktree (the same rule as ownsBranch in src/main/worktree.ts). */
const ownsBranch = (wt: Worktree): boolean => !wt.adopted && wt.branch.startsWith('mc/');
/** Commits removing the worktree would drop: its branch's own ones only when the branch goes too. */
const lostCommits = (wt: Worktree, i: WorktreeInspection): number => i.detached + i.submoduleCommits + (ownsBranch(wt) ? i.unmerged : 0);
const lostFiles = (i: WorktreeInspection): number => i.dirty + i.ignored;

/**
 * What goes before the removal of a worktree (`title` asks about it): shows what removing it would lose (uncommitted and
 * ignored files, commits the project's branch does not have) and asks a second time when that is anything. One that holds
 * other worktrees, or that could not be checked, can only stay, which a notice says. null = cancelled, false = keep it.
 */
async function askWorktreeRemoval(projectPath: string, wt: Worktree, title: string): Promise<false | { confirmed?: WorktreeInspection } | null> {
  let checked: WorktreeInspectResult;
  try { checked = await window.mc.inspectWorktree(projectPath, wt); } catch (e) { checked = { ok: false, error: (e as Error).message }; }
  const owned = ownsBranch(wt);
  const lines = [wt.path, ...(wt.branch ? [tr('Gałąź: {branch}', { branch: wt.branch })] : []), ''];
  if (!checked.ok) {
    // Nothing is known about what it holds: it can only stay (removing it is possible later in git or the file manager).
    toast(`${tr(COPY.stays)} ${tr(COPY.checkFailed, { error: errorText(checked.error) })}`, 'error', wt.path);
    return false;
  }
  const info = checked.inspection;
  if (info.worktrees.length > 0) {
    toast(`${tr(COPY.stays)} ${tr(COPY.nested, { paths: info.worktrees.join(', ') })}`, 'info', wt.path);
    return false;
  }
  const losesNothing = !lostFiles(info) && !lostCommits(wt, info);
  if (losesNothing) lines.push(owned ? tr('Brak niezatwierdzonych plików i commitów spoza {base}.', { base: info.base }) : tr('Brak niezatwierdzonych plików i commitów, które by przepadły.'));
  else {
    lines.push(tr('Niezatwierdzone pliki: {count}', { count: info.dirty }));
    if (info.ignored) {
      const names = info.ignoredNames.join(', ') + (info.ignored > info.ignoredNames.length ? ', ...' : '');
      lines.push(tr('Pliki i foldery pomijane przez gita: {count} ({names})', { count: info.ignored, names }));
    }
    if (owned) lines.push(tr('Commity, których nie ma w {base}: {count}', { base: info.base, count: info.unmerged }));
    if (info.detached) lines.push(tr('Commity poza każdą gałęzią: {count}', { count: info.detached }));
    if (info.submoduleCommits) lines.push(tr('Commity w submodułach, których nie ma na żadnym serwerze: {count}', { count: info.submoduleCommits }));
  }
  if (!owned) lines.push('', tr('Gałąź tej kopii zostaje.'));
  const choice = await askChoice(title, lines.join('\n'), [
    { label: tr(COPY.keep), value: 'keep', primary: true },
    { label: tr(owned ? COPY.removeOwned : COPY.remove), value: 'remove', danger: true },
  ]);
  if (!choice) return null;
  if (choice !== 'remove') return false;
  if (losesNothing) return {};
  const again = await confirmLoss(wt, info, tr(COPY.unsaved));
  if (again === null) return null;
  return again ? { confirmed: info } : false;
}

/** The second, explicit confirmation of a loss; true = remove anyway, false = keep, null = cancelled. */
async function confirmLoss(wt: Worktree, info: WorktreeInspection, title: string): Promise<boolean | null> {
  const answer = await askChoice(title, `${wt.path}\n\n${tr('Tej pracy nie da się potem odzyskać.')}`, [
    { label: tr(COPY.keep), value: 'keep', primary: true },
    { label: tr('Usuń mimo to: przepadną pliki ({files}) i commity ({commits})', { files: lostFiles(info), commits: lostCommits(wt, info) }), value: 'force', danger: true },
  ]);
  return answer === null ? null : answer === 'force';
}

/**
 * Removes the worktree after the cell's terminal is gone; whether its folder is gone now. Main inspects again: when more
 * work appeared than the user accepted (the agent kept writing while the dialog was open), it refuses and the user is asked
 * again with the new numbers. `mustStay` is asked before every try: something may have begun to use it during a dialog.
 */
async function deleteWorktree(projectPath: string, wt: Worktree, confirmed?: WorktreeInspection, mustStay?: () => boolean): Promise<boolean> {
  const name = wt.branch || wt.path;
  for (let round = 0; round < 5; round++) {
    if (mustStay?.()) return false;
    let result: WorktreeRemoveResult;
    try { result = await window.mc.removeWorktree(projectPath, wt, true, confirmed); }
    catch (e) { result = { ok: false, code: 'failed', error: (e as Error).message }; }
    if (result.ok) {
      toast(tr(COPY.done, { branch: name }));
      return true;
    }
    if (result.code === 'branch') {
      toast(tr(COPY.branchStayed, { branch: wt.branch, error: result.error }), 'error');
      return true;
    }
    if (result.code === 'folder') {
      toast(tr(COPY.folderStayed, { path: fileName(wt.path) }), 'error', wt.path);
      return true;
    }
    if (result.code !== 'unsafe' || !result.inspection) {
      toast(tr(COPY.failed, { error: errorText(result.error) }), 'error');
      return false;
    }
    const again = await confirmLoss(wt, result.inspection, tr(COPY.newWork));
    if (!again) break;
    confirmed = result.inspection;
  }
  toast(tr(COPY.kept, { branch: name }));
  return false;
}

/** Whether a worktree stays because a cell or an open thread works in it; the user is told which. After `readThreads`. */
function worktreeStays(wt: Worktree): boolean {
  const user = worktreeUser(getS(), openThreads(), wt.path, window.mc.platform);
  if (user) tellWorktreeUser(user);
  return user !== null;
}

function tellWorktreeUser(user: 'cell' | 'thread'): void {
  toast(tr(user === 'cell' ? COPY.usedByCell : COPY.usedByThread));
}

/**
 * Asks about the worktree a chat thread left and removes it; whether it is gone. It stays without a question while a cell
 * or an open thread (a branch shares the folder of its thread) works in it, or other worktrees are in it: git may ignore
 * their folder, so the inspection would not count them.
 */
export async function removeThreadWorktree(projectId: string, projectPath: string, wt: Worktree): Promise<boolean> {
  const failed = (e: Error) => ({ ok: false as const, error: e.message });
  const listed = await readThreads().then(() => window.mc.git.worktrees(projectId)).catch(failed);
  if (worktreeStays(wt)) return false;
  if (!listed.ok) {
    toast(tr(COPY.checkFailed, { error: errorText(listed.error) }), 'error');
    return false;
  }
  const inside = listed.data.filter(({ path }) => (relativeInside(wt.path, path, window.mc.platform) ?? '.') !== '.');
  if (inside.length > 0) {
    toast(tr(COPY.nested, { paths: inside.map((w) => w.path).join(', ') }), 'error');
    return false;
  }
  const answer = await askWorktreeRemoval(projectPath, wt, tr('Usunąć osobną kopię plików?'));
  return answer ? deleteWorktree(projectPath, wt, answer.confirmed, () => worktreeStays(wt)) : false;
}

function killAndDispose(cellId: string): void {
  window.mc.killCell(cellId);
  releaseCellTerminal(cellId);
}

function withoutStatus(ui: ReturnType<typeof getUi>, cellId: string) {
  const { [cellId]: _s, ...statuses } = ui.statuses;
  const { [cellId]: _f, ...failures } = ui.failures;
  const { [cellId]: _d, ...statusDetails } = ui.statusDetails;
  const { [cellId]: _e, ...endedClis } = ui.endedClis;
  return { statuses, failures, statusDetails, endedClis };
}

export function releaseCellTerminal(cellId: string): void {
  terminals.dispose(cellId);
  started.delete(cellId);
  skippedInBackground.delete(cellId);
  unhold(cellId);
  forcedCells.delete(cellId);
  aliveAtStart.delete(cellId);
  setUi((ui) => {
    return {
      ...withoutStatus(ui, cellId),
      focusedCellId: ui.focusedCellId === cellId ? null : ui.focusedCellId,
      maximizedCellId: ui.maximizedCellId === cellId ? null : ui.maximizedCellId,
    };
  });
}

export function setCellColor(cellId: string, color: string | undefined): void {
  update((s) => updateCell(s, cellId, { color }));
}

export function renameCell(cellId: string, name: string): void {
  update((s) => updateCell(s, cellId, { name: name.trim() || undefined }));
}

const titlesTimers = new Map<string, number>();
const titlesRequests = new Map<string, number>();
/** Refreshes conversation titles for a project and its worktrees (debounced per project); used as default cell labels. */
export function refreshSessionTitles(projectPath: string | undefined, delay = 0): void {
  if (!projectPath) return;
  clearTimeout(titlesTimers.get(projectPath));
  titlesTimers.set(projectPath, window.setTimeout(async () => {
    titlesTimers.delete(projectPath);
    const request = (titlesRequests.get(projectPath) ?? 0) + 1;
    titlesRequests.set(projectPath, request);
    const lists = await Promise.all(sessionSearchPaths(projectPath, getS()).map((p) => window.mc.listSessions(p).catch(() => [])));
    if (titlesRequests.get(projectPath) !== request) return; // a newer refresh superseded this one
    setUi((ui) => {
      // Copied only when a title is new or changed: an unchanged answer (the 20 s refresh) leaves the store as it is.
      let sessionTitles = ui.sessionTitles;
      for (const list of lists) for (const x of list) {
        if (sessionTitles[x.id] === x.title) continue;
        if (sessionTitles === ui.sessionTitles) sessionTitles = { ...ui.sessionTitles };
        sessionTitles[x.id] = x.title;
      }
      return { sessionTitles };
    });
  }, delay));
}

/**
 * Makes room for a grid in the middle. Every route that brings one to the front (notifications, panels, a new grid) comes here:
 * one with agents shows only in CLI mode (1.3.0), so Agent mode goes there first; the terminal of a server stands in Agent mode
 * in the place of the chat, whose tab brings it back. A detached window has no mode of its own.
 */
function bringGridsUp(tab: Tab): void {
  const isAgentMode = detachedId === null && getAppMode() === 'agent';
  const isServerGridFront = isAgentMode && isServerGrid(tab);
  if (isAgentMode && !isServerGridFront) setAppMode('cli');
  showTerminalTabs();
  if (isServerGridFront) setUi({ isServerGridFront });
  revealWork();
}

export function focusCell(cellId: string): void {
  const found = findCell(getS(), cellId);
  if (!found) return;
  // A cell of a detached grid (1.0.6): its window comes up instead (it focuses the cell itself on a notification click).
  const elsewhere = windowOfCell(cellId);
  if (elsewhere) { window.mc.detach.focus(elsewhere); return; }
  bringGridsUp(found.tab);
  update((s) => setActiveTab(setActiveProject(s, found.project.id), found.project.id, found.tab.id));
  // Keep a maximized cell only if it is the one being focused; otherwise the target would be hidden.
  setUi((ui) => ({ focusedCellId: cellId, maximizedCellId: ui.maximizedCellId === cellId ? cellId : null }));
  focusWhenShown(cellId);
}

/** Gives the keyboard to the cell; not under an open dialog (an unsaved form stays up): the typing belongs there. */
function focusTerminal(cellId: string, onKeyboard?: () => void): void {
  if (!hasModalLayer()) terminals.focus(cellId, onKeyboard);
}

/** The keyboard goes to the cell once it shows. */
function focusWhenShown(cellId: string): void {
  requestAnimationFrame(() => requestAnimationFrame(() => focusTerminal(cellId)));
}

/** Who types without the keyboard being anywhere gets it after this pause: the end of a sentence with its Enter is no prompt. */
export const TYPING_PAUSE_MS = 600;

/**
 * The start: the first cell of the grid on screen is the one in use, and typing goes into it without a click, once its program
 * is there and shows. Before that the keys would be lost, or an Enter would answer a question that nobody has seen. Nothing
 * changes place for that (`focusCell` would leave Agent mode), and what has the keyboard already keeps it. A page that is only
 * loaded again (`isAppStart` false) takes no keyboard: who was typing in another cell would go on in this one. A cell of a
 * server takes none: it may ask for a password first. startup.log hears from when on typing works; a start that gives no
 * keyboard leaves no such mark, and no later click makes one.
 */
export function focusAtStart(isAppStart: boolean): void {
  const cell = activeTab(activeProject(getS()))?.cells[0];
  const cellId = cell?.id ?? null;
  setUi({ focusedCellId: cellId });
  if (cellId === null || cell?.ssh || !isAppStart) return;
  const isInPlace = () => {
    const { surface } = frameNow();
    const isFree = !document.activeElement || document.activeElement === document.body;
    return isFree && (surface === 'grid' || surface === 'split') && !getUi().settingsActive && getUi().focusedCellId === cellId;
  };
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!isInPlace()) return;
    let typedAt = -Infinity;
    const noteKey = () => { typedAt = performance.now(); };
    window.addEventListener('keydown', noteKey, true);
    const give = () => {
      if (performance.now() - typedAt < TYPING_PAUSE_MS) return void setTimeout(give, TYPING_PAUSE_MS);
      window.removeEventListener('keydown', noteKey, true);
      if (isInPlace()) focusTerminal(cellId, () => window.mc.startupMark('keyboard-ready'));
    };
    terminals.whenTakesKeys(cellId, give);
  }));
}

export function moveFocus(dx: number, dy: number): void {
  const tab = activeTab(activeProject(getS()));
  if (!tab) return;
  const idx = Math.max(0, tab.cells.findIndex((c) => c.id === getUi().focusedCellId));
  const best = neighborSlot(drawnAreas(tab), idx, dx, dy);
  if (best >= 0 && tab.cells[best]) focusCell(tab.cells[best].id);
}

/** Focuses cell `n` (1-based) of the active tab in reading order (Mod+1..9); a grid with fewer cells ignores it. */
export function focusCellAt(n: number): void {
  const tab = activeTab(activeProject(getS()));
  const index = tab ? readingOrder(tab.layout)[n - 1] : undefined;
  const cell = index === undefined ? undefined : tab?.cells[index];
  if (cell) focusCell(cell.id);
}

/** Swaps two cells of the active tab (drag and drop, keyboard); their ptys are untouched. */
export function swapCellSlots(a: string, b: string): void {
  const project = activeProject(getS());
  const tab = activeTab(project);
  if (!project || !tab || !canSwapCells(tab, a, b)) return;
  snapshotCellRects();
  update((s) => swapCellsState(s, project.id, tab.id, a, b));
  setUi({ focusedCellId: a });
  // The keyed DOM move drops the textarea focus, so give it back once the move is committed.
  focusWhenShown(a);
}

/** Moves the focused cell into the neighbouring slot in a direction (swap with whatever sits there). */
export function moveCellBy(dx: number, dy: number): void {
  const tab = activeTab(activeProject(getS()));
  const id = getUi().focusedCellId;
  if (!tab || !id || getUi().maximizedCellId || tab.cells.some((c) => isSpotlit(c.id))) return;
  const idx = tab.cells.findIndex((c) => c.id === id);
  const to = idx < 0 ? -1 : neighborSlot(tab.layout.areas, idx, dx, dy);
  if (to >= 0 && tab.cells[to]) swapCellSlots(id, tab.cells[to].id);
}

/** 1.3.1: whether the grid in front is drawn with this cell large and the rest beside it. */
export const isSpotlit = (cellId: string): boolean => getUi().spotlightCellId === cellId;

/** The areas of a grid as they are drawn: the arrows go to the cell that is seen there. */
const drawnAreas = (tab: Tab): Area[] => {
  const large = tab.cells.findIndex((c) => isSpotlit(c.id));
  return large < 0 ? tab.layout.areas : spotlightAreas(tab.layout, large);
};

/** One cell large, the rest narrow beside it; the same again gives the grid back, and another cell takes the place of the large one. */
export function toggleSpotlight(cellId?: string): void {
  const id = cellId ?? getUi().focusedCellId;
  if (!id || (findCell(getS(), id)?.tab.cells.length ?? 0) < 2) return;
  setUi((ui) => ({ spotlightCellId: ui.spotlightCellId === id ? null : id, maximizedCellId: null, focusedCellId: id }));
  requestAnimationFrame(() => focusTerminal(id));
}

/** The one line the user has about a cell; an empty one removes it. */
export async function editCellNote(cellId: string): Promise<void> {
  const cell = findCell(getS(), cellId)?.cell;
  if (!cell) return;
  const text = await askText(tr('Opis komórki'), cell.note ?? '', tr('Do czego służy ta komórka?'));
  if (text !== null) update((s) => updateCell(s, cellId, { note: cleanCellNote(text.replace(/\s+/g, ' ').trim().slice(0, MAX_CELL_NOTE)) }));
}

export function toggleMaximize(cellId?: string): void {
  const id = cellId ?? getUi().focusedCellId;
  if (!id) return;
  setUi((ui) => ({ maximizedCellId: ui.maximizedCellId === id ? null : id, focusedCellId: id }));
  requestAnimationFrame(() => focusTerminal(id));
}

// ── projects ────────────────────────────────────────────────────────────────

/** A new project folder at the end of the Projects panel (shown if hidden). Returns its id. */
/** 1.2.5: the name is asked first; a cancelled dialog makes no folder and leaves the page and the panel as they were. */
export async function createProjectFolder(): Promise<string | null> {
  const name = (await askText(tr('Nazwa folderu'), tr('Nowy folder')))?.trim();
  if (!name) return null;
  leaveSettings();
  showSidePanel();
  leaveMainViews(); // a page keeps the panel aside
  let id = '';
  update((s) => { const r = addFolder(s, name); id = r.folderId; return r.state; });
  return id;
}

export async function renameProjectFolder(id: string, current: string): Promise<void> {
  const next = await askText(tr('Nazwa folderu'), current);
  if (next?.trim()) update((s) => updateFolder(s, id, { name: next.trim() }));
}

export async function createProject(): Promise<void> {
  const path = await window.mc.pickFolder();
  if (!path) return;
  leaveSettings();
  addProjectFolder(path);
}

/**
 * Adds a folder as a project and makes it the active one (a folder that already is a project is just switched to).
 * Returns the project's id.
 */
export function addProjectFolder(path: string): string {
  const existing = getS().projects.find((p) => normalizeProjectPath(p.path) === normalizeProjectPath(path));
  if (existing) { switchProject(existing.id); return existing.id; }
  update((s) => addProject(s, { name: basename(path), path }));
  return getS().activeProjectId ?? '';
}

export function switchProject(projectId: string): void {
  showTerminalTabs();
  update((s) => setActiveProject(s, projectId));
  const p = getS().projects.find((x) => x.id === projectId);
  const tab = activeTab(p ?? null);
  const cellId = tab?.cells[0]?.id;
  setUi({ maximizedCellId: null, focusedCellId: cellId ?? null });
  if (cellId) focusWhenShown(cellId);
}

export async function removeProject(projectId: string): Promise<void> {
  const p = getS().projects.find((x) => x.id === projectId);
  if (!p) return;
  const live = p.tabs.reduce((n, t) => n + t.cells.length, 0);
  const { tasks, messages } = getS().automation;
  const aiItems = tasks.some((t) => t.projectId === projectId) || messages.some((m) => m.projectId === projectId);
  // Working agents are named like in the tab and cell confirmation (one dialog here: removing a project always asks).
  const busy = await window.mc.updateBusy().catch(() => null);
  const working = workingCells(p.tabs.flatMap((t) => t.cells.map((c) => c.id)));
  const waiting: string[] = [];
  if (busy) {
    // Its threads and runs are stopped with it (agent_work.rs), the ones that wait too.
    const chat = splitChatWork(chatWorkIn(busy.chat, projectId), working.map((w) => w.cellId));
    working.push(...chat.working, ...chat.asking);
    waiting.push(...chat.waiting.map((w) => w.label));
  }
  const choice = await askChoice(
    tr('Usunąć projekt „{name}” z listy?', { name: p.name }),
    tr('Folder na dysku zostaje nietknięty.') + (live ? ' ' + tr('Zamkniętych zostanie {count} terminali.', { count: live }) : '')
      + (aiItems ? ' ' + tr('Zadania i wiadomości agentów tego projektu zostaną usunięte.') : '')
      + (working.length ? '\n\n' + tr('Pracujący agenci ({count}): {names}. Ich praca zostanie przerwana.', { count: working.length, names: namesList(working.map((w) => w.label)) }) : '')
      + (waiting.length ? '\n\n' + tr('Czekające przepływy pracy ({count}): {names}. Zostaną anulowane.', { count: waiting.length, names: namesList(waiting) }) : ''),
    [{ label: tr("Usuń z listy"), value: 'yes', danger: true }],
  );
  if (choice !== 'yes') return;
  dropProject(projectId);
}

/** What removing a project does once the user allowed it (the panel's question, or unimux's MCP dialog): its terminals are
 * stopped and released, then the state change also drops its AI tasks, messages and an emptied folder. Never the disk. */
export function dropProject(projectId: string): void {
  const p = getS().projects.find((x) => x.id === projectId);
  if (!p) return;
  for (const t of p.tabs) for (const c of t.cells) killAndDispose(c.id);
  update((s) => removeProjectState(s, projectId));
}

export async function relocateProject(projectId: string): Promise<void> {
  const path = await window.mc.pickFolder();
  if (!path) return;
  update((s) => ({ ...s, projects: s.projects.map((p) => (p.id === projectId ? { ...p, path } : p)) }));
  setUi((ui) => {
    const { [projectId]: _, ...rest } = ui.missingPaths;
    return { missingPaths: rest };
  });
}

// ── tabs ────────────────────────────────────────────────────────────────────

export interface TabSpecCell {
  model?: string;
  color?: string;
  profileId: string;
  role?: import('../../shared/automation').AgentRole;
  worktree: boolean;
  /** An existing worktree the cell works in (a resumed worktree conversation); `worktree` then creates nothing. */
  existingWorktree?: Worktree;
  name?: string;
  prompt?: string;
  session?: CellSession;
  /** A saved SSH host: the cell becomes an SSH session (a deleted host gives a local shell). */
  sshHostId?: string;
  /** 1.1.1: the absolute folder the cell starts in (a grid template's folder, resolved by templates.ts); absent = the project folder. */
  dir?: string;
  /** 1.1.1: the cell starts with its alerts muted. */
  muted?: true;
  /** 1.3.0: the catalog agent the cell starts with, also in a resumed `session`. */
  agentRef?: string;
}

/** Opens a new tab and resolves to the ids of its cells (none when it could not be created). */
export async function openTab(projectId: string, layout: GridLayout, cells: TabSpecCell[], name?: string): Promise<string[]> {
  const project = getS().projects.find((p) => p.id === projectId);
  if (!project) return [];
  const isShell = (spec: TabSpecCell): boolean => getProfile(getS(), spec.profileId).cli === 'shell';
  // SSH cells, resumed sessions and own agents take the direct path; MCP's create_grid never sees hosts (R2).
  if (!cells.some((cell) => cell.session || cell.sshHostId || cell.agentRef)) {
    try {
      const created = await window.mc.automation('create_grid', {
        projectId, name: name?.trim() || nextTabName(project, getS().settings.language), layout,
        cells: layout.areas.map((_, i) => {
          const spec = cells[i] ?? cells[cells.length - 1] ?? { profileId: getS().settings.lastProfileId, worktree: false };
          return { profileId: spec.profileId, model: spec.model, color: spec.color, role: isShell(spec) ? undefined : spec.role, name: spec.name?.trim() || undefined,
            worktree: spec.worktree, prompt: isShell(spec) ? undefined : spec.prompt?.trim() || undefined,
            ...(spec.dir && !spec.worktree ? { dir: spec.dir } : {}), ...(spec.muted ? { muted: true as const } : {}) };
        }),
      }) as { gridId: string; cellIds: string[] };
      update((s) => setActiveTab(setActiveProject(s, projectId), projectId, created.gridId));
      if (created.cellIds[0]) focusCell(created.cellIds[0]);
      update((s) => updateSettings(s, { lastProfileId: cells[0]?.profileId ?? s.settings.lastProfileId }));
      return created.cellIds;
    } catch (error) { toast(tr('Nie udało się utworzyć siatki: {error}', { error: String(error) }), 'error'); }
    return [];
  }
  const tabName = name ?? undefined;
  // A preset can outlive the shell profile it names; SSH cells always get a present one.
  let sshProfileId: string | undefined;
  if (cells.some((cell) => cell.sshHostId)) update((s) => { const r = ensureShellProfile(s); sshProfileId = r.profileId; return r.s; });
  const specs: Array<{ model?: string; color?: string; profileId: string; role?: import('../../shared/automation').AgentRole; name?: string; startupPrompt?: string; worktree?: Worktree; session?: CellSession; ssh?: { hostId: string }; dir?: string; muted?: true; agentRef?: string }> = [];
  const copies: Worktree[] = [];
  for (let i = 0; i < layout.areas.length; i++) {
    const spec = cells[i] ?? cells[cells.length - 1] ?? { profileId: getS().settings.lastProfileId, worktree: false };
    let worktree: Worktree | undefined = spec.sshHostId ? undefined : spec.existingWorktree;
    if (!worktree && spec.worktree && !spec.sshHostId) {
      try {
        worktree = await window.mc.createWorktree(project.path, `${tabName ?? 'grid'}-${i + 1}`);
        copies.push(worktree);
      } catch (e) {
        // Like `create_grid`: an agent that was to have a copy of its own never starts in the folder of the project.
        for (const copy of copies.reverse()) await window.mc.removeWorktree(project.path, copy, true).catch(() => undefined);
        toast(tr('Nie udało się utworzyć siatki: {error}', { error: errorText((e as Error).message) }), 'error');
        return [];
      }
    }
    const host = spec.sshHostId ? getS().sshHosts.find((h) => h.id === spec.sshHostId) : undefined;
    specs.push({ profileId: host && sshProfileId ? sshProfileId : spec.profileId, model: spec.model, color: spec.color, role: host || isShell(spec) ? undefined : spec.role, name: sshSpecName(spec.name, host), startupPrompt: host || isShell(spec) ? undefined : spec.prompt, worktree, session: spec.session, ...(host ? { ssh: { hostId: host.id } } : {}),
      ...(spec.dir && !host ? { dir: spec.dir } : {}), ...(spec.muted ? { muted: true as const } : {}), ...(spec.agentRef && !host ? { agentRef: spec.agentRef } : {}) });
  }
  update((s) => setActiveProject(addTab(s, projectId, { name: tabName, layout, cells: specs }), projectId));
  const tab = activeTab(getS().projects.find((p) => p.id === projectId) ?? null);
  // Marked before React renders the new cells (their views start them on mount): a grid of hosts connects on open (R19).
  for (const c of tab?.cells ?? []) if (c.ssh) connectOnMount.add(c.id);
  if (tab?.cells[0]) focusCell(tab.cells[0].id);
  // An SSH grid does not change the profile new agents get (L9).
  if (!specs.every((spec) => spec.ssh)) update((s) => updateSettings(s, { lastProfileId: specs[0]?.profileId ?? s.settings.lastProfileId }));
  return tab?.cells.map((c) => c.id) ?? [];
}

export function quickTab(profileId?: string): void {
  const p = activeProject(getS());
  if (!p) return void createProject();
  void openTab(p.id, layoutForCount(1), [{ profileId: profileId ?? getS().settings.lastProfileId, worktree: false }]);
}

export async function addAgent(profileId: string, worktree = false): Promise<void> {
  const p = activeProject(getS());
  if (!p) return void createProject();
  const tab = activeTab(p);
  if (!tab) { await openTab(p.id, layoutForCount(1), [{ profileId, worktree }]); return; }
  if (tab.cells.length >= 20) return toast(tr("Siatka ma już maksymalnie 20 komórek"), 'error');
  let wt: Worktree | undefined;
  if (worktree) {
    try {
      wt = await window.mc.createWorktree(p.path, `${tab.name}-${tab.cells.length + 1}`);
    } catch (e) {
      // Never in the folder of the project instead.
      toast(tr('Nie udało się utworzyć kopii plików: {error}', { error: (e as Error).message }), 'error');
      return;
    }
  }
  update((s) => updateSettings(addCell(s, p.id, tab.id, profileId, { worktree: wt }), { lastProfileId: profileId }));
  const newTab = activeTab(activeProject(getS()));
  const cell = newTab?.cells[newTab.cells.length - 1];
  if (cell) focusCell(cell.id);
}

export async function closeTab(projectId: string, tabId: string): Promise<void> {
  const asked = getS().projects.find((p) => p.id === projectId)?.tabs.find((t) => t.id === tabId);
  if (!asked) return;
  if (!(await confirmCloseWorking(asked.cells.map((c) => c.id), 'tab'))) return;
  // The grid as it is now: cells may have been added or removed while the question was open.
  const tab = getS().projects.find((p) => p.id === projectId)?.tabs.find((t) => t.id === tabId);
  if (!tab) return;
  for (const c of tab.cells) killAndDispose(c.id);
  // The grid in front closes: its neighbour in the strip comes to the front (also a tab of another project), as in a browser.
  const strip = currentStrip();
  const neighbour = strip.active === `grid:${tabId}` ? neighbourAfterClose(strip.shown, strip.active) : null;
  update((s) => closeTabState(s, projectId, tabId));
  if (neighbour) activateWorkspaceKey(neighbour);
  toast(tr('Zakładka „{name}” trafiła do historii', { name: tab.name }));
}

export function restoreArchived(projectId: string, archivedId: string): void {
  update((s) => setActiveProject(restoreTab(s, projectId, archivedId), projectId));
  const tab = activeTab(getS().projects.find((p) => p.id === projectId) ?? null);
  if (tab?.cells[0]) focusCell(tab.cells[0].id);
}

/**
 * Brings a grid to the front; a grid of another project switches the project too (1.0.0: the strip holds all projects).
 */
export function selectTab(projectId: string, tab: Tab): void {
  // A grid in its own window (1.0.6): that window comes up; the main window never shows it meanwhile.
  const elsewhere = detachedWindowOf(`grid:${tab.id}`);
  if (elsewhere) { window.mc.detach.focus(elsewhere.id); return; }
  bringGridsUp(tab);
  update((s) => focusGrid(s, projectId, tab.id));
  setUi({ maximizedCellId: null, focusedCellId: tab.cells[0]?.id ?? null });
  const id = tab.cells[0]?.id;
  if (id) focusWhenShown(id);
}

// ── sessions ────────────────────────────────────────────────────────────────

function profileFor(cli: ProviderId): Profile {
  const s = getS();
  const last = s.profiles.find((p) => p.id === s.settings.lastProfileId);
  return last?.cli === cli ? last : (s.profiles.find((p) => p.cli === cli) ?? getProfile(s, 'shell'));
}

/** `dir`: the folder a new cell works in when it is neither the project's nor a worktree. */
export function resumeSession(info: SessionInfo, target: 'cell' | 'newCell' | 'newTab', dir?: string): void {
  const p = activeProject(getS());
  if (!p) return;
  const profile = profileFor(info.cli);
  const session: CellSession = { cli: info.cli, id: info.id, confirmed: true };
  // A conversation of a worktree resumes in that folder (the cell is bound to the worktree); a removed folder cannot.
  const wt = info.worktree;
  if (wt && !wt.exists) return void toast(tr('Kopii plików {name} już nie ma, więc tej rozmowy nie da się wznowić: {path}', { name: wt.label, path: fileName(wt.path) }), 'error', wt.path);
  // Adopted: the cell joins the folder but never owns its branch (closing it never deletes the branch); an unknown branch stays ''.
  const worktree: Worktree | undefined = wt ? { path: wt.path, branch: wt.branch ?? '', adopted: true } : undefined;
  const focused = getUi().focusedCellId;
  const focusedCell = focused ? findCell(getS(), focused)?.cell : undefined;
  // The active cell can take it only when it works in the same folder (Claude and Codex resume a conversation per folder).
  if (target === 'cell' && focused && focusedCell && sameFolder(focusedCell.worktree?.path, worktree?.path)) {
    update((s) => updateCell(s, focused, { profileId: profile.id, session, agentRef: info.agentRef }));
    restartCell(focused, 'resume');
    focusCell(focused); // like a new cell: it may be behind Agent mode, a page or a file tab
    return;
  }
  const tab = activeTab(p);
  if ((target === 'newCell' || target === 'cell') && tab) {
    update((s) => addCell(s, p.id, tab.id, profile.id, { session, ...(worktree ? { worktree } : {}), ...(dir ? { dir } : {}), agentRef: info.agentRef }));
    const t = activeTab(activeProject(getS()));
    const cell = t?.cells[t.cells.length - 1];
    if (cell) focusCell(cell.id);
    return;
  }
  void openTab(p.id, layoutForCount(1), [{ profileId: profile.id, worktree: false, ...(worktree ? { existingWorktree: worktree } : {}), ...(dir ? { dir } : {}), session, agentRef: info.agentRef }], info.title.slice(0, 24));
}

const sameFolder = (a: string | undefined, b: string | undefined): boolean =>
  (a ? normalizeProjectPath(a) : '') === (b ? normalizeProjectPath(b) : '');

// ── snippets ────────────────────────────────────────────────────────────────

/**
 * Pastes a snippet: into the focused cell, a given cell, or every cell of the active tab. `entered`: values of its variables
 * already typed (the Library editor), passed to the values dialog (snippetSend.ts `fillSnippetForCells`).
 */
export function sendSnippet(snippet: Snippet, target: 'focused' | 'all' | { cellId: string }, entered?: Record<string, string>): void {
  const tab = activeTab(activeProject(getS()));
  if (!tab) return toast(tr("Najpierw otwórz siatkę w projekcie"), 'error');
  let ids: string[];
  if (target === 'all') ids = tab.cells.map((c) => c.id);
  else if (target === 'focused') {
    const f = getUi().focusedCellId;
    ids = [f && tab.cells.some((c) => c.id === f) ? f : tab.cells[0].id];
  } else ids = [target.cellId];
  // A snippet with {{variables}} asks for their values first and is filled in for each cell (snippetSend.ts).
  if (snippetNeedsValues(snippet)) {
    void fillSnippetForCells(snippet, ids, entered).then((texts) => { if (texts?.size) void deliverSnippet([...texts.keys()], (id) => texts.get(id)!, snippet.autoSend); });
    return;
  }
  void deliverSnippet(ids, () => snippet.text, snippet.autoSend);
}

/** A program that takes no paste as one block runs every line of it, and an agent may have written the text: all of it is shown first. */
function confirmLines(texts: Set<string>): Promise<boolean> {
  const shown = createElement('pre', { key: 'text', tabIndex: 0 }, visibleText([...texts].join('\n\n')));
  return requestConfirm({
    title: tr('Wkleić tekst wiersz po wierszu?'),
    message: [tr('Ten terminal nie przyjmuje wielu linii naraz, więc każda z nich uruchomi się od razu jako osobne polecenie.'), shown],
    confirmLabel: tr('Wklej'),
    cautious: true,
  });
}

/** Puts a text into a cell without sending it. */
export const pasteIntoCell = (cellId: string, text: string): void => void deliverSnippet([cellId], () => text, false);

async function deliverSnippet(ids: string[], textFor: (cellId: string) => string, autoSend: boolean): Promise<void> {
  // Cells that never started have no agent to receive the text yet (it would hit the bare shell
  // before the launch command): start them, but don't paste.
  const ready = ids.filter((id) => started.has(id));
  ids.filter((id) => !started.has(id)).forEach((id) => ensureStarted(id));
  if (ready.length < ids.length) toast(tr('Komórki w trakcie startu: {count}. Wklej do nich ponownie za chwilę.', { count: ids.length - ready.length }));
  const takesLines = (id: string) => /[\r\n]/.test(textFor(id)) && !terminals.bracketedPaste(id);
  const byLine = new Set(ready.filter(takesLines));
  for (const id of ready) if (!byLine.has(id)) terminals.paste(id, textFor(id), autoSend);
  if (ids.length === 1) focusCell(ids[0]);
  if (byLine.size > 0 && await confirmLines(new Set([...byLine].map(textFor)))) {
    for (const id of byLine) if (started.has(id)) terminals.paste(id, textFor(id), autoSend);
  }
}
