// The questions about scripts (1.3.0, plan 11) the main window still has to answer, oldest first; one shows at a time
// (ConsentDialog.tsx). Agents ask from anywhere, so the queue is there whether the Dashboard is open or not.
import { useSyncExternalStore } from 'react';
import type { ConsentRequest } from '../../../shared/dashboard';
import { tr } from '../i18n';
import { toast } from '../ui/Toast';

export type ConsentQuestion = Exclude<ConsentRequest, { done: true }>;

let queue: readonly ConsentQuestion[] = [];
const listeners = new Set<() => void>();

function set(next: readonly ConsentQuestion[]): void {
  queue = next;
  for (const listener of listeners) listener();
}

/** A new question goes to the end, a repeated one (after a reload) keeps its place, a closed one leaves. */
export function receiveConsent(request: ConsentRequest): void {
  if (request.done) { drop(request.id); return; }
  const known = queue.some((q) => q.id === request.id);
  set(known ? queue.map((q) => (q.id === request.id ? request : q)) : [...queue, request]);
}

function drop(id: string): void {
  if (queue.some((q) => q.id === id)) set(queue.filter((q) => q.id !== id));
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function useConsentQueue(): readonly ConsentQuestion[] {
  return useSyncExternalStore(subscribe, () => queue, () => queue);
}

/** The user's answer. A question whose consent could not be saved is asked again. */
export function answerConsent(id: string, allow: boolean): void {
  const question = queue.find((q) => q.id === id);
  drop(id);
  window.mc.dashboard.answerConsent(id, allow).catch(() => {
    toast({ tone: 'danger', text: tr('Nie udało się zapisać odpowiedzi.') });
    if (question) receiveConsent(question);
  });
}

let started = false;

/** The main window only, before initMcpApp says the window is ready (the core then sends the open questions again). */
export function initConsentQueue(): void {
  if (started) return;
  started = true;
  window.mc.on('dashboard:consent', receiveConsent);
}
