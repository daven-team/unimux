// 1.2.6: sends `continue` to a Claude cell whose automatic continue Claude Code stopped because the login changed (see
// shared/loginResume.ts for the rules). Every `cell:hook` of this window passes through `handleCellHook`: a login-changed
// notification for a cell this window holds is answered with the prompt instead of making the cell "needs you"; when it cannot
// go now only because of the account (old usage data right after a swap), the cell shows "needs you" and the send is tried
// once more on the next usage update within LOGIN_RESUME_RETRY_MS, as long as nothing else happened in the cell.
//
// 1.2.8: the same for cells stopped at the usage limit without Claude Code's automatic continue (no login-changed notification
// ever comes for them). When the live Claude login moves to another account (the switcher, "make main", anything that changes
// the main card), every Claude cell of this window that waits with a limit failure gets `continue` once for that switch,
// within LOGIN_RESUME_RETRY_MS of it (also a cell that stops at the limit a moment after the switch). A cell showing Claude
// Code's limit menu gets Esc first and the prompt only once the menu is gone; a cell where the user typed, a prompt of theirs
// is queued or another dialog is open is left alone. A queued event of a wait or a routine follows the turn of `continue`.
import { agentTargets } from '../../shared/agentPrompt';
import {
  accountVerdict, cellAccount, dialogOnScreen, LIMIT_MENU_CLOSE_MS, LIMIT_PASTE_SETTLE_MS, limitResumeVerdict, liveLoginKey, LOGIN_RESUME_COOLDOWN_MS,
  LOGIN_RESUME_PROMPT, LOGIN_RESUME_RETRY_MS, loginResumeOn, loginResumeVerdict, promptDoubled, type LimitStopSignal,
} from '../../shared/loginResume';
import { findCell } from '../../shared/state';
import type { HookEvent, HookInfo } from '../../shared/status';
import type { ProviderUsage } from '../../shared/usage';
import { isStarted } from './actions';
import { stateHere } from './agentPrompt';
import { cellTitle } from './cellNames';
import { keepsSessions, stoppedByOwner } from '../../shared/sessionOwner';
import { answerOwner, isLocalClaude as isClaudeCell, watchForOwner } from './sessionOwner';
import { tr } from './i18n';
import { deliverPrompt, goOnCellQueue, promptPending, typedSinceSettled, userQueued } from './promptQueue';
import { getS, getUi, toast, useStore } from './store';
import { terminals } from './terminals/TerminalManager';

let providers: readonly ProviderUsage[] = [];
let listening = false;
/** Cells whose login-changed notification still waits for a usage update (until this Date.now()). */
const pending = new Map<string, number>();
/** When each cell was last sent `continue` by this module (Date.now()). */
const sentAt = new Map<string, number>();
/** The live Claude login last seen (lower-case email), null before the first read that names it. */
let lastLogin: string | null = null;
/** The latest switch of the live login, and until when (Date.now()) the cells stopped at a limit are resumed for it. */
let switchSeq = 0;
let switchUntil = -Infinity;
/** The switch each cell was last resumed for: one `continue` per cell and switch. */
const resumedFor = new Map<string, number>();
/** The switch for which Esc was pressed in each cell: never twice, a second one at the prompt line opens Claude Code's rewind. */
const escapedFor = new Map<string, number>();
/** Cells in the middle of an Esc / paste / Enter sequence. */
const inFlight = new Set<string>();

/** How long the words of a stopped turn may take to stand on the screen. */
const OWNER_WORDS_MS = 600;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

function listen(): void {
  if (listening) return;
  listening = true;
  window.mc.on('usage:state', (next) => {
    providers = next.providers;
    noteLogin();
    retryPending();
    resumeLimitStops();
  });
  void window.mc.getUsage().then((initial) => {
    if (providers.length) return;
    providers = initial.providers;
    noteLogin();
  }).catch(() => undefined);
  // In this window and in every other one, wherever the user chose it.
  useStore.subscribe((now, before) => {
    if (keepsSessions(now.s.settings) && !keepsSessions(before.s.settings)) queueMicrotask(takeSessionsAlong);
  });
  // A cell that stops at the limit shortly after a switch (its request was on its way) is resumed too.
  terminals.onStatus((cellId, status) => {
    if (status === 'waiting' && Date.now() <= switchUntil) queueMicrotask(() => resumeLimitStop(cellId));
    // The hook of the stop may come before its words are drawn.
    if (status === 'waiting') setTimeout(() => resumeOwnerStop(cellId), OWNER_WORDS_MS);
    if (status === 'working') void watchForOwner(cellId);
  });
}

