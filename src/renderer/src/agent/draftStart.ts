/** The first message of a draft begins a thread. What the window shows meanwhile is up to the window. */
import type { ChatResult, ChatThread, ModelChoice, UserInput } from '../../../shared/chat';
import { ChatRequestError, failureOf } from './chatErrors';
import { changeContent, contentOf, draftKey, returnToContent, type DraftThread } from './composerContent';
import { isMainDraft } from './mainChat';
import { getThread, isStarting, noteThread, whenThread } from './threadIndex';

/** The thread of a refused start when it took another message meanwhile and so stays. The service knows it: `chat:threads` comes a little later. */
async function threadThatStayed(threadId: string): Promise<ChatThread | undefined> {
  try {
    return (await window.mc.chat.list({ includeArchived: true })).find((t) => t.id === threadId);
  } catch {
    return getThread(threadId);
  }
}

type Started = ChatResult<{ thread: ChatThread }>;

export interface DraftStart {
  /** The model and the effort the user chose; without them the file of the agent says. */
  choice: Partial<ModelChoice>;
  /** A thread also for an agent without a main chat; `waits`: for a free session, when all are taken. */
  asThread?: { waits: boolean };
  /** Runs the request, with whatever has to come before it. */
  run: (call: () => Promise<Started>) => Promise<Started>;
  /** Once: the thread has the message, or takes its time to start with it. */
  onOpen: (threadId: string) => void;
  /** The start was refused and the thread is gone again. */
  onGone: (threadId: string) => void;
}

/** Gives the id of the thread, or a `ChatRequestError` when the start was refused: what the user wrote in the thread meanwhile is in the draft again then. */
export async function startThread(draft: DraftThread, input: UserInput, { choice, asThread, run, onOpen, onGone }: DraftStart): Promise<string> {
  const { agentRef, projectId, provider, permission, accountGroup } = draft;
  const threadId = crypto.randomUUID();
  const request = {
    threadId, agentRef, projectId, provider, permission: permission ?? undefined, initialMessage: input,
    model: choice.model ?? undefined, effort: choice.effort ?? undefined, accountGroup,
    place: !asThread && isMainDraft(draft) ? 'main' as const : 'thread' as const, ...(asThread?.waits && { whenFull: 'wait' as const }),
  };
  let isOver = false;
  let isOpen = false;
  const open = (id: string): void => {
    if (isOpen) return;
    isOpen = true;
    onOpen(id);
  };
  void whenThread(threadId, (thread) => isOver || isStarting(thread)).then(() => { if (!isOver) open(threadId); });
  try {
    const result = await run(() => window.mc.chat.start(request));
    if (!result.ok) throw new ChatRequestError(result);
    const { thread } = result;
    noteThread(thread);
    open(thread.id);
    return thread.id;
  } catch (e) {
    const stayed = isOpen ? await threadThatStayed(threadId) : undefined;
    if (stayed) {
      returnToContent(threadId, input);
      changeContent(threadId, { failure: failureOf(e) });
      return threadId;
    }
    // What the user began to write there is not lost with the thread.
    if (isOpen) returnToContent(draftKey(draft), contentOf(threadId));
    changeContent(threadId, { text: '', attachments: [], quotes: undefined });
    onGone(threadId);
    throw e;
  } finally {
    isOver = true;
  }
}
