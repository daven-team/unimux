// The dashboard snapshot of the window (1.3.0, plan 11). It is read when the page opens and after every `dashboard:changed`
// with a newer revision; nothing listens, runs or is kept while the page is closed.
import { useSyncExternalStore } from 'react';
import type { Dashboard, Refusal, RefusalCode, UserChange } from '../../../shared/dashboard';
import type { MessageKey } from '../../../shared/i18n';
import { tr } from '../i18n';
import { toast } from '../ui/Toast';

let dashboard: Dashboard | null = null;
/** The last read failed (an older snapshot may still be shown). */
let failed = false;
/** The newest revision an event told about. */
let wanted = 0;
let reading = false;
let stopListening: (() => void) | null = null;
const listeners = new Set<() => void>();

function publish(): void {
  for (const listener of listeners) listener();
}

/** Takes an answer, unless a newer one is here already or the page was closed meanwhile. */
function take(next: Dashboard): void {
  if (listeners.size === 0) return;
  if (!dashboard || next.revision >= dashboard.revision) dashboard = next;
  failed = false;
  publish();
}

/** Reads the dashboard; a change that comes during the read makes it read once more. */
export async function loadDashboard(): Promise<void> {
  if (reading) return;
  reading = true;
  try {
    let seen: number;
    do {
      seen = wanted;
      take(await window.mc.dashboard.get());
    } while (wanted !== seen);
  } catch {
    failed = true;
    publish();
  } finally {
    reading = false;
  }
}

function onChanged(revision: number): void {
  if (dashboard && revision <= dashboard.revision) return;
  wanted = Math.max(wanted, revision);
  void loadDashboard();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    stopListening = window.mc.on('dashboard:changed', onChanged);
    void loadDashboard();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stopListening?.();
    stopListening = null;
    // Changes are not heard from here on, and the next opening picks its first tab from what it reads.
    dashboard = null;
  };
}

/** The dashboard; null until the first read answers. */
export function useDashboard(): Dashboard | null {
  return useSyncExternalStore(subscribe, () => dashboard);
}

/** Whether the dashboard could not be read. */
export function useDashboardFailed(): boolean {
  return useSyncExternalStore(subscribe, () => failed);
}

const REFUSALS: Readonly<Record<RefusalCode, MessageKey>> = {
  limit: 'Pulpit ma już 60 kart.',
  unknownCard: 'Tej karty już nie ma na pulpicie.',
  size: 'Karta nie może mieć tego rozmiaru.',
  chart: 'Danych tego wykresu nie da się odczytać.',
  content: 'Treść karty jest nieprawidłowa.',
  refresh: 'Ustawienia odświeżania tej karty są nieprawidłowe.',
  notOwner: 'Tę zmianę może zrobić tylko agent, który dodał kartę.',
  readOnly: 'Pulpit jest teraz tylko do odczytu.',
};

/** A refusal in the user's language (its `detail` is English: agents read it). */
export function refusalText(refusal: Refusal): string {
  return tr(REFUSALS[refusal.code] ?? 'Nie udało się zmienić pulpitu.');
}

/** Makes a change of the user; a refused one says why in a toast. Never rejects. */
export async function userChange(change: UserChange): Promise<void> {
  try {
    const result = await window.mc.dashboard.userChange(change);
    if (result.ok) take(result.dashboard);
    else toast({ tone: 'danger', text: refusalText(result.refusal) });
  } catch {
    toast({ tone: 'danger', text: tr('Nie udało się zmienić pulpitu.') });
  }
}

/** Refreshes a card now, or lets the question about its script come up. Never rejects. */
export async function refreshNow(cardId: string): Promise<void> {
  try {
    await window.mc.dashboard.refreshNow(cardId);
  } catch {
    toast({ tone: 'danger', text: tr('Nie udało się zmienić pulpitu.') });
  }
}

/** Forgets everything (tests). */
export function resetDashboard(): void {
  dashboard = null;
  failed = false;
  wanted = 0;
  reading = false;
}
