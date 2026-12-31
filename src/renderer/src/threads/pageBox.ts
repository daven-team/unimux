/** The field of the page of all threads: whom the work goes to, and what became of the last one that was sent. */
import { create } from 'zustand';
import { homeOf } from '../../../shared/agentGroups';
import type { UserInput } from '../../../shared/chat';
import { newChatRows, projectForChat, saidAt } from '../../../shared/chatList';
import { stepLabel } from '../../../shared/stepLabel';
import { choiceOfDraft, providerOfRef } from '../agent/agentUi';
import { findAgent, listAgents, nameOfAgent } from '../agent/agentDirectory';
import { chatFailure } from '../agent/chatCall';
import { draftKey, PAGE_DRAFT, returnToContent, type DraftThread } from '../agent/composerContent';
import { startThread } from '../agent/draftStart';
import { withFirstSteps } from '../agent/firstSend';
import { listThreads } from '../agent/threadIndex';
import { chatWire } from '../agent/wire';
import { getS } from '../store';

export const UNDO_MS = 8000;

/** The last work that was given away. `canUndo`: for a moment, and only while the agent used no tool. */
export interface Given { threadId: string; name: string; input: UserInput; canUndo: boolean }

interface PageBox { agentRef: string | null; projectId: string | null; given: Given | null }
export const usePageBox = create<PageBox>(() => ({ agentRef: null, projectId: null, given: null }));

/** Whom the user talked to last, else the first agent that can start. */
function usualAgent(): string | null {
  const used = [...listThreads()].filter((t) => !t.channelId && !t.automation && !t.spawn).sort((a, b) => saidAt(b) - saidAt(a));
  const last = used.find(({ agentRef }) => findAgent(agentRef)?.ready)?.agentRef;
  return last ?? newChatRows(listAgents(), used, 1).rows[0]?.agentRef ?? null;
}

/** Who gets what is written, and where; null while there is nobody, or no project. */
export function pageDraft({ agentRef: chosen, projectId: wanted }: Pick<PageBox, 'agentRef' | 'projectId'>): DraftThread | null {
  const agentRef = chosen !== null && findAgent(chosen) ? chosen : usualAgent();
  if (agentRef === null) return null;
  const { projects, activeProjectId } = getS();
  const has = (id: string | null | undefined): id is string => projects.some((p) => p.id === id);
  const home = homeOf(agentRef);
  const projectId = home !== undefined ? home
    : has(wanted) ? wanted : has(activeProjectId) ? activeProjectId : projectForChat(agentRef, listThreads({ agentRef }), projects, activeProjectId, findAgent(agentRef)?.homeProject);
  return has(projectId) ? { agentRef, projectId, model: null, permission: null, isOnPage: true } : null;
}

/** Threads that were taken back while their start was still under way: that it failed then is what the user wanted. */
const takenBack = new Set<string>();
let stopWatch = (): void => {};

function offerBack(given: Given): void {
  stopWatch();
  usePageBox.setState({ given });
  const end = (): void => {
    stopWatch();
    usePageBox.setState(({ given: now }) => (now?.threadId === given.threadId ? { given: { ...now, canUndo: false } } : {}));
  };
  const timer = setTimeout(end, UNDO_MS);
  const off = chatWire().onEvents((threadId, events) => {
    if (threadId === given.threadId && events.some((event) => event.type === 'itemStarted' && stepLabel(event.item) !== null)) end();
  });
  stopWatch = () => { clearTimeout(timer); off(); };
}

/** Starts a thread that waits for a free session when all are taken; the user stays on the page. */
export async function giveWork(draft: DraftThread, input: UserInput, onOpen: (threadId: string) => void): Promise<string> {
  const { model, effort, isFile } = choiceOfDraft(draft);
  const provider = providerOfRef(draft.agentRef)?.provider ?? '';
  let begun: string | null = null;
  try {
    return await startThread(draft, input, {
      choice: isFile ? {} : { model, effort },
      asThread: { waits: true },
      run: (call) => withFirstSteps({ key: draftKey(draft), provider, place: { projectId: draft.projectId, provider } }, call),
      onOpen(threadId) {
        begun = threadId;
        offerBack({ threadId, name: nameOfAgent(draft.agentRef), input, canUndo: true });
        onOpen(threadId);
      },
      onGone(threadId) {
        usePageBox.setState(({ given }) => (given?.threadId === threadId ? { given: null } : {}));
      },
    });
  } catch (error) {
    if (begun !== null && takenBack.has(begun)) return begun;
    throw error;
  }
}

/** Takes the work back: the thread goes, its text stands in the field again. */
export async function takeBack({ threadId, input }: Given): Promise<void> {
  stopWatch();
  takenBack.add(threadId);
  usePageBox.setState({ given: null });
  returnToContent(PAGE_DRAFT, input);
  await chatFailure(() => window.mc.chat.interrupt(threadId));
  if (await isRemoved(threadId)) return;
  // It is stopped and put away at least.
  await chatFailure(() => window.mc.chat.archive(threadId, true));
}

/** Removes a thread that was given a moment ago. The user saw no list, so it stays when more came to it meanwhile. */
async function isRemoved(threadId: string): Promise<boolean> {
  try {
    const counted = await window.mc.chat.removalFacts({ threadId });
    if (!counted.ok) return false;
    const removed = await window.mc.chat.removeForGood({ threadId }, { plan: counted.facts.plan, keepChats: false });
    return removed.ok && 'left' in removed.answer;
  } catch {
    return false;
  }
}
