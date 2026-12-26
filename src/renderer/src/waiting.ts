// "Czeka na Ciebie" (1.0.9) in the renderer. Every window keeps `ui.waits` for its own cells (what they wait for, since when,
// whether the user has looked at them: shared/waiting.ts) and reports them to main (main/detachedWindows.ts), which passes a
// detached window's reports on to the main window; the main window therefore has the list of every window and decides "next /
// previous waiting cell" (a detached window forwards the shortcut). Showing a cell goes through main, which brings up the
// window that has it. A window that just took a grid (or reloaded) starts from the marks main kept, so the times stay.
import { useEffect, useState } from 'react';
import { cellOwners, ownsCell } from '../../shared/detached';
import { activeProject, activeTab } from '../../shared/state';
import type { AppState } from '../../shared/types';
import { ATTENTION_KINDS, nextMark, normalizeWaitMark, sameMark, seeMark, stepWaiting, waitingEntries, type WaitingEntry, type WaitMark } from '../../shared/waiting';
import { focusCell } from './actions';
import { tr } from './i18n';
import { getS, getUi, setUi, toast, useStore } from './store';
import { detachedId } from './windowRole';
import { isWindowShown, onWindowShown } from './windowShown';
// The card flash: every window (a detached one too) needs it.
import './components/waitingPanel.css';

// ── tracking ─────────────────────────────────────────────────────────────────

let tracking = false;
/** The cell the last step (or the user) went to, in any window: "next" goes on from it while it is still listed. */
let cursor: string | null = null;
/** How long the cursor's cell had been waiting when it was shown: the place in the list once it is read and gone. */
let cursorSince: number | undefined;
/** The list (cell ids, in order) when the cursor was set: where "next" goes on once the cursor's cell has left it. */
let cursorOrder: string[] = [];

/** Puts the cursor on a cell, remembering its place in the list as it is now. */
function setCursor(cellId: string, waits: Readonly<Record<string, WaitMark>>): void {
  cursor = cellId;
  cursorSince = waits[cellId]?.since;
  cursorOrder = currentWaiting().map((e) => e.cellId);
}
let queued = false;
/** The marks main kept are here: until then this window decides nothing, or it would report every wait as one that begins now. */
let ready = false;
/** Cells whose mark is still the one main kept or another window reported: it says more than the status that came with it. */
const kept = new Set<string>();

/**
 * What the status of a cell that was taken over cannot tell: which question its CLI asks, and why its turn ended (interrupted,
 * a limit before the terminal is here). It never replaces the mark that came with the cell.
 */
function saysLess(cellId: string, mark: WaitMark | undefined, came: WaitMark | undefined): boolean {
  if (!came || !mark) return false;
  if (mark.kind === 'input') return ATTENTION_KINDS.has(came.kind);
  const { statusDetails, failures } = getUi();
  return mark.kind === 'done' && !statusDetails[cellId] && failures[cellId] === undefined;
}

/** The user is looking at this window: it has the keyboard focus and is not minimized. */
const looking = (): boolean => document.hasFocus() && isWindowShown();

/** The cells of the grid in front that this window shows, all or the maximized one. */
export function cellsInFront(s: AppState, { maximizedCellId: max }: Pick<ReturnType<typeof getUi>, 'maximizedCellId'>): string[] {
  const cells = activeTab(activeProject(s))?.cells.map((c) => c.id) ?? [];
  const owners = cellOwners(s);
  return cells.filter((id) => (!max || max === id || !cells.includes(max)) && ownsCell(owners, detachedId, id));
}

