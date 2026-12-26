// How a window follows the CLIs in its cells: their statuses and details from the terminals into the store (badges, the prompt
// queue, the question before a quit read them there) and to the backend, and their hooks into the terminals. The main window and
// every detached one start this before their first cell shows: a status that a cell takes over from an earlier page
// (terminals.takeOver) is told once, and a hook that nobody hears is gone.
import { isAuxPtyId } from '../../shared/cliInstall';
import { cellCwd, findCell, getProfile } from '../../shared/state';
import { cellStopped } from './actions';
import { alertForStatus } from './alerts';
import { handleCellHook, initLoginResume } from './loginResume';
import { cellTitle } from './cellNames';
import { tr } from './i18n';
import { goOnCellQueue } from './promptQueue';
import { getS, getUi, setUi, type Ui } from './store';
import { terminals } from './terminals/TerminalManager';
import { noteAgentTurnEnd } from './turnRefresh';

/**
 * A Codex cell just finished a turn. Cells with a working notify hook are bound exactly by the hook (main process); this
 * heuristic (the freshest unclaimed session file of the folder) only serves cells whose hook never reported.
 */
function bindCodexSession(cellId: string): void {
  const found = findCell(getS(), cellId);
  if (!found || found.cell.session || getProfile(getS(), found.cell.profileId).cli !== 'codex') return;
  void window.mc.bindCodexSession(cellId, cellCwd(found.project, found.cell));
}

/** `record` with the entry of a cell, or without it. */
function withEntry<T>(record: Record<string, T>, cellId: string, value: T | undefined): Record<string, T> {
  const { [cellId]: _old, ...rest } = record;
  return value === undefined ? rest : { ...rest, [cellId]: value };
}

/** What the window calls a cell. */
function nameOf(cellId: string): string | undefined {
  const s = getS();
  const cell = findCell(s, cellId)?.cell;
  return cell && cellTitle(cell, s, getUi().sessionTitles, tr);
}

let following = false;

/** `waits`: a cell of this window began to wait. */
export function followCells(waits: (cellId: string) => void = () => undefined): void {
  if (following) return;
  following = true;
  terminals.onStatus((cellId, status, prev, cause, reason, hooked, info) => {
    if (isAuxPtyId(cellId)) return; // login and install windows are not cells
    // Main relays the status of a detached window to the main window too (its badges and its quit question count that grid's agents).
    const ended = terminals.detail(cellId);
    window.mc.reportCellStatus(cellId, status, reason, hooked, ended?.kind === 'cli-exited', ended?.kind === 'cli-exited' ? ended.code : undefined, info?.error, { name: nameOf(cellId), ...terminals.askOf(cellId) });
    setUi((ui) => {
      const { [cellId]: previous, ...rest } = ui.failures;
      const failures = status === 'waiting' && reason === 'error' ? { ...rest, [cellId]: info?.error ?? 'unknown' } : previous === undefined ? ui.failures : rest;
      return { statuses: { ...ui.statuses, [cellId]: status }, failures };
    });
    if (status !== 'waiting') return;
    // A turn ended: the Files tree and the Git views of its project (or worktree) are read again, debounced (turnRefresh).
    if (prev === 'working') noteAgentTurnEnd(cellId);
    alertForStatus(cellId, status, prev, cause, reason, hooked, info);
    if (!hooked) bindCodexSession(cellId); // a cell whose notify hook works is bound by its committed turn ends instead
    waits(cellId);
  });
  // The short reason of a status ("czeka na zgodę: Bash", "praca: Edit") for the cell card.
  terminals.onDetail((cellId, detail) => {
    if (isAuxPtyId(cellId)) return;
    // 1.1.4: a CLI that ended right after starting leaves the status idle (no status change to report): main hears the end here.
    if (detail?.kind === 'cli-exited') window.mc.reportCellStatus(cellId, terminals.status(cellId), undefined, false, true, detail.code);
    const hasEnded = terminals.cliEnded(cellId);
    setUi((ui) => ({
      ...(detail || cellId in ui.statusDetails ? { statusDetails: withEntry(ui.statusDetails, cellId, detail) } : {}),
      ...(hasEnded !== cellId in ui.endedClis ? { endedClis: withEntry(ui.endedClis, cellId, hasEnded || undefined) } : {}),
    }));
  });
  terminals.onExit((cellId) => {
    if (isAuxPtyId(cellId)) return;
    // Shell exited (e.g. user typed `exit`) - keep the cell, offer a restart from its header.
    setUi((ui) => {
      const { [cellId]: _f, ...failures } = ui.failures;
      return { statuses: { ...ui.statuses, [cellId]: 'exited' }, failures };
    });
  });
  window.mc.on('cell:restarted', (cellId, withPrompt) => { terminals.prepareSpawn(cellId); terminals.syncSize(cellId); if (withPrompt) terminals.promptGiven(cellId); goOnCellQueue(cellId); });
  window.mc.on('cell:stopped', cellStopped);
  window.mc.on('cell:hook', handleCellHook);
  // 1.2.8: cells stopped at the usage limit get `continue` when the live Claude login moves to another account.
  initLoginResume();
}

/**
 * What the backend knows of the running cells, for the first state of the page: the terminals are taken over one by one after
 * it (takeOverRunning), those of a detached window never, and all count for the badges and the question before a quit.
 * `isHere`: this window shows the cell; of the others it only knows the status, as `detach:status` tells it.
 */
export async function knownStatuses(cellIds: readonly string[], isHere: (cellId: string) => boolean): Promise<Pick<Ui, 'statuses' | 'failures' | 'statusDetails'>> {
  const known: Pick<Ui, 'statuses' | 'failures' | 'statusDetails'> = { statuses: {}, failures: {}, statusDetails: {} };
  await Promise.all(cellIds.map(async (id) => {
    const signals = await window.mc.cellSignals(id, true).catch(() => null);
    if (signals?.status !== 'working' && signals?.status !== 'waiting') return;
    known.statuses[id] = signals.status;
    if (signals.status !== 'waiting' || !isHere(id)) return;
    if (signals.reason === 'error') known.failures[id] = signals.error ?? 'unknown';
    if (signals.reason === 'attention') known.statusDetails[id] = { kind: 'input' };
  }));
  return known;
}
