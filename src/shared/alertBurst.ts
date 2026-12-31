// OS notifications of agent events, named after the agent and combined in bursts: several agents that finish within about a
// second raise one notification ("Project X", "Done (3): a, b, c") instead of a stack of toasts.
import { errorPhrase, type AlertEventId } from './alerts';
import { namesList } from './agentWork';
import type { MessageKey, MessageParams } from './i18n';
import { wordOf } from './stateMarks';
import { turnDuration } from './turnTimer';

export type Translate = (key: MessageKey, params?: MessageParams) => string;

export interface AlertItem {
  event: AlertEventId;
  /** Empty for a chat thread. */
  cellId: string;
  /** 1.3.0: the chat thread the alert is about. */
  threadId?: string;
  /** The cell's own label (see cellLabel), of a chat the name of its agent. */
  label: string;
  /** Of a chat: what tells it from another one of the same agent. */
  title?: string;
  projectId: string;
  projectName: string;
  tabId: string;
  tabName: string;
  errorCode?: string;
  /** Of a command of a shell that failed. */
  exitCode?: number;
  /** Of a chat: what its agent asks, or how its answer begins. */
  text?: string;
  /** Of one that asks: for a yes or with a question; absent when that is not known. */
  asks?: 'permission' | 'question';
  /** Of a cell that asks for a yes: for which tool. */
  tool?: string;
  /** How long the finished turn took (ms), when known. */
  took?: number;
}

/** A click opens the cell, or without one the thread. */
export interface AlertNotice {
  title: string; body: string; cellId: string; threadId?: string;
  /** 1.3.0: what it is about, so that the island on the desktop and the notification do not both tell it. */
  event?: AlertEventId; cells?: string[]; threads?: string[];
}

/** How long the first alert of a burst waits for the others. */
export const ALERT_BURST_MS = 1000;

/** A notification of one cell: its title says where it is, so the name of the agent stands here, with the words the cell has for the same moment. */
function cellBody(t: Translate, { event, label: name, asks, tool, errorCode, exitCode, took }: AlertItem): string {
  if (event === 'error' && exitCode === undefined) return t('{name} - błąd: {detail}', { name, detail: t(errorPhrase(errorCode)) });
  if (event === 'attention') return asks ? t('{name}: {state}', { name, state: wordOf(asks, { tool })! }) : t('{name} czeka na Ciebie', { name });
  const time = took === undefined ? null : turnDuration(took);
  return [exitCode === undefined ? t('Gotowe: {name}', { name }) : `${name}: ${t('kod wyjścia {code}', { code: exitCode })}`, ...(time ? [t('Zajęło {time}', { time })] : [])].join(' · ');
}

/** A notification of one chat speaks like its row in the list: who and where, then what it asks or said. */
function chatNotice(t: Translate, { event, label, projectName, text, asks, errorCode }: AlertItem): Pick<AlertNotice, 'title' | 'body'> {
  const title = projectName ? `${label} · ${projectName}` : label;
  if (event === 'error') return { title, body: t(errorPhrase(errorCode)) };
  if (text && asks !== 'permission') return { title, body: text };
  const word = wordOf(event === 'attention' ? asks ?? 'question' : 'done', { what: text || undefined })!;
  return { title, body: t(word.key, word.params) };
}

const sourceOf = ({ cellId, threadId }: AlertItem): string => (threadId === undefined ? cellId : `thread:${threadId}`);

/** The alerts of one burst grouped by event (in the order they first came), each cell or thread once (its latest alert counts). */
export function groupAlerts(items: readonly AlertItem[]): AlertItem[][] {
  const latest = new Map<string, AlertItem>();
  for (const item of items) { latest.delete(sourceOf(item)); latest.set(sourceOf(item), item); }
  const groups = new Map<AlertEventId, AlertItem[]>();
  for (const item of items) {
    if (latest.get(sourceOf(item)) !== item) continue;
    const group = groups.get(item.event);
    if (group) group.push(item); else groups.set(item.event, [item]);
  }
  return [...groups.values()];
}

const COMBINED: Record<AlertEventId, MessageKey> = {
  done: 'Gotowe ({count}): {names}', attention: 'Potrzebują Cię ({count}): {names}', error: 'Błąd ({count}): {names}',
};

/** What to call each of a burst: a chat by its title when its agent stands there more than once; the same name twice is one with a number. */
function burstNames(group: readonly AlertItem[]): string[] {
  const isTwice = ({ label }: AlertItem): boolean => group.filter((item) => item.label === label).length > 1;
  const names = group.map((item) => (isTwice(item) && item.title) || item.label);
  return [...new Set(names)].map((name) => {
    const count = names.filter((other) => other === name).length;
    return count > 1 ? `${name} (${count})` : name;
  });
}

/**
 * One notification for a group of the same event. The title names the project and tab (never a slot number, which changes when
 * cells move); a click opens the first cell of the group, or its first thread when it has no cell.
 */
export function alertNotice(t: Translate, group: readonly AlertItem[]): AlertNotice {
  const first = group[0];
  const oneProject = group.every((item) => item.projectId === first.projectId);
  const oneTab = oneProject && group.every((item) => item.tabId === first.tabId);
  const title = oneTab && first.tabName ? `${first.projectName} · ${first.tabName}` : (oneProject && first.projectName) || 'unimux';
  const cellId = group.find((item) => item.cellId)?.cellId ?? '';
  const about = {
    event: first.event,
    cells: group.map((item) => item.cellId).filter(Boolean),
    threads: group.map((item) => item.threadId).filter((id) => id !== undefined),
  };
  const opens = cellId || first.threadId === undefined ? { cellId } : { cellId, threadId: first.threadId };
  if (group.length === 1 && first.threadId !== undefined) return { ...chatNotice(t, first), ...opens, ...about };
  if (group.length === 1) return { title, body: cellBody(t, first), ...opens, ...about };
  return { title, body: t(COMBINED[first.event], { count: group.length, names: namesList(burstNames(group)) }), ...opens, ...about };
}

export interface BurstTimers { setTimer(fn: () => void, ms: number): unknown; clearTimer(timer: unknown): void }

/**
 * Collects alerts for `windowMs` from the first one, then hands the whole burst over. The window is not extended by later
 * alerts, so no alert waits longer than `windowMs`.
 */
export function createAlertBurst<T>(emit: (items: T[]) => void, timers: BurstTimers, windowMs = ALERT_BURST_MS): { push(item: T): void; flush(): void } {
  let pending: T[] = [];
  let timer: unknown;
  const flush = (): void => {
    if (timer !== undefined) { timers.clearTimer(timer); timer = undefined; }
    const items = pending;
    pending = [];
    if (items.length) emit(items);
  };
  return {
    push(item) {
      pending.push(item);
      timer ??= timers.setTimer(flush, windowMs);
    },
    flush,
  };
}
