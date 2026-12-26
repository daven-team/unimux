/** Goes on with several chats that the end of unimux cut off, in one click: what "Kontynuuj" does in each of them. */
import { create } from 'zustand';
import { agentModeSettingsOf, type ChatThread } from '../../../shared/chat';
import { getS } from '../store';
import { agentStatus } from './agentDirectory';
import { chatFailure } from './chatCall';
import type { ChatFailure } from './chatErrors';
import { withFolderTrust } from './folderTrust';
import { nextInput } from './nextStep';
import { getThread, listThreads, whenIndex, whenThread } from './threadIndex';
import { applyPage, createThreadModel } from './threadModel';

/** The index hears of a chat that went on within this. */
const HEARD_MS = 10_000;
/** A session that ended is not always news in the index: after this the service is asked again for a place. */
const RETRY_MS = 3000;

const isBusy = (thread: ChatThread): boolean => ['working', 'needsYou'].includes(agentStatus([thread]));
const isCutOff = (thread: ChatThread | undefined): boolean => thread?.standstill === 'cut-off' && !thread.archived && !isBusy(thread);

/** The chats that go on or wait for their place: a second click does not send them twice. */
export const useContinuing = create<{ ids: readonly string[] }>(() => ({ ids: [] }));

export interface NotContinued { thread: ChatThread; failure: ChatFailure }

/** Sends what goes on with a chat; `null` also when it needs nothing any more. */
const send = (threadId: string): Promise<ChatFailure | null> => chatFailure(async () => {
  const read = await window.mc.chat.read(threadId);
  if (!read.ok) return read;
  const model = applyPage(createThreadModel(threadId), read.page, 'tail');
  const end = model.order.flatMap((key) => { const entry = model.entries.get(key); return entry?.kind === 'turnEnd' ? [entry] : []; }).at(-1);
  const next = end && nextInput(model, end.turnId);
  // The user wrote something else meanwhile.
  if (!end || !next) return { ok: true };
  return withFolderTrust(() => window.mc.chat.goOn(threadId, end.turnId, next.input));
});

/** Goes on with a chat once the service has a place for it, and waits until the index knows. */
async function goOn(threadId: string): Promise<ChatFailure | null> {
  while (isCutOff(getThread(threadId))) {
    const failure = await send(threadId);
    if (failure?.code !== 'capReached') {
      if (!failure) await whenThread(threadId, (thread) => !isCutOff(thread), HEARD_MS);
      return failure;
    }
    const known = listThreads();
    await whenIndex(() => listThreads() !== known, RETRY_MS);
  }
  return null;
}

/** Goes on with all of them as sessions get free, never with more at once than may live. `onFail` hears of those that did not go on, together. */
export async function continueAll(threads: readonly ChatThread[], onFail: (failed: readonly NotContinued[]) => void): Promise<void> {
  const known = useContinuing.getState().ids;
  const waiting = threads.filter(({ id }) => !known.includes(id));
  useContinuing.setState({ ids: [...known, ...waiting.map(({ id }) => id)] });
  const starting = new Map<string, Promise<void>>();
  let failed: NotContinued[] = [];
  const hasPlace = (): boolean => new Set([...listThreads().filter(isBusy).map(({ id }) => id), ...starting.keys()]).size < agentModeSettingsOf(getS().settings).maxLiveSessions;
  function tell(): void {
    if (failed.length > 0) onFail(failed);
    failed = [];
  }

  async function start(thread: ChatThread): Promise<void> {
    const failure = await goOn(thread.id);
    if (failure) failed.push({ thread, failure });
    starting.delete(thread.id);
    useContinuing.setState(({ ids }) => ({ ids: ids.filter((id) => id !== thread.id) }));
  }

  for (const thread of waiting) {
    while (!hasPlace()) {
      // The others may have to wait long.
      if (starting.size === 0) tell();
      await Promise.race([whenIndex(hasPlace, RETRY_MS), ...starting.values()]);
    }
    starting.set(thread.id, start(thread));
  }
  await Promise.all(starting.values());
  tell();
}
