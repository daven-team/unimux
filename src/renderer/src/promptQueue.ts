// The prompt queue of agent cells (1.0.9), renderer side: watches the status of every cell with queued prompts and sends the
// next one when the agent finished its turn and is idle at its prompt (shared/promptQueue.ts decides). A prompt goes out after
// a short visible countdown, as one bracketed paste followed by Enter (the way snippets are sent). Each window runs this for the
// cells whose terminal it holds, so a cell in a detached window is served there and nowhere else.
import { create } from 'zustand';
import { findCell, getProfile, uid, updateCell } from '../../shared/state';
import {
  editQueued, enqueueAgentPrompt, enqueuePrompt, goOnWith, moveQueued, pauseQueue, queueVerdict, QUEUE_NO_TURN_MS, QUEUE_SEND_DELAY_MS, removeQueued, resumeQueue,
  PROMPT_LINE_MS, type PromptQueue, type QueuePause, type QueueVerdict,
} from '../../shared/promptQueue';
import type { PromptLine } from '../../shared/promptLine';
import type { AppState, Cell } from '../../shared/types';
import { ActiveInterval } from '../../shared/activeInterval';
import { isStarted, onCellStart } from './actions';
import { tr } from './i18n';
import { getS, getUi, toast, update, useStore } from './store';
import { terminals } from './terminals/TerminalManager';

interface QueueRuntime {
  /** Cells whose next prompt goes out at this time (Date.now()); shown as a countdown with a cancel button. */
  countdown: Record<string, number>;
  /** Cells that were just sent a prompt and wait for its turn to start. */
  sent: Record<string, true>;
  /** The cell whose queue panel is open; `compose` = the add field takes the focus (the shortcut, the palette). */
  open: { cellId: string; compose: boolean; seq: number } | null;
}

export const useQueueRuntime = create<QueueRuntime>(() => ({ countdown: {}, sent: {}, open: null }));
const setRuntime = (fn: (r: QueueRuntime) => Partial<QueueRuntime>) => useQueueRuntime.setState(fn);