/** Started with the window (the main one and every detached one), so the first login seen is the one before any switch. */
export function initLoginResume(): void {
  listen();
}

/** A change of the live login from one known account to another opens a new switch. */
function noteLogin(): void {
  const key = liveLoginKey(providers);
  if (!key) return;
  if (lastLogin !== null && key !== lastLogin) {
    switchSeq++;
    switchUntil = Date.now() + LOGIN_RESUME_RETRY_MS;
  }
  lastLogin = key;
}

function announce(cellId: string): void {
  const s = getS();
  const cell = findCell(s, cellId)?.cell;
  const label = cell ? cellTitle(cell, s, getUi().sessionTitles, tr) : cellId;
  toast(tr('Konto zmienione - wysłano „continue” do {cell}', { cell: label }));
}

/**
 * Pastes `continue`; submitContinue follows. False: nothing may be typed now (typingBlocked), so this was no try and the next
 * usage update may come back to it.
 */
function pasteContinue(cellId: string): boolean {
  if (!deliverPrompt(cellId, LOGIN_RESUME_PROMPT, false)) return false;
  pending.delete(cellId);
  sentAt.set(cellId, Date.now());
  goOnCellQueue(cellId);
  return true;
}

/**
 * Presses Enter after the paste of `continue`. Claude Code may hold its own `continue` prefill in the empty prompt (its "Press
 * Enter to continue after reset"): the paste then reads `continuecontinue`, so the extra word is deleted before Enter.
 * Whatever the user types meanwhile stops it before Enter.
 */
async function submitContinue(cellId: string): Promise<void> {
  // Right after the paste, which counts as typing in the terminal like the keys of the user.
  const before = terminals.typedAt(cellId);
  await sleep(LIMIT_PASTE_SETTLE_MS);
  if (!terminals.has(cellId) || terminals.typedAt(cellId) > before) return;
  const screen = terminals.screen(cellId);
  if (screen && promptDoubled(screen)) {
    terminals.pressKey(cellId, 'Backspace', LOGIN_RESUME_PROMPT.length);
    await sleep(60);
    if (!terminals.has(cellId) || terminals.typedAt(cellId) > before) return;
  }
  if (terminals.asks(cellId)) return;
  terminals.submit(cellId);
  announce(cellId);
}

function send(cellId: string): boolean {
  if (!pasteContinue(cellId)) return false;
  inFlight.add(cellId);
  void submitContinue(cellId).catch(() => undefined).finally(() => inFlight.delete(cellId));
  return true;
}

/** Decides right when the notification comes, before it is applied: true when `continue` went out. */
function tryNow(cellId: string): boolean {
  const now = Date.now();
  if (inFlight.has(cellId) || now - (sentAt.get(cellId) ?? -Infinity) < LOGIN_RESUME_COOLDOWN_MS) return false;
  const verdict = loginResumeVerdict({ enabled: loginResumeOn(getS().settings), state: stateHere(cellId, LOGIN_RESUME_PROMPT, userQueued(cellId)), providers, nowMs: now });
  if (verdict === 'send' && send(cellId)) return true;
  if (verdict === 'send' || verdict === 'limit' || verdict === 'signedOut') pending.set(cellId, now + LOGIN_RESUME_RETRY_MS);
  return false;
}

/**
 * A retry after a usage update. The notification made the cell "needs you", so the cell counts as ready when it still waits,
 * no other hook came since (`pending` is dropped on any), the user typed nothing, queued nothing and no prompt is on its way.
 */
function retryPending(): void {
  const now = Date.now();
  for (const [cellId, until] of [...pending]) {
    if (now > until || !terminals.has(cellId) || !isClaudeCell(cellId)) { pending.delete(cellId); continue; }
    if (inFlight.has(cellId)) continue;
    const waiting = getUi().statuses[cellId] === 'waiting' && !typedSinceSettled(cellId) && !promptPending(cellId) && !userQueued(cellId);
    if (!waiting) { pending.delete(cellId); continue; }
    const verdict = loginResumeVerdict({ enabled: loginResumeOn(getS().settings), state: 'ready', providers, nowMs: now });
    if (verdict === 'send') send(cellId);
    else if (verdict === 'off') pending.delete(cellId);
  }
}

// ── 1.2.8: cells stopped at the usage limit ──────────────────────────────────

