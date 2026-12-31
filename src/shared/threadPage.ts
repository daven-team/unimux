/** What the page of all threads shows, and which threads a main chat tells the results of. No React, no store. */
import type { ChatThread } from './chat';
import { archivedOf, factsOfThread, listedChats, saidAt } from './chatList';
import type { ConductorChannel } from './conductor';

export interface ThreadSections {
  /** Only the user can go on with them, the longest wait first. */
  needsYou: ChatThread[];
  working: ChatThread[];
  /** They start or go on by themselves: once a session is free, in this order, then those with a limit. */
  queued: ChatThread[];
  /** At rest: what nobody read comes first. */
  done: ChatThread[];
  /** Put away: also the old main chats and those of agents that are gone. */
  archived: ChatThread[];
}

const lastFirst = (a: ChatThread, b: ChatThread): number => saidAt(b) - saidAt(a) || (a.id < b.id ? -1 : 1);

/** Every thread once, by what is to be done with it. The main chats are the rows of the list of agents, not of this page. */
export function threadSections(threads: readonly ChatThread[], channels: readonly ConductorChannel[]): ThreadSections {
  const found: ThreadSections = { needsYou: [], working: [], queued: [], done: [], archived: archivedOf(threads) };
  const unread: ChatThread[] = [];
  for (const thread of listedChats(threads, channels)) {
    if (thread.isMain) continue;
    const { needs, rest } = factsOfThread(thread);
    if (needs) found.needsYou.push(thread);
    else if (thread.waitsForPlace || rest === 'waiting') found.queued.push(thread);
    else if (rest === 'working') found.working.push(thread);
    else (rest === 'unread' ? unread : found.done).push(thread);
  }
  found.needsYou.sort((a, b) => a.updatedAt - b.updatedAt);
  found.queued.sort((a, b) => Number(b.waitsForPlace ?? false) - Number(a.waitsForPlace ?? false)
    || (a.waitsForPlace ? a.createdAt - b.createdAt : (a.resumeAt ?? Infinity) - (b.resumeAt ?? Infinity) || lastFirst(a, b)));
  found.done = [...unread, ...found.done];
  return found;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** The threads the tidying up puts away: read, at rest and untouched for a week. */
export const oldThreads = ({ done }: Pick<ThreadSections, 'done'>, now: number): ChatThread[] =>
  done.filter((t) => t.unread === 0 && t.unseenFailure === undefined && now - Math.max(t.updatedAt, saidAt(t)) > WEEK_MS);

/** Whether the user began a thread themselves: what others began tells its result to whoever asked for it. */
const isOfUser = (t: ChatThread): boolean => !t.spawn && !t.automation && !t.channelId;

/** How a thread ended, for the main chat; nothing while it works or waits for the user. */
export interface ThreadResult { threadId: string; at: number; failed?: true }

/**
 * The threads of the user whose answer the main chat of the same agent and project tells of, the oldest first. Only what was
 * answered since that chat began: what is older was read long ago.
 */
export function threadResults(main: ChatThread, threads: readonly ChatThread[]): ThreadResult[] {
  if (!main.isMain) return [];
  return threads.flatMap((t): ThreadResult[] => {
    if (t.isMain || t.archived || t.agentRef !== main.agentRef || t.projectId !== main.projectId || !isOfUser(t)) return [];
    const { needs, rest } = factsOfThread(t);
    const { lastMessage: last } = t;
    if (needs || rest === 'working' || rest === 'waiting' || t.waitsForPlace) return [];
    const since = Math.max(main.createdAt, t.createdAt);
    // After a restart only the failure nobody saw tells of one that ended so.
    if (t.status === 'error' || t.unseenFailure) return t.updatedAt < since ? [] : [{ threadId: t.id, at: t.updatedAt, failed: true }];
    // A branch has the last answer of the chat it came from until it gets one of its own.
    return last?.from === 'agent' && last.at >= since ? [{ threadId: t.id, at: last.at }] : [];
  }).sort((a, b) => a.at - b.at || (a.threadId < b.threadId ? -1 : 1));
}
