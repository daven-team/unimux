// 1.2.8: the queue of the main window's agent dialogs (components/McpAppDialog.tsx): confirmations ('mcp:confirm') and
// password / host key questions ('mcp:secret') of the unimux tools for agents. One shows at a time, oldest first; a request
// the core withdrew (answered elsewhere, timed out) leaves the queue, and one sent again after a reload is not doubled. The
// user, who may have been away, is told of one that timed out.
import { useSyncExternalStore } from 'react';
import { cellLabel } from '../../shared/agentWork';
import type { McpConfirmRequest, McpSecretRequest, McpSecretAnswer } from '../../shared/mcpApp';
import { cellShell, shownProfileName } from '../../shared/profiles';
import { findCell, getProfile } from '../../shared/state';
import type { AppState } from '../../shared/types';
import { visibleText } from './dashboard/scriptText';
import { tr } from './i18n';
import { getS, getUi } from './store';
import { dismissToast, toast, toastRows } from './ui/Toast';

export type McpDialog =
  | (Exclude<McpConfirmRequest, { done: true }> & { kind: 'confirm' })
  | (Exclude<McpSecretRequest, { done: true }> & { kind: 'secret' });

let queue: readonly McpDialog[] = [];
const listeners = new Set<() => void>();

function set(next: readonly McpDialog[]): void {
  queue = next;
  for (const listener of listeners) listener();
}

/**
 * The asking cell as its header and the Agents panel name it (its name, its conversation's title, its profile); what the
 * core sent (the cell's name or profile) for a cell that is gone.
 */
export function askerLabel(s: AppState, sessionTitles: Readonly<Record<string, string>>, dialog: Pick<McpDialog, 'cell' | 'cellName'>, t?: (key: 'Wiersz polecenia') => string): string {
  const found = findCell(s, dialog.cell);
  if (!found) return dialog.cellName;
  const { cell } = found;
  return cellLabel(cell, sessionTitles, shownProfileName(getProfile(s, cell.profileId), cellShell(cell, s.settings.shell), t));
}

/** What the agent of a confirmation wants to do. */
export function actionText({ actionKey, params, target }: Extract<McpDialog, { kind: 'confirm' }>, t: typeof tr, shown: (value: string) => string = visibleText): string {
  return t(actionKey, Object.fromEntries(Object.entries({ ...params, target }).map(([key, value]) => [key, shown(value)])));
}

/** Characters of one value (a command, a target) in the note about an expired question. */
const BRIEF_CHARS = 120;

/** The start of a value in one line: a whole command would fill the window. */
function brief(value: string): string {
  const chars = [...visibleText(value).replace(/\s+/g, ' ').trim()];
  return chars.length > BRIEF_CHARS ? `${chars.slice(0, BRIEF_CHARS).join('').trimEnd()}…` : chars.join('');
}

/** The question in one line, for a list. */
export const questionText = (dialog: McpDialog, t: typeof tr): string =>
  (dialog.kind === 'confirm' ? actionText(dialog, t, brief) : t('Prosi o dostęp do: {target}', { target: brief(dialog.target) }));

/** The note about the questions that expired, and how many it tells of. */
let expiredNote: { id: number; count: number } | null = null;

/**
 * Tells what nobody answered; it stays until the user closes it. One note for all of them, about the last one: several that
 * stay would leave no room for the other toasts.
 */
function tellExpired(dialog: McpDialog): void {
  const name = brief(askerLabel(getS(), getUi().sessionTitles, dialog, tr));
  const last = dialog.kind === 'confirm'
    ? tr('Agent {name} nie doczekał się odpowiedzi, więc tego nie zrobił: {action}', { name, action: questionText(dialog, tr) })
    : tr('Pytanie agenta {name} o dostęp do {target} wygasło bez odpowiedzi.', { name, target: brief(dialog.target) });
  const old = expiredNote && toastRows().some((row) => row.id === expiredNote?.id) ? expiredNote : null;
  if (old) dismissToast(old.id);
  const earlier = old?.count ?? 0;
  const text = earlier > 0 ? `${last}\n${tr('Wcześniejsze pytania bez odpowiedzi: {count}', { count: earlier })}` : last;
  expiredNote = { id: toast({ tone: 'warning', text, sticky: true }), count: earlier + 1 };
}

/** A request of the core: a new dialog at the end, a repeated one in its place, a withdrawn one out. */
export function receiveDialog(kind: 'confirm', request: McpConfirmRequest): void;
export function receiveDialog(kind: 'secret', request: McpSecretRequest): void;
export function receiveDialog(kind: 'confirm' | 'secret', request: McpConfirmRequest | McpSecretRequest): void {
  if (request.done) {
    const expired = request.expired && queue.find((d) => d.id === request.id);
    dropDialog(request.id);
    if (expired) tellExpired(expired);
    return;
  }
  const dialog = { ...request, kind } as McpDialog;
  const at = queue.findIndex((d) => d.id === request.id);
  set(at < 0 ? [...queue, dialog] : queue.map((d, i) => (i === at ? dialog : d)));
}

export function dropDialog(id: string): void {
  if (queue.some((d) => d.id === id)) set(queue.filter((d) => d.id !== id));
}

export function dialogQueue(): readonly McpDialog[] {
  return queue;
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function useMcpDialogs(): readonly McpDialog[] {
  return useSyncExternalStore(subscribe, dialogQueue, dialogQueue);
}

/** The user's answer: the dialog leaves the queue at once, the core gets it. */
export function answerConfirm(id: string, allow: boolean): void {
  dropDialog(id);
  void window.mc.mcpApp.answerConfirm(id, allow).catch(() => undefined);
}

export function answerSecret(id: string, answer: McpSecretAnswer | null): void {
  dropDialog(id);
  void window.mc.mcpApp.answerSecret(id, answer).catch(() => undefined);
}

let started = false;

/** The main window only, before initMcpApp says the window is ready (the core then sends the open dialogs again). */
export function initMcpDialogs(): void {
  if (started) return;
  started = true;
  window.mc.on('mcp:confirm', (request) => receiveDialog('confirm', request));
  window.mc.on('mcp:secret', (request) => receiveDialog('secret', request));
}