function limitSignal(cellId: string): LimitStopSignal {
  const ui = getUi();
  return {
    started: terminals.has(cellId) && isStarted(cellId),
    status: ui.statuses[cellId] ?? 'idle',
    failure: ui.failures[cellId],
    typed: typedSinceSettled(cellId),
    queued: userQueued(cellId),
    sent: promptPending(cellId),
  };
}

function limitVerdict(cellId: string) {
  const screen = terminals.screen(cellId);
  if (!screen) return 'busy' as const;
  return limitResumeVerdict({ enabled: loginResumeOn(getS().settings), signal: limitSignal(cellId), screen, providers, nowMs: Date.now() });
}

/** Every Claude cell of this window, while the latest switch is recent. */
function resumeLimitStops(): void {
  if (Date.now() > switchUntil) return;
  for (const target of agentTargets(getS())) if (target.cli === 'claude' && terminals.has(target.cellId)) resumeLimitStop(target.cellId);
}

function resumeLimitStop(cellId: string): void {
  try {
    const now = Date.now();
    if (now > switchUntil || resumedFor.get(cellId) === switchSeq || inFlight.has(cellId)) return;
    if (!terminals.has(cellId) || !isClaudeCell(cellId)) return;
    if (now - (sentAt.get(cellId) ?? -Infinity) < LOGIN_RESUME_COOLDOWN_MS) return;
    const verdict = limitVerdict(cellId);
    if (verdict === 'send') {
      if (send(cellId)) resumedFor.set(cellId, switchSeq);
    } else if (verdict === 'menu' && escapedFor.get(cellId) !== switchSeq) {
      escapedFor.set(cellId, switchSeq);
      inFlight.add(cellId);
      void leaveMenu(cellId, switchSeq).catch(() => undefined).finally(() => inFlight.delete(cellId));
    }
  } catch { /* the cell stays as it is: the user resumes it */ }
}

// ── 1.3.1: cells stopped because their session began with another account ──────

/** The turn that the change of the account stopped goes on: `continue` opens Claude Code's question, which is answered too. */
function resumeOwnerStop(cellId: string): void {
  try {
    const now = Date.now();
    if (getUi().failures[cellId] !== 'invalid_request' || !keepsSessions(getS().settings) || inFlight.has(cellId) || !terminals.has(cellId) || !isClaudeCell(cellId)) return;
    if (now - (sentAt.get(cellId) ?? -Infinity) < LOGIN_RESUME_COOLDOWN_MS || accountVerdict(cellAccount(providers), now) !== 'ok') return;
    const screen = terminals.screen(cellId);
    if (screen && !dialogOnScreen(screen) && stoppedByOwner(limitSignal(cellId), screen)) send(cellId);
  } catch { /* the cell stays as it is: the user resumes it */ }
}

/** The user just chose that the open conversations go along: the cells of this window that ask or stopped get their answer. */
function takeSessionsAlong(): void {
  for (const { cellId, cli } of agentTargets(getS())) {
    if (cli !== 'claude' || !terminals.has(cellId) || !isClaudeCell(cellId)) continue;
    void answerOwner(cellId).then((has) => { if (!has) resumeOwnerStop(cellId); });
  }
}

/** Esc closes the limit menu, then `continue`. When that cannot go yet, a later try finds the cell at its prompt line. */
async function leaveMenu(cellId: string, forSwitch: number): Promise<void> {
  if (!terminals.pressKey(cellId, 'Escape')) return;
  const deadline = Date.now() + LIMIT_MENU_CLOSE_MS;
  for (;;) {
    await sleep(100);
    if (!terminals.has(cellId)) return;
    const screen = terminals.screen(cellId);
    if (screen && !dialogOnScreen(screen)) break;
    if (Date.now() > deadline) return;
  }
  // The menu is gone: the cell must still wait at the limit with nothing typed and no other dialog.
  if (limitVerdict(cellId) !== 'send' || !pasteContinue(cellId)) return;
  resumedFor.set(cellId, forSwitch);
  await submitContinue(cellId);
}

/** The `cell:hook` handler of a window (the main one and every detached one). */
export function handleCellHook(cellId: string, event: HookEvent, info?: HookInfo): void {
  listen();
  // Anything else in the cell (but the quiet idle reminder) means it moved on: a waiting retry is dropped.
  if (event !== 'idle') pending.delete(cellId);
  if (event === 'notify' && info?.loginChanged === true && terminals.has(cellId) && isClaudeCell(cellId)) {
    try {
      if (tryNow(cellId)) return;
    } catch { /* fall back to today's behaviour: the cell needs the user */ }
  }
  terminals.hook(cellId, event, info);
}