/** Recomputes the marks of this window's cells; called (batched) after every status, detail, focus or layout change. */
function recompute(): void {
  queued = false;
  const { s, ui } = useStore.getState();
  const now = Date.now();
  const owners = cellOwners(s);
  const seenCell = looking() ? ui.focusedCellId : null;
  // The main window sees its own grid; of the others it knows only what they say.
  const front = new Set(detachedId !== null && looking() ? cellsInFront(s, ui) : []);
  const known = new Set<string>();
  let next: Record<string, WaitMark> | null = null;
  const put = (cellId: string, mark: WaitMark | undefined) => {
    next ??= { ...ui.waits };
    if (mark) next[cellId] = mark; else delete next[cellId];
  };
  for (const p of s.projects) for (const t of p.tabs) for (const c of t.cells) {
    known.add(c.id);
    // Another window's cell: the main window keeps what that window reported, also when the cell comes back.
    if (!ownsCell(owners, detachedId, c.id)) { kept.add(c.id); continue; }
    const prev = ui.waits[c.id];
    // A cell this window has no status for yet (a grid that just moved here, a reload) keeps the mark it came with.
    const statusKnown = ui.statuses[c.id] !== undefined;
    let mark = statusKnown || !prev ? nextMark(prev, ui.statuses[c.id] ?? 'idle', ui.statusDetails[c.id], ui.failures[c.id], now) : prev;
    if (mark !== prev && !(kept.has(c.id) && saysLess(c.id, mark, prev))) kept.delete(c.id);
    else mark = prev;
    if (mark?.inFront) {
      const { inFront: _old, ...own } = mark;
      mark = own;
    }
    if (mark && seenCell === c.id) mark = seeMark(mark, now);
    if (mark !== prev) put(c.id, mark);
    report(c.id, mark && front.has(c.id) ? { ...mark, inFront: true } : mark, statusKnown);
  }
  for (const id of Object.keys(ui.waits)) if (!known.has(id)) put(id, undefined);
  if (next) setUi({ waits: next });
}

/** What this window last told main about each of its cells (null: that it waits for nothing). */
const sent = new Map<string, WaitMark | null>();

/** Reports a cell's mark to main when it changed; "nothing" is not reported for a cell this window knows nothing about yet. */
function report(cellId: string, mark: WaitMark | undefined, known: boolean): void {
  const value = mark ?? null;
  if (sent.has(cellId) ? sameMark(sent.get(cellId) ?? undefined, mark) : !value && !known) return;
  sent.set(cellId, value);
  window.mc.detach.wait(cellId, value);
}

function schedule(): void {
  if (queued || !ready) return;
  queued = true;
  queueMicrotask(recompute);
}

/** Starts tracking this window's cells (once); the main window also takes in what the detached windows report. */
export function initWaitTracking(): void {
  if (tracking) return;
  tracking = true;
  useStore.subscribe((st, prev) => {
    const a = st.ui, b = prev.ui;
    // It worked again, or the question or the failure it had is over (a denied permission ends the turn without any work).
    if (a.statuses !== b.statuses || a.statusDetails !== b.statusDetails || a.failures !== b.failures) for (const id of kept) {
      if ((a.statuses[id] ?? 'waiting') !== 'waiting' || (b.statusDetails[id] && !a.statusDetails[id]) || (id in b.failures && !(id in a.failures))) kept.delete(id);
    }
    if (a.statuses !== b.statuses || a.statusDetails !== b.statusDetails || a.failures !== b.failures || a.focusedCellId !== b.focusedCellId
      || a.maximizedCellId !== b.maximizedCellId || st.s.projects !== prev.s.projects || st.s.detachedWindows !== prev.s.detachedWindows) schedule();
    // The user moved to another cell: "next" goes on from there.
    if (a.focusedCellId !== b.focusedCellId && a.focusedCellId && a.focusedCellId !== cursor) setCursor(a.focusedCellId, a.waits);
  });
  // Coming back to the window: the focused cell has been seen. Leaving it: its cells are not in front of the user any more.
  window.addEventListener('focus', schedule);
  window.addEventListener('blur', schedule);
  onWindowShown(schedule);
  const take = (cellId: string, raw: unknown) => {
    const mark = raw === null ? null : normalizeWaitMark(raw);
    sent.set(cellId, mark);
    setUi((ui) => {
      if (!mark) {
        if (!(cellId in ui.waits)) return {};
        const { [cellId]: _gone, ...waits } = ui.waits;
        return { waits };
      }
      return { waits: { ...ui.waits, [cellId]: mark } };
    });
  };
  // The marks main kept: the main window gets every window's, a detached window its own cells'.
  void window.mc.detach.waits().catch(() => []).then((list) => {
    const waits: Record<string, WaitMark> = {};
    for (const { cellId, mark: raw } of list) {
      const mark = normalizeWaitMark(raw);
      if (!mark || cellId in getUi().waits) continue;
      waits[cellId] = mark;
      sent.set(cellId, mark);
      kept.add(cellId);
    }
    setUi((ui) => ({ waits: { ...waits, ...ui.waits } }));
    ready = true;
    schedule();
  });
  if (detachedId === null) {
    window.mc.on('detach:wait', (cellId, mark) => take(cellId, mark));
    window.mc.on('waiting:step', (dir) => stepToWaiting(dir === -1 ? -1 : 1));
  }
}