/** A cell that may have a queue: a local Claude Code or Codex cell. */
export function queueCapable(s: AppState, cell: Cell): boolean {
  return !cell.ssh && getProfile(s, cell.profileId).cli !== 'shell';
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const noTurnTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** When each cell last ended a turn, was resumed or was sent a prompt (performance.now()): typing before that is not "typing now". */
const settledAt = new Map<string, number>();

const editQueue = (cellId: string, fn: (q: PromptQueue | undefined) => PromptQueue | undefined): void =>
  update((s) => {
    const cell = findCell(s, cellId)?.cell;
    if (!cell) return s;
    const next = fn(cell.promptQueue);
    return next === cell.promptQueue ? s : updateCell(s, cellId, { promptQueue: next });
  });

function cancelCountdown(cellId: string): void {
  const timer = timers.get(cellId);
  if (timer) { clearTimeout(timer); timers.delete(cellId); }
  if (cellId in useQueueRuntime.getState().countdown) setRuntime((r) => { const { [cellId]: _c, ...countdown } = r.countdown; return { countdown }; });
}

function clearSent(cellId: string): void {
  const timer = noTurnTimers.get(cellId);
  if (timer) { clearTimeout(timer); noTurnTimers.delete(cellId); }
  if (useQueueRuntime.getState().sent[cellId]) setRuntime((r) => { const { [cellId]: _s, ...sent } = r.sent; return { sent }; });
}

/** Since when (performance.now()) each cell has shown its prompt line at every look. */
const lineSince = new Map<string, number>();

/** The prompt line of a cell once it has stayed for PROMPT_LINE_MS. */
function steadyLine(cellId: string): PromptLine {
  const line = terminals.promptLine(cellId);
  if (!line) { lineSince.delete(cellId); return null; }
  const now = performance.now();
  const since = lineSince.get(cellId) ?? now;
  lineSince.set(cellId, since);
  return now - since >= PROMPT_LINE_MS ? line : null;
}

/**
 * 1.3.0: why nothing may be typed into the cell now, whoever sends it: its CLI is gone (its shell would run the prompt as a
 * command), the CLI asks the user something (the Enter would answer that), or this window does not know yet what the CLI does.
 * `byHand`: the user sends it into this very cell, so a CLI that they started again in the shell themselves gets it too.
 */
function whyBlocked(cellId: string, byHand = false): 'ended' | 'asks' | 'unknown' | null {
  if (terminals.status(cellId) === 'exited' || (terminals.cliEnded(cellId) && !(byHand && terminals.takesPromptByHand(cellId)))) return 'ended';
  if (terminals.asks(cellId) || asksUser(cellId)) return 'asks';
  return terminals.isUnknown(cellId) || terminals.isStale(cellId) ? 'unknown' : null;
}

/** Every prompt passes here (deliverPrompt). */
export const typingBlocked = (cellId: string, byHand = false): boolean => whyBlocked(cellId, byHand) !== null;

/** The status of the cell says that its CLI asks something. */
function asksUser(cellId: string): boolean {
  const kind = getUi().statuses[cellId] === 'waiting' ? getUi().statusDetails[cellId]?.kind : undefined;
  // "input" may be a notice above the prompt line ("send a prompt to continue").
  return kind === 'permission' || kind === 'question' || kind === 'elicitation' || (kind === 'input' && !terminals.promptLine(cellId));
}

/** The decision for one cell as things stand now. */
export function verdictFor(cellId: string): QueueVerdict {
  const s = getS();
  const cell = findCell(s, cellId)?.cell;
  if (!cell) return { kind: 'empty' };
  const ui = getUi();
  const status = ui.statuses[cellId] ?? 'idle';
  const failure = ui.failures[cellId];
  const queue = cell.promptQueue;
  const unsure = status === 'waiting' && !terminals.isSure(cellId);
  return queueVerdict(queue, {
    agent: queueCapable(s, cell),
    started: terminals.has(cellId) && isStarted(cellId),
    status,
    reason: status === 'waiting' ? (failure !== undefined ? 'error' : undefined) : undefined,
    failure,
    detail: ui.statusDetails[cellId],
    ended: terminals.cliEnded(cellId),
    hooked: terminals.hooked(cellId),
    given: terminals.givenTurn(cellId),
    unknown: terminals.isUnknown(cellId),
    asks: terminals.asks(cellId),
    unsure,
    line: queue && !queue.paused && (queue.items[0]?.auto || unsure) ? steadyLine(cellId) : null,
    typed: typedSinceSettled(cellId),
    sent: promptPending(cellId),
  });
}

/** Cells whose first prompt waits for the prompt line. */
const lineWaits = new Set<string>();
const lineTimer = new ActiveInterval(() => { for (const id of [...lineWaits]) evaluate(id); }, 500);

function watchLine(cellId: string, verdict?: QueueVerdict): void {
  const why = verdict?.kind === 'wait' ? verdict.why : undefined;
  const queue = findCell(getS(), cellId)?.cell.promptQueue;
  const auto = !!queue?.items[0]?.auto;
  const unknown = !!queue && !queue.paused && terminals.isUnknown(cellId);
  // A prompt of the user goes out after a turn only, and of that its CLI has to tell.
  if (unknown || (auto && why === 'first') || (why === 'unsure' && (auto || terminals.hooked(cellId)))) lineWaits.add(cellId);
  else lineWaits.delete(cellId);
  lineTimer.set(lineWaits.size > 0);
}

function evaluate(cellId: string): void {
  // Another window holds this cell's terminal (a detached grid): it serves the queue there.
  if (!terminals.has(cellId)) { cancelCountdown(cellId); watchLine(cellId); return; }
  const verdict = verdictFor(cellId);
  // Nothing tells when the prompt line shows, so it is looked for.
  watchLine(cellId, verdict);
  if (verdict.kind !== 'ready' && !lineWaits.has(cellId)) lineSince.delete(cellId);
  if (verdict.kind === 'pause') {
    cancelCountdown(cellId);
    editQueue(cellId, (q) => pauseQueue(q, verdict.reason));
    return;
  }
  if (verdict.kind !== 'ready') { cancelCountdown(cellId); return; }
  if (timers.has(cellId)) return;
  const due = Date.now() + QUEUE_SEND_DELAY_MS;
  setRuntime((r) => ({ countdown: { ...r.countdown, [cellId]: due } }));
  timers.set(cellId, setTimeout(() => {
    timers.delete(cellId);
    setRuntime((r) => { const { [cellId]: _c, ...countdown } = r.countdown; return { countdown }; });
    if (verdictFor(cellId).kind === 'ready') send(cellId);
    else evaluate(cellId);
  }, QUEUE_SEND_DELAY_MS));
}

/** Sends one prompt of the queue (the first, or `itemId`) into the cell and takes it off the queue. */
function send(cellId: string, itemId?: string, byHand = false): boolean {
  const cell = findCell(getS(), cellId)?.cell;
  const item = itemId ? cell?.promptQueue?.items.find((i) => i.id === itemId) : cell?.promptQueue?.items[0];
  if (!cell || !item || typingBlocked(cellId, byHand)) return false;
  // Without bracketed paste every line break would submit a line of its own: such a prompt is not sent.
  if (/[\r\n]/.test(item.text) && !terminals.bracketedPaste(cellId)) {
    editQueue(cellId, (q) => pauseQueue(q, 'paste'));
    return false;
  }
  cancelCountdown(cellId);
  lineSince.delete(cellId);
  window.mc.reportPromptSent(cellId, item.id);
  editQueue(cellId, (q) => removeQueued(q, item.id));
  deliverPrompt(cellId, item.text, true, byHand);
  return true;
}

/**
 * Pastes a prompt into an agent cell and presses Enter, the way the queue does (also for "send one prompt to several agents",
 * renderer/agentPrompt.ts): a prompt sent at the end of a turn waits for its turn to start (else the queue pauses), and the paste
 * and its Enter do not count as the user typing. Without `submit` the caller presses Enter itself (terminals.submit) within a
 * second (renderer/loginResume.ts). `byHand`: see whyBlocked. False: nothing was typed (typingBlocked).
 */
export function deliverPrompt(cellId: string, text: string, submit = true, byHand = false): boolean {
  if (typingBlocked(cellId, byHand)) return false;
  // Sent while the agent works ("send now"): it lands in the agent's own input queue, the running turn is not "its" turn.
  if (getUi().statuses[cellId] !== 'working') {
    setRuntime((r) => ({ sent: { ...r.sent, [cellId]: true } }));
    const prev = noTurnTimers.get(cellId);
    if (prev) clearTimeout(prev);
    noTurnTimers.set(cellId, setTimeout(() => {
      noTurnTimers.delete(cellId);
      if (!useQueueRuntime.getState().sent[cellId]) return;
      clearSent(cellId);
      editQueue(cellId, (q) => pauseQueue(q, 'noTurn'));
    }, QUEUE_NO_TURN_MS));
  }
  terminals.paste(cellId, text, submit, { focus: false });
  // The paste and its Enter are our own keys, not the user typing.
  settledAt.set(cellId, performance.now() + 1000);
  return true;
}

/** The user typed into the cell's terminal after its last turn end (or the last prompt sent to it). */
export const typedSinceSettled = (cellId: string): boolean => terminals.typedAt(cellId) > (settledAt.get(cellId) ?? -Infinity);
/** A prompt was sent to the cell and the turn it should start has not begun yet. */
export const promptPending = (cellId: string): boolean => useQueueRuntime.getState().sent[cellId] === true;

// ── actions of the UI ───────────────────────────────────────────────────────

export function addToQueue(cellId: string, text: string): void {
  if (!text.trim()) return;
  editQueue(cellId, (q) => enqueuePrompt(q, text, uid()));
}
/** The first prompt of a cell that starts, with what its agent is told: `agent` characters at the start of `text`. */
export const addAgentPrompt = (cellId: string, text: string, agent: number) => editQueue(cellId, (q) => enqueueAgentPrompt(q, text, agent, uid()));
export const editQueuedPrompt = (cellId: string, id: string, text: string) => editQueue(cellId, (q) => editQueued(q, id, text));
export const removeQueuedPrompt = (cellId: string, id: string) => editQueue(cellId, (q) => removeQueued(q, id));
export const moveQueuedPrompt = (cellId: string, id: string, to: number) => editQueue(cellId, (q) => moveQueued(q, id, to));
export function clearQueue(cellId: string): void {
  cancelCountdown(cellId);
  editQueue(cellId, () => undefined);
}
export function pauseCellQueue(cellId: string, reason: QueuePause = 'user'): void {
  cancelCountdown(cellId);
  editQueue(cellId, (q) => pauseQueue(q, reason));
}
/** Resumes: what the user typed before now no longer counts, a pending "sent" is forgotten. */
export function resumeCellQueue(cellId: string): void {
  settledAt.set(cellId, performance.now());
  clearSent(cellId);
  editQueue(cellId, resumeQueue);
}
/**
 * The CLI of a cell was started again: prompts of unimux go on, whatever the old one asked or failed at ended with it. A prompt
 * of the user asks first.
 */
export const goOnAfterStart = (cellId: string): void => editQueue(cellId, (q) => goOnWith(q, (item) => !!item.keep));
/** `continue` went out to an agent that had stopped at the usage limit (renderer/loginResume.ts): prompts of unimux follow its turn. */
export const goOnAfterContinue = (cellId: string): void => editQueue(cellId, (q) => goOnWith(q, (item) => !!item.auto));
/** The queue holds a prompt the user wrote. */
export const userQueued = (cellId: string): boolean => !!findCell(getS(), cellId)?.cell.promptQueue?.items.some((item) => !item.auto);
/** "Send now": the user's explicit choice, also while the agent works (it takes it into its own input queue), but no answer to it. */
export function sendQueuedNow(cellId: string, itemId?: string): void {
  const why = terminals.has(cellId) && isStarted(cellId) ? whyBlocked(cellId, true) : 'ended';
  if (why === 'ended') return void toast(tr('Komórka nie jest uruchomiona'), 'error');
  if (why === 'asks') return void toast(tr('Agent czeka na Twoją odpowiedź w terminalu. Prompt został w kolejce, wyślij go po odpowiedzi.'), 'error');
  if (why) return void toast(tr('unimux jeszcze nie wie, co robi agent. Prompt został w kolejce, spróbuj ponownie za chwilę.'), 'error');
  if (!send(cellId, itemId, true)) toast(tr('Terminal nie przyjmuje wklejania wielu linii naraz, więc prompt nie został wysłany.'), 'error');
}

/** Opens the queue panel of a cell (the focused one by default) with the add field focused. */
export function openQueue(cellId?: string | null, compose = true): void {
  const id = cellId ?? getUi().focusedCellId;
  const found = id ? findCell(getS(), id) : null;
  if (!found || !queueCapable(getS(), found.cell)) return void toast(tr('Kolejka promptów działa w komórkach Claude i Codex.'));
  setRuntime((r) => ({ open: { cellId: found.cell.id, compose, seq: (r.open?.seq ?? 0) + 1 } }));
}
export const closeQueue = () => setRuntime(() => ({ open: null }));

// ── the watcher ─────────────────────────────────────────────────────────────

let started = false;

export function initPromptQueue(): void {
  if (started) return;
  started = true;
  terminals.onStatus((cellId, status, prev) => {
    if (status === 'working') clearSent(cellId);
    if (status === 'waiting' && prev !== 'waiting') settledAt.set(cellId, performance.now());
    if (status === 'exited') clearSent(cellId);
    // After the store took the new status (App's listener may run after this one).
    queueMicrotask(() => evaluate(cellId));
  });
  let queued: string[] = [];
  const collect = (s: AppState) => s.projects.flatMap((p) => p.tabs.flatMap((t) => t.cells.filter((c) => c.promptQueue).map((c) => c.id)));
  const run = () => { for (const id of queued) evaluate(id); };
  useStore.subscribe((st, prev) => {
    if (st.s.projects !== prev.s.projects) {
      const next = collect(st.s);
      for (const id of queued) if (!next.includes(id)) { cancelCountdown(id); clearSent(id); watchLine(id); lineSince.delete(id); }
      queued = next;
      run();
    } else if (st.ui.statuses !== prev.ui.statuses || st.ui.statusDetails !== prev.ui.statusDetails || st.ui.failures !== prev.ui.failures) run();
  });
  // What waited there when this window started, and in the cells it starts or takes over from now on: nothing else may change.
  onCellStart(() => queueMicrotask(run));
  queued = collect(getS());
  run();
  // Typing into the terminal after a turn end pauses a queue that is counting down (the prompt line holds the user's text).
  // Looked at every 250 ms while a countdown runs, no timer otherwise.
  const watch = new ActiveInterval(() => { for (const id of Object.keys(useQueueRuntime.getState().countdown)) evaluate(id); }, 250);
  const syncWatch = (countdown: Record<string, number>) => watch.set(Object.keys(countdown).length > 0);
  useQueueRuntime.subscribe((r, prev) => { if (r.countdown !== prev.countdown) syncWatch(r.countdown); });
  syncWatch(useQueueRuntime.getState().countdown);
}
