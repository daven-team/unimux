// Toasts: short notes at the bottom right that leave on their own. `toast()` may be called from anywhere (the store, IPC
// handlers, actions); one <ToastHost /> per window (main.tsx) shows them. A burst stays readable: at most three are on
// screen (a fourth drops the oldest) and a toast with the same tone and text as a shown one restarts that one's timer and
// counts up (×N) instead of adding a row. A sticky toast stays until the user closes it. A long text is cut after a few
// lines (Toast.css) with the whole of it as the title; a toast under the pointer or with the focus does not leave.
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from './Button';
import { Icon } from './Icon';
import { IconButton } from './IconButton';
import type { IconName } from './icons/registry';
import { useUiText } from './text';
import type { CommonProps, Tone } from './types';
import { cx } from './cx';
import { useClearOfFeet } from './toastFeet';
import './Toast.css';

type UiText = ReturnType<typeof useUiText>;
/** `label`: a function for a toast of the start, which comes before the language of the user is loaded. */
export type ToastAction = { label: string | ((tr: UiText) => string); onClick(): void };

export type ToastOptions = {
  tone: Tone;
  text: string;
  /** What is too long for a glance, such as a full path: the tooltip of the text. */
  detail?: string;
  action?: ToastAction;
  durationMs?: number;
  /** It stays until its close button is used, also after its action, and no other toast drops it. */
  sticky?: boolean;
};

/** One toast on screen. `count` is how many times it was asked for while shown; `seq` grows with every ask. */
export type ToastRow = { id: number; tone: Tone; text: string; detail?: string; action?: ToastAction; sticky?: boolean; count: number; seq: number };

/** How long a toast stays: 3 s, 6 s for danger (an error needs reading). */
export const TOAST_DURATION_MS = 3000;
export const TOAST_DANGER_DURATION_MS = 6000;
/** At most this many toasts are on screen at once. */
export const MAX_TOASTS = 3;
/** A text beyond this may be cut on screen, so its toast carries the whole of it as the title. */
const LONG_TEXT = 200;
const LONG_LINES = 6;

/** The icon of a tone; a neutral toast is only its text. */
const TONE_ICON: Partial<Record<Tone, IconName>> = { accent: 'info', ok: 'ok', warning: 'warning', danger: 'danger' };

let rows: readonly ToastRow[] = [];
let nextId = 1;
let nextSeq = 1;
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();
/** The mounted hosts in mount order; only the first draws, so a second host never shows every toast twice. */
let hosts: readonly object[] = [];

function publish(next: readonly ToastRow[]): void {
  rows = next;
  for (const listener of listeners) listener();
}

/** The toast being read (pointer or focus on it): its time starts again when that ends. */
let held: { id: number; ms: number } | null = null;

function schedule(id: number, ms: number, sticky = false): void {
  clearTimeout(timers.get(id));
  timers.delete(id);
  if (sticky) return;
  if (held?.id === id) { held.ms = ms; return; }
  timers.set(id, setTimeout(() => dismissToast(id), ms));
}

/** Keeps a toast while the user reads it. */
function holdToast(id: number): void {
  if (held?.id === id) return;
  releaseToast();
  const row = rows.find((r) => r.id === id);
  if (!row || row.sticky) return;
  clearTimeout(timers.get(id));
  timers.delete(id);
  held = { id, ms: row.tone === 'danger' ? TOAST_DANGER_DURATION_MS : TOAST_DURATION_MS };
}

function releaseToast(): void {
  const last = held;
  held = null;
  if (last && rows.some((r) => r.id === last.id)) schedule(last.id, last.ms);
}

/** Removes a toast now (its action ran, or its time is up). */
export function dismissToast(id: number): void {
  if (held?.id === id) held = null;
  clearTimeout(timers.get(id));
  timers.delete(id);
  if (rows.some((r) => r.id === id)) publish(rows.filter((r) => r.id !== id));
}

