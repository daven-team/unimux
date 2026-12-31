/**
 * Who works for a chat, over every level: the agents it started or wrote to, those that these started or wrote to, and so on. The
 * same rule as `unimux-chat/src/service/requests.rs`, which stops them. Pure and free of the window.
 */
import type { ChatThread } from './chat';
import { isWorking } from './chatList';

type Owed = NonNullable<NonNullable<ChatThread['talk']>['owed']>[number];
type Asked = Pick<Owed, 'root'>;

const isOpen = (o: Owed): boolean => o.state.kind !== 'ended';
const isSame = (a: Asked['root'], b: Asked['root']): boolean => a?.threadId === b?.threadId && a?.turnId === b?.turnId;

/** `isStarted`: an agent of the tree started it, so all it does belongs here. Else it is a chat of its own that has a message of the tree. */
export interface TreeHelper { thread: ChatThread; isStarted: boolean }

/** Those below `threadId`, whether they work now or not. */
export function helperTree(threadId: string, threads: readonly ChatThread[]): TreeHelper[] {
  const found = new Map<string, TreeHelper>();
  /** With `asked` only what that chat asked for the same message of the user: the rest of its work is not for this tree. */
  const open: { id: string; asked?: readonly Asked[] }[] = [{ id: threadId }];
  for (let at = open.shift(); at; at = open.shift()) {
    const { id, asked } = at;
    for (const thread of threads) {
      if (thread.archived || thread.id === threadId || found.has(thread.id)) continue;
      const isStarted = !asked && thread.spawn?.byThreadId === id;
      const owed = thread.talk?.owed?.filter((o) => o.to === id && isOpen(o) && (!asked || asked.some(({ root }) => isSame(o.root, root)))) ?? [];
      if (!isStarted && owed.length === 0) continue;
      found.set(thread.id, { thread, isStarted });
      open.push({ id: thread.id, ...(!isStarted && { asked: owed }) });
    }
  }
  return [...found.values()];
}

/** Whether a chat of the tree has something to do now, or waits for its turn. */
const isBusy = ({ thread, isStarted }: TreeHelper): boolean =>
  !isStarted || isWorking(thread) || thread.status === 'needsYou' || thread.waitsForPlace === true || (thread.talk?.owed?.some(isOpen) ?? false);

/** Those that work for `threadId` now, in the order they came. */
export const busyHelpers = (threadId: string, threads: readonly ChatThread[]): TreeHelper[] => {
  const startOf = ({ thread }: TreeHelper): number => thread.spawn?.at ?? thread.createdAt;
  return helperTree(threadId, threads).filter(isBusy).sort((a, b) => startOf(a) - startOf(b) || (a.thread.id < b.thread.id ? -1 : 1));
};

/** Whether `thread` has a message of the tree that it did not begin with, because it does something else. */
export const isQueuedFor = ({ thread, isStarted }: TreeHelper): boolean =>
  !isStarted && !(thread.talk?.owed?.some((o) => o.state.kind === 'working') ?? false);
