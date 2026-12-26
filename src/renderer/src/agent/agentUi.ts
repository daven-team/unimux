/** What Agent mode shows: the thread or draft in the chat, the panel beside it and the open tabs. */
import { useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { agentModeSettingsOf, shownThreadsOf, type ChatThread, type ModelChoice, type PermissionLevel, type UserInput } from '../../../shared/chat';
import type { ProviderId } from '../../../shared/providers';
import { updateSettings } from '../../../shared/state';
import { switchProject } from '../actions';
import { showTerminalTabs } from '../files';
import { tr } from '../i18n';
import { frameNow, useFrame } from '../shell/rightPanelStore';
import { choiceFor, fileChoice, NO_CHOICE } from '../models/choice';
import { getS, toast, update, useStore } from '../store';
import { isWindowShown, onWindowShown } from '../windowShown';
import { BUILTIN, closeThreadTab, findAgent, openThreadTab, unlistedAgent, useAgentDirectory, useDirectory, type AgentSummary } from './agentDirectory';
import { offerUndo } from './archiveUndo';
import { chatFailure } from './chatCall';
import { ChatRequestError, failureOf, failureText, type ChatFailure } from './chatErrors';
import { changeContent, contentOf, draftKey, isEmptyContent, returnToContent, type DraftThread } from './composerContent';
import { withFirstSteps } from './firstSend';
import { withFolderTrust } from './folderTrust';
import { getThread, isStarting, noteThread, whenThread } from './threadIndex';

export type { DraftThread } from './composerContent';

export interface AgentUi {
  visibleThreadId: string | null;
  /** The thread that starts with the first message, while no thread is shown. */
  draft: DraftThread | null;
  /** The project whose new agent is being made in the place of the chat (`catalog/newAgentStore.ts`). */
  newAgentIn: string | null;
  /** The agent a new thread is for. */
  selectedAgentRef: string | null;
  /** A chat was opened and the right panel has not made room for it yet. */
  isChatWanted: boolean;
  /** A text prepared for the composer of `key` (a thread id or `draftKey`). */
  composerSeed: { key: string; text: string } | null;
  /** Agents the user has just removed, while their chats go to the archive: the list does not show them any more. */
  leavingAgents: readonly string[];
}

export const useAgentUi = create<AgentUi>(() => ({
  visibleThreadId: null, draft: null, newAgentIn: null, selectedAgentRef: null, isChatWanted: false, composerSeed: null, leavingAgents: [],
}));

function changeTabs(change: (open: readonly string[], shown: readonly string[]) => string[]): void {
  update((st) => {
    const agentMode = agentModeSettingsOf(st.settings);
    const openThreads = change(agentMode.openThreads, shownThreadsOf(agentMode));
    if (openThreads.length === agentMode.openThreads.length && openThreads.every((id, i) => id === agentMode.openThreads[i])) return st;
    return updateSettings(st, { agentMode: { ...agentMode, openThreads } });
  });
}

/** Puts a thread in the chat and remembers it as the one the user left last; `AgentMain` tells the service once it is really on the screen. */
function show(id: string): void {
  const selectedAgentRef = getThread(id)?.agentRef ?? useAgentUi.getState().selectedAgentRef;
  useAgentUi.setState({ visibleThreadId: id, draft: null, newAgentIn: null, selectedAgentRef });
  update((st) => {
    const agentMode = agentModeSettingsOf(st.settings);
    const before = shownThreadsOf(agentMode);
    if (before[0] === id) return st;
    const shownThreads = [id, ...before.filter((other) => other !== id && agentMode.openThreads.includes(other))];
    return updateSettings(st, { agentMode: { ...agentMode, shownThreads } });
  });
}

/** Brings a thread with its project to the front, in a tab. */
export function openThread(id: string): void {
  const thread = getThread(id);
  if (thread && thread.projectId !== getS().activeProjectId && getS().projects.some((p) => p.id === thread.projectId)) switchProject(thread.projectId);
  else showTerminalTabs();
  changeTabs((open, shown) => openThreadTab(open, id, useAgentUi.getState().visibleThreadId, shown));
  show(id);
  useAgentUi.setState({ isChatWanted: true });
}

/** An empty chat with an agent in a project (the active one by default); nothing starts before the first message. */
export function openDraft(agentRef: string, projectId: string | null = getS().activeProjectId): void {
  if (!projectId) return;
  showTerminalTabs();
  useAgentUi.setState({ visibleThreadId: null, draft: { agentRef, projectId, model: null, permission: null }, newAgentIn: null, selectedAgentRef: agentRef, isChatWanted: true });
}

/** The level a draft starts with; null while the file of its agent was not read yet. */
export function permissionOfDraft({ agentRef, permission }: DraftThread): PermissionLevel | null {
  if (permission) return permission;
  const agent = findAgent(agentRef);
  if (!agent && !agentRef.startsWith(BUILTIN)) return null;
  return agent?.permission ?? agentModeSettingsOf(getS().settings).defaultPermission;
}

/** `permissionOfDraft`, following the agents and the settings. */
export function useDraftPermission(draft: DraftThread | null): PermissionLevel | null {
  useAgentDirectory();
  useStore((st) => st.s.settings);
  return draft && permissionOfDraft(draft);
}

/** What the user picked for a draft; `null`: nothing, then their last choice with the agent counts, and after it its file. */
const pickedIn = ({ model, effort = null, provider }: DraftThread): ModelChoice | null => (model !== null || effort !== null || provider !== undefined ? { model, effort } : null);

/** The provider of an agent; a built-in one names it itself, also before the providers were read. */
export const providerOfRef = (agentRef: string): Pick<AgentSummary, 'provider' | 'builtin' | 'model' | 'effort'> | undefined =>
  findAgent(agentRef) ?? (agentRef.startsWith(BUILTIN) ? { provider: agentRef.slice(BUILTIN.length), builtin: true } : undefined);

/** The model and the effort a chat begun by hand starts with. `isFile`: they only repeat what the file of the agent says. */
export function choiceOfDraft(draft: DraftThread): ModelChoice & { isFile: boolean } {
  const picked = pickedIn(draft);
  if (picked) return { ...picked, isFile: false };
  const agent = providerOfRef(draft.agentRef);
  const file = agent ? fileChoice(agent) : null;
  const choice = agent ? choiceFor(agent, file, agentModeSettingsOf(getS().settings).lastChoice?.[draft.agentRef]) : NO_CHOICE;
  return { ...choice, isFile: choice === file || choice === NO_CHOICE };
}

/** `choiceOfDraft`, following the agents and the settings. */
export function useDraftChoice(draft: DraftThread): ModelChoice {
  useAgentDirectory();
  useStore((st) => st.s.settings);
  return choiceOfDraft(draft);
}

/** The thread of a refused start when it took another message meanwhile and so stays. The service knows it: `chat:threads` comes a little later. */
async function threadThatStayed(threadId: string): Promise<ChatThread | undefined> {
  try {
    return (await window.mc.chat.list({ includeArchived: true })).find((t) => t.id === threadId);
  } catch {
    return getThread(threadId);
  }
}

/** Starts the thread of a draft and gives its id (a `ChatRequestError` when it was refused); the user stays where they are if they left the draft meanwhile.
 *  Without a level the user picked, the app takes the one of the agent's file; a model it takes from the file too, unless the user
 *  chose one with this agent before (`choiceOfDraft`), which a thread in the background never looks at. A start that takes its time is shown in the thread
 *  already, with its message and the stop button; the draft comes back when it is refused, unless the thread took another message.
 *  `onOpen` hears once that the thread has the message: from then on the draft of the agent is a new one.
 *  `isInBackground`: the thread gets its tab and never comes to the front, also when the user is in the same draft. */
export async function startFromDraft(
  draft: DraftThread, input: UserInput, onOpen: (threadId: string) => void = () => {}, { isInBackground = false }: { isInBackground?: boolean } = {},
): Promise<string> {
  const { agentRef, projectId, provider, permission } = draft;
  const threadId = crypto.randomUUID();
  const { model, effort, isFile } = isInBackground ? { ...pickedIn(draft) ?? NO_CHOICE, isFile: false } : choiceOfDraft(draft);
  const request = {
    threadId, agentRef, projectId, provider, permission: permission ?? undefined, initialMessage: input,
    model: isFile ? undefined : model ?? undefined, effort: isFile ? undefined : effort ?? undefined,
  };
  let left: DraftThread | null = null;
  let isOver = false;
  let isOpen = false;
  const open = (id: string): void => {
    if (isOpen) return;
    isOpen = true;
    const now = useAgentUi.getState();
    changeTabs((tabs, shown) => openThreadTab(tabs, id, now.visibleThreadId, shown));
    if (!isInBackground && now.draft && draftKey(now.draft) === draftKey(draft)) {
      left = now.draft;
      show(id);
    }
    onOpen(id);
  };
  void whenThread(threadId, (thread) => isOver || isStarting(thread)).then(() => { if (!isOver) open(threadId); });
  try {
    const runsOn = provider ?? providerOfRef(agentRef)?.provider ?? '';
    const start = () => window.mc.chat.start(request);
    const result = await (isInBackground ? withFolderTrust(start) : withFirstSteps({ key: draftKey(draft), provider: runsOn, place: { projectId, provider: runsOn } }, start));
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
    changeTabs((tabs) => closeThreadTab(tabs, threadId));
    if (left && useAgentUi.getState().visibleThreadId === threadId) useAgentUi.setState({ visibleThreadId: null, draft: left, selectedAgentRef: agentRef });
    throw e;
  } finally {
    isOver = true;
  }
}

/** Opens a new thread that goes on from `fromItemId`, or from the end of the thread. */
export async function branchThread(threadId: string, fromItemId?: string): Promise<void> {
  let thread: ChatThread;
  try {
    const result = await window.mc.chat.branch(threadId, fromItemId);
    if (!result.ok) throw new ChatRequestError(result);
    ({ thread } = result);
  } catch (e) {
    toast(tr(failureText(failureOf(e))), 'error');
    return;
  }
  noteThread(thread);
  openThread(thread.id);
}

/** Keeps the chat in the active project: anything from another one gives way to the tab of this project the user left last, without one to the tab that changed last. */
export function followProject(projectId: string | null): void {
  const { visibleThreadId, draft, newAgentIn } = useAgentUi.getState();
  if (projectId !== null && (newAgentIn ?? draft?.projectId ?? (visibleThreadId && getThread(visibleThreadId)?.projectId)) === projectId) return;
  const agentMode = agentModeSettingsOf(getS().settings);
  const tabs = agentMode.openThreads
    .flatMap((id) => getThread(id) ?? [])
    .filter((t) => t.projectId === projectId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const left = shownThreadsOf(agentMode).find((id) => tabs.some((t) => t.id === id));
  const last = tabs.find((t) => t.id === left) ?? tabs[0];
  if (last) {
    show(last.id);
    useAgentUi.setState({ isChatWanted: true });
  } else useAgentUi.setState({ visibleThreadId: null, draft: null, newAgentIn: null, selectedAgentRef: null });
}

/** Removes a tab; the thread itself goes on. */
export function closeTab(id: string): void {
  changeTabs((open) => closeThreadTab(open, id));
  if (useAgentUi.getState().visibleThreadId !== id) return;
  useAgentUi.setState({ visibleThreadId: null });
  followProject(getS().activeProjectId);
}

async function setArchived(threadId: string, archived: boolean): Promise<ChatFailure | null> {
  // A message that still waits for its picture would bring the thread back: it stays in the composer.
  if (archived && contentOf(threadId).due) changeContent(threadId, { due: false });
  const failure = await chatFailure(() => window.mc.chat.archive(threadId, archived));
  if (!failure && archived) closeTab(threadId);
  return failure;
}

/** Puts a thread away with its tab, or brings it back to the list; an archived thread keeps its messages. */
export async function archiveThread(threadId: string, archived: boolean): Promise<void> {
  const wasShown = useAgentUi.getState().visibleThreadId === threadId;
  const failure = await setArchived(threadId, archived);
  if (failure) toast(tr(failureText(failure)), 'error');
  else if (archived) offerUndo(() => void archiveThread(threadId, false).then(() => { if (wasShown) openThread(threadId); }));
}

/** Puts several threads away; whether all of them went. The user hears once about those that stayed. */
export async function archiveThreads(threadIds: readonly string[]): Promise<boolean> {
  // The one on the screen comes last: its place would else go to another one that is about to leave.
  const { visibleThreadId } = useAgentUi.getState();
  const ids = [...threadIds].sort((a, b) => Number(a === visibleThreadId) - Number(b === visibleThreadId));
  const failures: ChatFailure[] = [];
  // One after another, as Git may have to remove their worktrees from one repository.
  for (const id of ids) {
    const failure = await setArchived(id, true);
    if (failure) failures.push(failure);
  }
  if (failures.length > 0) toast(tr('Czaty, które zostały na liście: {count}. {error}', { count: failures.length, error: tr(failureText(failures[0])) }), 'error');
  return failures.length === 0;
}

/** Leaves the empty chat with an agent that was removed; one with a text stays, so that the text is not lost. */
export function leaveDraft(agentRef: string): void {
  const { draft } = useAgentUi.getState();
  if (draft?.agentRef !== agentRef || !isEmptyContent(draftKey(draft))) return;
  useAgentUi.setState({ draft: null });
  followProject(getS().activeProjectId);
}

export async function renameThread(threadId: string, title: string): Promise<void> {
  const failure = await chatFailure(() => window.mc.chat.rename(threadId, title));
  if (failure) toast(tr(failureText(failure)), 'error');
}

/** One agent; for one that is not in the list (its provider is off, or it is of another project) what its thread and its file still tell. */
export function useAgent(agentRef: string, provider?: ProviderId): AgentSummary {
  // All of it: an answer that comes later may tell more of one that is not in the list.
  const { all } = useDirectory();
  const settings = useStore((st) => st.s.settings);
  const activeProjectId = useStore((st) => st.s.activeProjectId);
  return all.find((a) => a.agentRef === agentRef) ?? unlistedAgent(agentRef, provider, settings, activeProjectId);
}

/** Whether the chat is what the main area shows. */
export const useIsChatInFront = (): boolean => useFrame((frame) => frame.surface === 'agent');

function subscribeWindow(listener: () => void): () => void {
  const off = onWindowShown(listener);
  document.addEventListener('visibilitychange', listener);
  return () => {
    off();
    document.removeEventListener('visibilitychange', listener);
  };
}

/** Whether the chat is on the screen, though the right panel may lie over it. */
export function useIsChatSeen(): boolean {
  const isWindowSeen = useSyncExternalStore(subscribeWindow, isWindowShown);
  return useIsChatInFront() && isWindowSeen;
}

/** The thread whose messages the user can see. */
export function useSeenThreadId(): string | null {
  const isSeen = useIsChatSeen();
  const isCovered = useFrame((frame) => frame.over);
  return useAgentUi((ui) => (isSeen && !isCovered ? ui.visibleThreadId : null));
}

/** Whether the messages of this thread are on the screen, outside React. */
export function isThreadInFront(threadId: string): boolean {
  const { surface, over } = frameNow();
  return useAgentUi.getState().visibleThreadId === threadId && surface === 'agent' && !over;
}
