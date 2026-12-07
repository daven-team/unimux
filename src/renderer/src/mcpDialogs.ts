// 1.2.8: the queue of the main window's agent dialogs (components/McpAppDialog.tsx): confirmations ('mcp:confirm') and
// password / host key questions ('mcp:secret') of the unimux tools for agents. One shows at a time, oldest first; a request
// the core withdrew (answered elsewhere, timed out) leaves the queue, and one sent again after a reload is not doubled.
import { useSyncExternalStore } from 'react';
import type { McpConfirmRequest, McpSecretRequest, McpSecretAnswer } from '../../shared/mcpApp';

export type McpDialog =
  | (Exclude<McpConfirmRequest, { done: true }> & { kind: 'confirm' })
  | (Exclude<McpSecretRequest, { done: true }> & { kind: 'secret' });

let queue: readonly McpDialog[] = [];
const listeners = new Set<() => void>();

function set(next: readonly McpDialog[]): void {
  queue = next;
  for (const listener of listeners) listener();
}

/** A request of the core: a new dialog at the end, a repeated one in its place, a withdrawn one out. */
export function receiveDialog(kind: 'confirm', request: McpConfirmRequest): void;
export function receiveDialog(kind: 'secret', request: McpSecretRequest): void;
export function receiveDialog(kind: 'confirm' | 'secret', request: McpConfirmRequest | McpSecretRequest): void {
  if (request.done) { dropDialog(request.id); return; }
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
