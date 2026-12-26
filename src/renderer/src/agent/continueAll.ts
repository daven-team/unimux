/** Goes on with several chats that the end of unimux cut off, in one click: what "Kontynuuj" does in each of them. */
import { create } from 'zustand';
import { agentModeSettingsOf, type ChatThread } from '../../../shared/chat';
import { getS } from '../store';
import { agentStatus } from './agentDirectory';
import { chatFailure } from './chatCall';
import { withFolderTrust } from './folderTrust';
import { nextInput } from './nextStep';
import { listThreads, whenThread } from './threadIndex';
import { applyPage, createThreadModel } from './threadModel';

const isBusy = (thread: ChatThread): boolean => ['working', 'needsYou'].includes(agentStatus([thread]));

/** The chats that go on or wait for their place: a second click does not send them twice. */
export const useContinuing = create<{ ids: readonly string[] }>(() => ({ ids: [] }));

/** Whether the chat went on, or needs nothing any more; resolves when its place is free again. */
async function goOn(threadId: string): Promise<boolean> {
  let isSent = false;
  const failure = await chatFailure(async () => {
    const read = await window.mc.chat.read(threadId);
    if (!read.ok) return read;
    const model = applyPage(createThreadModel(threadId), read.page, 'tail');
    const end = model.order.flatMap((key) => { const entry = model.entries.get(key); return entry?.kind === 'turnEnd' ? [entry] : []; }).at(-1);
    const next = end && nextInput(model, end.turnId);
    // The user wrote something else meanwhile.
    if (!end || !next) return { ok: true };
    isSent = true;
    return withFolderTrust(() => window.mc.chat.goOn(threadId, end.turnId, next.input));
  });
  if (failure) return false;
  if (isSent) {
    // The index hears of it a little later.
    await whenThread(threadId, (thread) => !thread || thread.standstill !== 'cut-off' || isBusy(thread));
    await whenThread(threadId, (thread) => !thread || !isBusy(thread));
  }
  return true;
}

/** Goes on with all of them, at most as many at once as sessions may live. `onFail` hears of each that did not. */
export async function continueAll(threads: readonly ChatThread[], onFail: (thread: ChatThread) => void): Promise<void> {
  const known = useContinuing.getState().ids;
  const waiting = threads.filter(({ id }) => !known.includes(id));
  useContinuing.setState({ ids: [...known, ...waiting.map(({ id }) => id)] });
  const places = Math.max(1, agentModeSettingsOf(getS().settings).maxLiveSessions - listThreads().filter(isBusy).length);
  async function work(): Promise<void> {
    for (let thread = waiting.shift(); thread; thread = waiting.shift()) {
      const { id } = thread;
      if (!await goOn(id)) onFail(thread);
      useContinuing.setState(({ ids }) => ({ ids: ids.filter((other) => other !== id) }));
    }
  }
  await Promise.all(Array.from({ length: places }, work));
}