/** Shows a toast (contract 9.3). The same tone and text as a shown toast folds into it; a fourth toast drops the oldest that is not sticky. Returns its id, for dismissToast. */
export function toast(o: ToastOptions): number {
  const ms = o.durationMs ?? (o.tone === 'danger' ? TOAST_DANGER_DURATION_MS : TOAST_DURATION_MS);
  const seq = nextSeq++;
  const same = rows.find((r) => r.tone === o.tone && r.text === o.text && r.detail === o.detail);
  if (same) {
    publish(rows.map((r) => (r === same ? { ...r, action: o.action ?? r.action, sticky: r.sticky || o.sticky, count: r.count + 1, seq } : r)));
    schedule(same.id, ms, same.sticky || o.sticky);
    return same.id;
  }
  const row: ToastRow = { id: nextId++, tone: o.tone, text: o.text, detail: o.detail, action: o.action, sticky: o.sticky, count: 1, seq };
  let next = [...rows, row];
  while (next.length > MAX_TOASTS) {
    // The oldest is the one asked for least recently (a repeat counts as asked again).
    const passing = next.filter((r) => !r.sticky);
    const oldest = (passing.length > 0 ? passing : next).reduce((a, b) => (b.seq < a.seq ? b : a));
    clearTimeout(timers.get(oldest.id));
    timers.delete(oldest.id);
    next = next.filter((r) => r !== oldest);
  }
  publish(next);
  schedule(row.id, ms, row.sticky);
  return row.id;
}

/** The toasts on screen, oldest first (for the host and the real-app scripts). */
export function toastRows(): readonly ToastRow[] {
  return rows;
}

/** Calls `listener` after every change of the shown toasts; returns the unsubscribe. */
export function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Removes every toast and stops its timer (tests, window teardown). */
export function clearToasts(): void {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  held = null;
  publish([]);
}

export type ToastHostProps = CommonProps;

const currentHosts = () => hosts;
const NO_ROWS: readonly ToastRow[] = [];

/** The stack of toasts at the bottom right; one per window (a second one mounted stays empty). */
export function ToastHost({ testId, className }: ToastHostProps) {
  const [me] = useState(() => ({}));
  useLayoutEffect(() => {
    hosts = [...hosts, me];
    for (const listener of listeners) listener();
    return () => {
      hosts = hosts.filter((h) => h !== me);
      for (const listener of listeners) listener();
    };
  }, [me]);
  const shown = useSyncExternalStore(subscribeToasts, toastRows, toastRows);
  const active = useSyncExternalStore(subscribeToasts, currentHosts, currentHosts)[0] === me;
  const column = useRef<HTMLDivElement>(null);
  useClearOfFeet(column, active ? shown : NO_ROWS, () => held !== null);
  if (!active || shown.length === 0) return null;
  return (
    <div ref={column} className={cx('ui-toast-host', className)} data-testid={testId}>
      {shown.map((t) => <ToastView key={t.id} row={t} onAction={() => { const { onClick } = t.action!; if (!t.sticky) dismissToast(t.id); onClick(); }} onClose={() => dismissToast(t.id)} onRead={(reading) => (reading ? holdToast(t.id) : releaseToast())} />)}
    </div>
  );
}

/** One toast as drawn: its message, the ×N count of repeats, the action button and the close button of a sticky one (the host and the gallery use it). */
export function ToastView({ row, onAction, onClose, onRead }: { row: Pick<ToastRow, 'tone' | 'text' | 'detail' | 'action' | 'sticky' | 'count'>; onAction?: () => void; onClose?: () => void; onRead?: (reading: boolean) => void }) {
  const tr = useUiText();
  const icon = TONE_ICON[row.tone];
  const long = !row.sticky && (row.text.length > LONG_TEXT || row.text.split('\n').length > LONG_LINES);
  return (
    <div className={cx('ui-toast', `ui-toast--${row.tone}`, row.sticky && 'ui-toast--sticky')} data-testid="toast" role={row.tone === 'danger' ? 'alert' : 'status'} onPointerEnter={() => onRead?.(true)} onPointerLeave={() => onRead?.(false)} onFocus={() => onRead?.(true)} onBlur={() => onRead?.(false)}>
      {icon ? <span className="ui-toast__icon"><Icon name={icon} size={16} /></span> : null}
      <span className="ui-toast__text" title={row.detail ?? (long ? row.text : undefined)}>{row.text}</span>
      {row.count > 1 ? <span className="ui-toast__count">×{row.count}</span> : null}
      {row.action ? <Button className="ui-toast__action" variant="link" size="sm" onClick={onAction ?? row.action.onClick}>{typeof row.action.label === 'string' ? row.action.label : row.action.label(tr)}</Button> : null}
      {row.sticky ? <IconButton className="ui-toast__close" icon="close" label={tr('Zamknij')} size="sm" testId="toast-close" onClick={onClose} /> : null}
    </div>
  );
}
