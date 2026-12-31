/** What Agent mode shows: the thread or draft in the chat, the panel beside it and the open tabs. */
import { useSyncExternalStore } from 'react';
import { agentModeSettingsOf, shownThreadsOf, type ChatThread, type ModelChoice, type PermissionLevel, type UserInput } from '../../../shared/chat';
import { projectForChat } from '../../../shared/chatList';
import { parseAgentRef } from '../../../shared/catalog';
import { updateSettings } from '../../../shared/state';
import { switchProject } from '../actions';
import { showTerminalTabs } from '../files';
import { tr } from '../i18n';
import { setAppMode } from '../shell/appModeActions';
import { openRailView } from '../shell/railView';
import { frameNow, useFrame } from '../shell/rightPanelStore';
import { choiceFor, fileChoice, NO_CHOICE } from '../models/choice';
import { getS, getUi, setUi, toast, update, useStore } from '../store';
import { isWindowShown, onWindowShown } from '../windowShown';
import { BUILTIN, closeThreadTab, findAgent, openThreadTab, useAgentDirectory, type AgentSummary } from './agentDirectory';
import { offerUndo } from './archiveUndo';
import { chatFailure } from './chatCall';
import { ChatRequestError, failureOf, failureText, type ChatFailure } from './chatErrors';
import { changeContent, contentOf, draftKey, isEmptyContent, type DraftThread } from './composerContent';
import { useAgentUi } from './chatUi';
import { startThread } from './draftStart';
import { withFirstSteps } from './firstSend';
import { withFolderTrust } from './folderTrust';
import { getThread, listThreads, noteThread } from './threadIndex';

export type { DraftThread } from './composerContent';
export { useAgentUi, type AgentUi } from './chatUi';
export { useAgent } from './useAgent';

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

/** The page of all threads shows chats over the terminals too: what leaves it for a chat goes to Agent mode. */
function leaveThreadsPage(): void {
  if (getUi().pageThread !== null) setAppMode('agent');
}

/** Brings a thread with its project to the front, in a tab. */
export function openThread(id: string): void {
  leaveThreadsPage();
  bringThread(id);
}

function bringThread(id: string): void {
  const thread = getThread(id);
  if (thread && thread.projectId !== getS().activeProjectId && getS().projects.some((p) => p.id === thread.projectId)) switchProject(thread.projectId);
  else showTerminalTabs();
  changeTabs((open, shown) => openThreadTab(open, id, useAgentUi.getState().visibleThreadId, shown));
  show(id);
  useAgentUi.setState({ isChatWanted: true });
}

/** Opens a thread beside the page of all threads, which stays. */
export function openThreadOnPage(id: string): void {
  bringThread(id);
  openRailView('threads');
  setUi({ pageThread: id });
}

/** An empty chat with an agent in a project, which becomes the active one; without one where the user talked to the agent last.
 *  An agent of a project works nowhere else. Nothing starts before the first message. */
export function openDraft(agentRef: string, wanted?: string): void {
  const { projects, activeProjectId } = getS();
  const home = projectForChat(agentRef, listThreads({ agentRef, includeArchived: true }), projects, activeProjectId, findAgent(agentRef)?.homeProject);
  const projectId = parseAgentRef(agentRef)?.projectId === undefined && projects.some((p) => p.id === wanted) ? wanted! : home;
  if (projectId === null) {
    if (projects.length > 0) toast(tr('Projektu tego agenta nie ma już w unimuxie'), 'error');
    return;
  }
  leaveThreadsPage();
  if (projectId !== activeProjectId) switchProject(projectId);
  else showTerminalTabs();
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

/** Starts the thread of a draft and gives its id (a `ChatRequestError` when it was refused); the user stays where they are if they left the draft meanwhile.
 *  Without a level the user picked, the app takes the one of the agent's file; a model it takes from the file too, unless the user
 *  chose one with this agent before (`choiceOfDraft`), which a thread in the background never looks at. A start that takes its time is shown in the thread
 *  already, with its message and the stop button; the draft comes back when it is refused, unless the thread took another message.
 *  `onOpen` hears once that the thread has the message: from then on the draft of the agent is a new one.
 *  `isInBackground`: the thread gets its tab and never comes to the front, also when the user is in the same draft. */
export function startFromDraft(
  draft: DraftThread, input: UserInput, onOpen: (threadId: string) => void = () => {}, { isInBackground = false }: { isInBackground?: boolean } = {},
): Promise<string> {
  const { agentRef, projectId, provider } = draft;
  const { model, effort, isFile } = isInBackground ? { ...pickedIn(draft) ?? NO_CHOICE, isFile: false } : choiceOfDraft(draft);
  const runsOn = provider ?? providerOfRef(agentRef)?.provider ?? '';
  let left: DraftThread | null = null;
  return startThread(draft, input, {
    choice: isFile ? {} : { model, effort },
    ...(isInBackground && { asThread: { waits: false } }),
    run: (call) => (isInBackground ? withFolderTrust(call) : withFirstSteps({ key: draftKey(draft), provider: runsOn, place: { projectId, provider: runsOn } }, call)),
    onOpen(id) {
      const now = useAgentUi.getState();
      changeTabs((tabs, shown) => openThreadTab(tabs, id, now.visibleThreadId, shown));
      if (!isInBackground && now.draft && draftKey(now.draft) === draftKey(draft)) {
        left = now.draft;
        show(id);
      }
      onOpen(id);
    },
    onGone(id) {
      changeTabs((tabs) => closeThreadTab(tabs, id));
      if (left && useAgentUi.getState().visibleThreadId === id) useAgentUi.setState({ visibleThreadId: null, draft: left, selectedAgentRef: agentRef });
    },
  });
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

/** Whether the chat is what the main area shows, and Settings do not lie over it. */
export function useIsChatInFront(): boolean {
  const isCovered = useStore((st) => st.ui.settingsActive);
  return useFrame((frame) => frame.surface === 'agent' || frame.pageChat !== null) && !isCovered;
}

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
  const { surface, pageChat, over } = frameNow();
  return useAgentUi.getState().visibleThreadId === threadId && (surface === 'agent' || pageChat !== null) && !over && !getUi().settingsActive;
}