// ── the list ─────────────────────────────────────────────────────────────────

/** The cells that wait, the longest wait first. */
export function currentWaiting(): WaitingEntry[] {
  return waitingEntries(getS().projects, getUi().waits);
}

/** "Now" for the "3 min" texts: refreshed every 30 s while mounted and the window is shown, never otherwise. */
export function useWaitClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer || !isWindowShown()) return;
      setNow(Date.now());
      timer = setInterval(() => setNow(Date.now()), 30_000);
    };
    const stop = () => { if (timer) clearInterval(timer); timer = null; };
    const off = onWindowShown((shown) => (shown ? start() : stop()));
    start();
    return () => { stop(); off(); };
  }, [active]);
  return now;
}

// ── navigation ───────────────────────────────────────────────────────────────

/** Shows a cell of the list; "next / previous waiting cell" goes on from it. */
export function revealWaiting(cellId: string): void {
  setCursor(cellId, getUi().waits);
  showCellAnywhere(cellId);
}

/** Shows a cell wherever it is: its grid comes to the front (its window, if detached) and its terminal gets the focus. */
export function showCellAnywhere(cellId: string): void {
  if (!ownsCell(cellOwners(getS()), detachedId, cellId)) {
    // Main brings up the window that has the cell and has it focus the cell.
    if (detachedId === null) window.mc.detach.revealCell(cellId);
    return;
  }
  // A cell of this window: shown at once; main also raises the window when another app is in front.
  revealCell(cellId);
  if (detachedId === null && !document.hasFocus()) window.mc.detach.revealCell(cellId);
}

/** Focuses a cell of this window and flashes its card once (a notification click, the list, the next / previous step). */
export function revealCell(cellId: string): void {
  focusCell(cellId);
  requestAnimationFrame(() => requestAnimationFrame(() => flashCard(cellId)));
}

function flashCard(cellId: string): void {
  const card = document.querySelector<HTMLElement>(`.cell[data-cell-id="${CSS.escape(cellId)}"]`);
  if (!card) return;
  card.classList.remove('wait-flash');
  card.removeAttribute('data-flash');
  void card.offsetWidth; // restart the animation
  card.classList.add('wait-flash');
  card.setAttribute('data-flash', 'wait'); // read by the real-app scripts
  window.setTimeout(() => { card.classList.remove('wait-flash'); card.removeAttribute('data-flash'); }, 1300);
}

/** "Next / previous waiting cell": in a detached window the main window (which has every window's list) decides. */
export function stepToWaiting(dir: 1 | -1): void {
  if (detachedId !== null) { window.mc.detach.waitStep(dir); return; }
  // A muted cell counts nowhere, so it is no stop on the way either.
  const list = currentWaiting().filter((entry) => !entry.muted);
  const target = cursor ? stepWaiting(list, cursor, dir, cursorSince, cursorOrder) : stepWaiting(list, getUi().focusedCellId, dir);
  if (!target) { toast(tr('Nic na Ciebie nie czeka.')); return; }
  revealWaiting(target);
}
