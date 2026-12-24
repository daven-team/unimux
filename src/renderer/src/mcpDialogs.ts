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
import { toast } from './ui/Toast';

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
export function actionText({ actionKey, params, target }: Extract<McpDialog, { kind: 'confirm' }>, t: typeof tr): string {
  return t(actionKey, Object.fromEntries(Object.entries({ ...params, target }).map(([key, value]) => [key, visibleText(value)])));
}

/** Tells what nobody answered; it stays until the user closes it. */
function tellExpired(dialog: McpDialog): void {
  const name = visibleText(askerLabel(getS(), getUi().sessionTitles, dialog, tr));
  const text = dialog.kind === 'confirm'
    ? tr('Agent {name} nie doczekał się odpowiedzi, więc tego nie zrobił: {action}', { name, action: actionText(dialog, tr) })
    : tr('Pytanie agenta {name} o dostęp do {target} wygasło bez odpowiedzi.', { name, target: visibleText(dialog.target) });
  toast({ tone: 'warning', text, sticky: true });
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
