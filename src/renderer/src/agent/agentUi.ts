/** What Agent mode shows: the thread or draft in the chat, the panel beside it and the open tabs. */
import { useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { agentModeSettingsOf, shownThreadsOf, type ChatThread, type PermissionLevel, type UserInput } from '../../../shared/chat';
import { mainSurface } from '../../../shared/mainSurface';
import type { ProviderId } from '../../../shared/providers';
import { updateSettings } from '../../../shared/state';
import { switchProject } from '../actions';
import { showTerminalTabs } from '../files';
import { tr } from '../i18n';
import { getAppMode, useAppMode } from '../shell/appModeActions';
import { useRailView } from '../shell/railView';
import { getShownFileId, useShownFileId } from '../splitView';
import { useSshStore } from '../sshStore';
import { getS, getUi, toast, update, useStore } from '../store';
import { isWindowShown, onWindowShown } from '../windowShown';
import { BUILTIN, closeThreadTab, findAgent, openThreadTab, unlistedAgent, useAgentDirectory, useDirectory, type AgentSummary } from './agentDirectory';
import { chatFailure } from './chatCall';
import { ChatRequestError, failureOf, failureText, type ChatFailure } from './chatErrors';
import { changeContent, contentOf, draftKey, isEmptyContent, returnToContent, type DraftThread } from './composerContent';
import { withFolderTrust } from './folderTrust';
import { getThread, isStarting, noteThread, whenThread } from './threadIndex';

export type { DraftThread } from './composerContent';

export type RightPanelId = 'details' | 'files' | 'git' | 'library';

export interface AgentUi {
  visibleThreadId: string | null;
  /** The thread that starts with the first message, while no thread is shown. */
  draft: DraftThread | null;
  /** The agent a new thread is for. */
  selectedAgentRef: string | null;
  rightPanel: RightPanelId | null;
  /** The panel lies over the chat, as there is no room for both: the user does not see the chat. */
  isChatCovered: boolean;
  /** A chat was opened and the panel has not made room for it yet. */
  isChatWanted: boolean;
  /** A text prepared for the composer of `key` (a thread id or `draftKey`). */
  composerSeed: { key: string; text: string } | null;
  /** Agents the user has just removed, while their chats go to the archive: the list does not show them any more. */
  leavingAgents: readonly string[];
}

export const useAgentUi = create<AgentUi>(() => ({
  visibleThreadId: null, draft: null, selectedAgentRef: null, rightPanel: null, isChatCovered: false, isChatWanted: false, composerSeed: null, leavingAgents: [],
}));

function changeTabs(change: (open: readonly string[]) => string[]): void {
  update((st) => {
    const agentMode = agentModeSettingsOf(st.settings);
    const openThreads = change(agentMode.openThreads);
    if (openThreads.length === agentMode.openThreads.length && openThreads.every((id, i) => id === agentMode.openThreads[i])) return st;
    return updateSettings(st, { agentMode: { ...agentMode, openThreads } });
  });
}

/** Puts a thread in the chat and remembers it as the one the user left last; `AgentMain` tells the service once it is really on the screen. */
function show(id: string): void {
  const selectedAgentRef = getThread(id)?.agentRef ?? useAgentUi.getState().selectedAgentRef;
  useAgentUi.setState({ visibleThreadId: id, draft: null, selectedAgentRef });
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
  changeTabs((open) => openThreadTab(open, id, useAgentUi.getState().visibleThreadId));
  show(id);
  useAgentUi.setState({ isChatWanted: true });
}

/** An empty chat with an agent in a project (the active one by default); nothing starts before the first message. */
export function openDraft(agentRef: string, projectId: string | null = getS().activeProjectId): void {
  if (!projectId) return;
  showTerminalTabs();
  useAgentUi.setState({ visibleThreadId: null, draft: { agentRef, projectId, model: null, permission: null }, selectedAgentRef: agentRef, isChatWanted: true });
}

/** The level a draft starts with; null while the file of its agent was not read yet. */
export function permissionOfDraft({ agentRef, permission }: DraftThread): PermissionLevel | null {
  if (permission) return permission;
  const agent = findAgent(agentRef);
  if (!agent && !agentRef.startsWith(BUILTIN)) return null;
  return agent?.permission ?? agentModeSettingsOf(getS().settings).defaultPermission;
}

/** `permissionOfDraft`, following the agents and the settings. */
export function useDraftPermission(draft: DraftThread): PermissionLevel | null {
  useAgentDirectory();
  useStore((st) => st.s.settings);
  return permissionOfDraft(draft);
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
 *  Without a level the user picked, the app takes the one of the agent's file. A start that takes its time is shown in the thread
 *  already, with its message and the stop button; the draft comes back when it is refused, unless the thread took another message.
 *  `onOpen` hears once that the thread has the message: from then on the draft of the agent is a new one.
 *  `isInBackground`: the thread gets its tab and never comes to the front, also when the user is in the same draft. */
export async function startFromDraft(
  draft: DraftThread, input: UserInput, onOpen: (threadId: string) => void = () => {}, { isInBackground = false }: { isInBackground?: boolean } = {},
): Promise<string> {
  const { agentRef, projectId, model, permission } = draft;
  const threadId = crypto.randomUUID();
  const request = { threadId, agentRef, projectId, model: model ?? undefined, permission: permission ?? undefined, initialMessage: input };
  let left: DraftThread | null = null;
  let isOver = false;
  let isOpen = false;
  const open = (id: string): void => {
    if (isOpen) return;
    isOpen = true;
    const now = useAgentUi.getState();
    changeTabs((tabs) => openThreadTab(tabs, id, now.visibleThreadId));
    if (!isInBackground && now.draft && draftKey(now.draft) === draftKey(draft)) {
      left = now.draft;
      show(id);
    }
    onOpen(id);
  };
  void whenThread(threadId, (thread) => isOver || isStarting(thread)).then(() => { if (!isOver) open(threadId); });
  try {
    const result = await withFolderTrust(() => window.mc.chat.start(request));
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
  const { visibleThreadId, draft } = useAgentUi.getState();
  if (projectId !== null && (draft?.projectId ?? (visibleThreadId && getThread(visibleThreadId)?.projectId)) === projectId) return;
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
  } else useAgentUi.setState({ visibleThreadId: null, draft: null, selectedAgentRef: null });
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
  const failure = await setArchived(threadId, archived);
  if (failure) toast(tr(failureText(failure)), 'error');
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
export function useIsChatInFront(): boolean {
  const mode = useAppMode();
  const settingsActive = useStore((st) => st.ui.settingsActive);
  const sshActive = useSshStore((st) => st.viewActive);
  const railView = useRailView();
  const fileOpen = useShownFileId() !== null;
  return mainSurface({ mode, settingsActive, sshActive, railView, fileOpen, split: false }) === 'agent';
}

/** Whether the chat is what the main area shows, outside React. */
function isChatInFront(): boolean {
  const { settingsActive, railView } = getUi();
  return mainSurface({
    mode: getAppMode(), settingsActive, sshActive: useSshStore.getState().viewActive, railView, fileOpen: getShownFileId() !== null, split: false,
  }) === 'agent';
}

function subscribeWindow(listener: () => void): () => void {
  const off = onWindowShown(listener);
  document.addEventListener('visibilitychange', listener);
  return () => {
    off();
    document.removeEventListener('visibilitychange', listener);
  };
}

/** Whether the chat is on the screen, though the panel may lie over it. */
export function useIsChatSeen(): boolean {
  const isWindowSeen = useSyncExternalStore(subscribeWindow, isWindowShown);
  return useIsChatInFront() && isWindowSeen;
}

/** The thread whose messages the user can see. */
export function useSeenThreadId(): string | null {
  const isSeen = useIsChatSeen();
  return useAgentUi((ui) => (isSeen && !ui.isChatCovered ? ui.visibleThreadId : null));
}

/** Whether the messages of this thread are on the screen, outside React. */
export function isThreadInFront(threadId: string): boolean {
  const { visibleThreadId, isChatCovered } = useAgentUi.getState();
  return visibleThreadId === threadId && !isChatCovered && isChatInFront();
}
