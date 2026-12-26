/** Every thread of the app (`ChatThread`: title, status, unread count), kept up to date by `chat:threads`. */
import { useSyncExternalStore } from 'react';
import type { ChatThread, ThreadFilter } from '../../../shared/chat';

let threads: ReadonlyMap<string, ChatThread> = new Map();
const listeners = new Set<() => void>();
let ready: Promise<void> | null = null;
/** `null`: nobody asked for the index yet. */
export type IndexState = null | 'reading' | 'read' | 'failed';
let state: IndexState = null;
let onRead: (() => void) | null = null;

/** The lists handed out, per filter, so one that did not change stays the same array. */
const lists = new Map<string, { of: typeof threads; list: readonly ChatThread[] }>();

function change(upserts: readonly ChatThread[], removed: readonly string[]): void {
  const next = new Map(threads);
  for (const thread of upserts) next.set(thread.id, thread);
  for (const id of removed) next.delete(id);
  threads = next;
  for (const listener of [...listeners]) listener();
}

/** Calls `then` once, when the index was read for the first time. A window that never lists chats never calls it. */
export function whenIndexRead(then: () => void): void {
  onRead = then;
}

/** Reads the index once and listens to its changes; a failed read is tried again by the next call. */
export function initThreadIndex(): Promise<void> {
  if (ready) return ready;
  setIndexState('reading');
  ready = load().then(() => setIndexState('read'), (error: unknown) => {
    ready = null;
    setIndexState('failed');
    throw error;
  });
  return ready;
}

function setIndexState(next: IndexState): void {
  state = next;
  for (const listener of [...listeners]) listener();
}

async function load(): Promise<void> {
  // Changes that arrive during the read are at least as new as its answer.
  let told: Set<string> | null = new Set();
  const off = window.mc.on('chat:threads', ({ upserts, removed }) => {
    for (const { id } of upserts) told?.add(id);
    for (const id of removed) told?.add(id);
    change(upserts, removed);
  });
  try {
    const all = await window.mc.chat.list({ includeArchived: true });
    const known = told;
    change(all.filter(({ id }) => !known.has(id)), []);
    told = null;
    onRead?.();
    onRead = null;
  } catch (error) {
    off();
    throw error;
  }
}

/** A thread this window has just started: it is known before `chat:threads` tells about it. */
export function noteThread(thread: ChatThread): void {
  if (!threads.has(thread.id)) change([thread], []);
}

/** Whether the session of a thread is on its way: Git makes the worktree, the program is searched for or it starts. */
export const isStarting = (thread: ChatThread | undefined): boolean => thread?.status === 'starting' || thread?.status === 'resuming';

export function getThread(threadId: string): ChatThread | undefined {
  return threads.get(threadId);
}

/** The threads of a filter, most recently updated first; archived ones only with `includeArchived`. */
export function listThreads(filter: ThreadFilter = {}): readonly ChatThread[] {
  const { projectId, agentRef, includeArchived = false } = filter;
  const key = JSON.stringify([projectId, agentRef, includeArchived]);
  const known = lists.get(key);
  if (known?.of === threads) return known.list;
  const fresh = [...threads.values()]
    .filter((t) => (includeArchived || !t.archived) && (projectId === undefined || t.projectId === projectId) && (agentRef === undefined || t.agentRef === agentRef))
    .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));
  const same = known?.list.length === fresh.length && fresh.every((t, i) => t === known.list[i]);
  const list = same ? known!.list : fresh;
  lists.set(key, { of: threads, list });
  return list;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Resolves once `done` holds, looked at with every change of the index, or after `within` ms. */
export function whenIndex(done: () => boolean, within?: number): Promise<void> {
  return new Promise((resolve) => {
    if (done()) return resolve();
    const stop = (): void => {
      off();
      clearTimeout(timer);
      resolve();
    };
    const off = subscribe(() => { if (done()) stop(); });
    const timer = within === undefined ? undefined : setTimeout(stop, within);
  });
}

/** The same for one thread (`undefined`: it is gone). */
export const whenThread = (threadId: string, done: (thread: ChatThread | undefined) => boolean, within?: number): Promise<void> =>
  whenIndex(() => done(getThread(threadId)), within);

/** `read` picks a plain value: only another one renders again. */
export const useThreadsValue = <T extends string | number | boolean>(read: () => T): T => useSyncExternalStore(subscribe, read, read);

export function useThreads(filter?: ThreadFilter): readonly ChatThread[] {
  const get = () => listThreads(filter);
  return useSyncExternalStore(subscribe, get, get);
}

export const useIndexState = (): IndexState => useSyncExternalStore(subscribe, () => state, () => state);

/** The thread whose messages this window shows now, told by the chat (`wire.ts`): the counts in the main bundle ask here. */
let seenThreadId: string | null = null;

export function noteSeenThread(threadId: string | null): void {
  if (threadId === seenThreadId) return;
  seenThreadId = threadId;
  for (const listener of [...listeners]) listener();
}

/** The chat the user has in front of them in the small window on the desktop, as that window tells. */
let deskThreadId: string | null = null;

export function noteThreadOnDesk(threadId: string | null): void {
  if (threadId === deskThreadId) return;
  deskThreadId = threadId;
  for (const listener of [...listeners]) listener();
}

export const isThreadOnDesk = (threadId: string): boolean => threadId === deskThreadId;
export const useThreadOnDesk = (): string | null => useSyncExternalStore(subscribe, () => deskThreadId, () => deskThreadId);

export const useThreadOnScreen = (): string | null => useSyncExternalStore(subscribe, () => seenThreadId, () => seenThreadId);

export function useThread(threadId: string | null): ChatThread | undefined {
  const get = () => (threadId === null ? undefined : getThread(threadId));
  return useSyncExternalStore(subscribe, get, get);
}
