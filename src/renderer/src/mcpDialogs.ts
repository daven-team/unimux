// 1.2.8: the queue of the main window's agent dialogs (components/McpAppDialog.tsx): confirmations ('mcp:confirm') and
// password / host key questions ('mcp:secret') of the unimux tools for agents. One shows at a time, oldest first; a request
// the core withdrew (answered elsewhere, timed out) leaves the queue, and one sent again after a reload is not doubled. The
// user, who may have been away, is told of one that timed out.
import { useSyncExternalStore } from 'react';
import type { McpConfirmRequest, McpSecretRequest, McpSecretAnswer } from '../../shared/mcpApp';
import { findCell } from '../../shared/state';
import type { AppState } from '../../shared/types';
import { cellTitle } from './cellNames';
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
 * The asking cell as its header and the Agents panel name it (its name, its conversation's title, its own agent, its profile); what the
 * core sent (the cell's name or profile) for a cell that is gone.
 */
export function askerLabel(s: AppState, sessionTitles: Readonly<Record<string, string>>, dialog: Pick<McpDialog, 'cell' | 'cellName'>, t?: (key: 'Wiersz polecenia') => string): string {
  const found = findCell(s, dialog.cell);
  if (!found) return dialog.cellName;
  return cellTitle(found.cell, s, sessionTitles, t);
}

/** Characters of the name of an agent in a sentence of unimux. */
const NAME_CHARS = 40;

/**
 * How a sentence calls the asking agent: by its program, as the user named it (its profile). The name of a cell and the title of a
 * conversation may be the words of an agent, so for a cell that is gone what the core sent stands in quotes, short and in one line.
 */
export function askerName(s: AppState, dialog: Pick<McpDialog, 'cell' | 'cellName'>): string {
  const cell = findCell(s, dialog.cell)?.cell;
  const program = cell && s.profiles.find((profile) => profile.id === cell.profileId)?.name.trim();
  if (program) return brief(program, NAME_CHARS);
  return quoted(dialog.cellName);
}

const quoted = (name: string): string => `"${brief(name.replace(/["„”“»«.!?:;]/g, ''), NAME_CHARS)}"`;

/** Which cell it is, on a line of its own: several may run the same program. Nothing for one that is gone, whose name is the sentence's. */
function cellLine(dialog: McpDialog, name: string): string {
  const s = getS();
  if (!findCell(s, dialog.cell)) return '';
  const label = askerLabel(s, getUi().sessionTitles, dialog, tr);
  return label.trim() && label !== name ? `${quoted(label)}\n` : '';
}

/** What the agent of a confirmation wants to do. */
export function actionText({ actionKey, params, target }: Extract<McpDialog, { kind: 'confirm' }>, t: typeof tr, shown: (value: string) => string = visibleText): string {
  return t(actionKey, Object.fromEntries(Object.entries({ ...params, target }).map(([key, value]) => [key, shown(value)])));
}

/** Characters of one value (a command, a target) in the note about an expired question. */
const BRIEF_CHARS = 120;

/** The start of a value in one line: a whole command would fill the window. */
function brief(value: string, max = BRIEF_CHARS): string {
  const chars = [...visibleText(value).replace(/\s+/g, ' ').trim()];
  return chars.length > max ? `${chars.slice(0, max).join('').trimEnd()}…` : chars.join('');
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
  const name = askerName(getS(), dialog);
  // The only question in words of its own is the one about the pause.
  const last = dialog.kind === 'confirm' && dialog.buttons ? tr('Automatyzacje są nadal wstrzymane.') : cellLine(dialog, name) + (dialog.kind === 'confirm'
    ? tr('Agent {name} nie doczekał się odpowiedzi, więc tego nie zrobił: {action}', { name, action: questionText(dialog, tr) })
    : tr('Pytanie agenta {name} o dostęp do {target} wygasło bez odpowiedzi.', { name, target: brief(dialog.target) }));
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
