/** What the small chat shows and what it says of itself. The conversation is the one of the main window; what the app knows
 *  beyond it comes cut down from Rust (`desk:chatState`), and nothing here is written back into the state of the app. */
import { create } from 'zustand';
import { parseAgentRef } from '../../../shared/catalog';
import { agentModeSettingsOf, type ChatThread, type ThreadStatus, type UserInput } from '../../../shared/chat';
import { newChatRows, projectForChat } from '../../../shared/chatList';
import { agentName } from '../../../shared/conductor';
import type { DeskAgent, DeskChatHost, DeskChatOpen, DeskChatSays, DeskChatState, DeskChatTarget, DeskHandover, DeskProvider } from '../../../shared/desk';
import type { ProviderView } from '../../../shared/providers';
import { BUILTIN, findAgent, listAgents, setCatalogAgents, setProviderViews, type AgentSummary } from '../agent/agentDirectory';
import { faceColor, faceOf, jobOf, startersOf } from '../agent/agentFace';
import { useAgentUi } from '../agent/chatUi';
import { chatHost } from '../agent/chatHost';
import { changeContent, contentOf, draftKey, isEmptyContent, joinMessages, whenAdded, whenContent, type ComposerMessage, type DraftThread } from '../agent/composerContent';
import { flushComposerDrafts } from '../agent/composerDrafts';
import { QUICK_AGENT } from '../agent/draftsPlace';
import { startThread } from '../agent/draftStart';
import { focusComposer } from '../agent/focusComposer';
import { candidate, type Candidate } from '../agent/newChatWith';
import { noteProviderViews } from '../agent/providerReady';
import { useBegunCards } from '../agent/questionAnswer';
import { draftsOf, takeBackDrafts } from '../agent/questionDraft';
import { getThread, listThreads } from '../agent/threadIndex';
import { mainOf } from '../agent/mainChat';
import { useVoice } from '../agent/voice/voiceState';
import { applyAppearance } from '../appearance';
import { hexColor } from '../catalog/agentForm';
import { takeFeatures } from '../features';
import { tr } from '../i18n';
import { toast, useStore } from '../store';

interface SmallChat {
  state: DeskChatState | null;
  target: DeskChatTarget | null;
  /** The window of the desktop it lies in. */
  at: DeskChatHost;
  isPinned: boolean;
  /** The number of the opening it answers. */
  asked: number;
  /** The key for a quick question opened it and nothing was asked yet. */
  isQuick: boolean;
  /** How high the page is while only the field of that stands there; null: not measured yet. */
  tall: number | null;
}

export const useSmallChat = create<SmallChat>(() => ({ state: null, target: null, at: 'dock', isPinned: false, asked: 0, isQuick: false, tall: null }));

export const setPinned = (isPinned: boolean): void => useSmallChat.setState({ isPinned });

// ---- what the app knows ----

function agentOf(agent: DeskAgent, providers: readonly DeskProvider[]): AgentSummary {
  const { agentRef, name, provider, description, starters, title, icon, color, claudeColor, broken, fullAccess, homeProject } = agent;
  const fileName = agentName(agentRef);
  return {
    agentRef, name, provider, builtin: false, broken,
    ...(homeProject && { homeProject }),
    ...(fullAccess && { permission: 'full' as const }),
    color: faceColor(hexColor(color), claudeColor, fileName),
    face: faceOf(icon, fileName, description),
    job: jobOf(title, description),
    starters: startersOf(starters),
    ready: providers.some((p) => p.id === provider && p.agentReady),
  };
}

const viewOf = ({ name, version, ...rest }: DeskProvider): ProviderView =>
  ({ ...rest, displayName: name, version: version ?? undefined, enabled: true, runningSessions: 0 });

/** Gives the parts of the chat what they ask the state of the app for. */
export function takeState(state: DeskChatState): void {
  const { language, appearance, projects, activeProjectId, agents, providers, sendKey, turnSteps, features, microphone, voiceLanguage, firstSteps } = state;
  const { s } = useStore.getState();
  useStore.setState({
    ready: true,
    s: {
      ...s,
      activeProjectId,
      projects: projects.map(({ id, name }) => ({ id, name, path: '', color: '', tabs: [], archive: [], activeTabId: null })),
      settings: {
        ...s.settings, language, appearance,
        voice: microphone || voiceLanguage ? { microphone, language: voiceLanguage } : undefined,
        agentMode: { ...agentModeSettingsOf({}), sendKey, turnSteps, firstSteps },
        customProviders: providers.filter(({ id }) => id.startsWith('custom-')).map(({ id, name }) => ({ id: id as `custom-${string}`, name, command: '', args: [], env: [], mode: 'acp' })),
        endpoints: providers.filter(({ id }) => id.startsWith('endpoint-')).map(({ id, name }) => ({ id: id as `endpoint-${string}`, name, baseUrl: '', api: 'openai', model: '', runsIn: 'opencode', secretEnv: [] })),
      },
    },
  });
  takeFeatures(features);
  applyAppearance(document.documentElement, appearance);
  const views = providers.map(viewOf);
  setProviderViews(views);
  noteProviderViews(views);
  setCatalogAgents(agents.filter(({ agentRef }) => !agentRef.startsWith(BUILTIN)).map((agent) => agentOf(agent, providers)));
  useSmallChat.setState({ state });
}

/** The state of the app belongs to the main window: what a part of the chat would write there stays unwritten. */
export function keepStateReadOnly(): void {
  useStore.setState({ update: () => undefined });
}

// ---- what it shows ----

/** Where an empty chat with an agent works: its own project, else the one its file names, else the one the user talked to it in last, else the active one. */
export function projectFor(agentRef: string, wanted: string | null | undefined): string | null {
  const { projects = [], activeProjectId = null } = useSmallChat.getState().state ?? {};
  const isFree = parseAgentRef(agentRef)?.projectId === undefined;
  if (isFree && projects.some((p) => p.id === wanted)) return wanted!;
  return projectForChat(agentRef, listThreads({ agentRef, includeArchived: true }), projects, activeProjectId, findAgent(agentRef)?.homeProject);
}

export function show(target: DeskChatTarget, isQuick = false): void {
  const draftOf = (agentRef: string): DraftThread | null => {
    const projectId = projectFor(agentRef, target.kind === 'newChat' ? target.projectId : null);
    return projectId === null ? null : { agentRef, projectId, model: null, permission: null };
  };
  inOneStep(() => {
    if (target.kind === 'thread') useAgentUi.setState({ visibleThreadId: target.threadId, draft: null });
    else useAgentUi.setState({ visibleThreadId: null, draft: target.agentRef === undefined ? null : draftOf(target.agentRef) });
    useSmallChat.setState({ target, isQuick });
  });
}

/** Shows what Rust opened, and answers it once. */
export function showOpened({ target, at, pinned, asked, quick }: DeskChatOpen): void {
  said = '';
  inOneStep(() => {
    useSmallChat.setState({ at, isPinned: pinned, asked });
    // A page that was loaded again has the chat it showed.
    const agentRef = quick && target.kind === 'newChat' ? target.agentRef ?? quickAgent() : undefined;
    if (agentRef === undefined) show(target);
    else show(placeToAsk(agentRef), true);
  });
}

// ---- the quick question ----

/** Whom a chat can be begun with, in the order of the list. */
export const agentRows = (): Candidate[] => {
  const views = (useSmallChat.getState().state?.providers ?? []).map(viewOf);
  return newChatRows(listAgents().map((agent) => candidate(agent, views)), listThreads({ includeArchived: true }), Infinity).rows;
};

/** The agent the user chose for it, else the one they used last; none: the list to choose from. */
function quickAgent(): string | undefined {
  const ready = agentRows().filter((agent) => agent.ready);
  const chosen = localStorage.getItem(QUICK_AGENT);
  return (ready.find(({ agentRef }) => agentRef === chosen) ?? ready[0])?.agentRef;
}

/** The question goes into the main chat of the agent, or begins it: the agent knows what was said before, and the chats do not pile up. */
function placeToAsk(agentRef: string): DeskChatTarget {
  const main = mainOf(agentRef);
  return main ? { kind: 'thread', threadId: main.id } : { kind: 'newChat', agentRef };
}

/** Another agent gets the question; what is written already goes along. */
export async function askOther(agentRef: string): Promise<void> {
  localStorage.setItem(QUICK_AGENT, agentRef);
  const from = shownKey();
  if (from !== null) await whenAdded(from);
  // Closed or sent meanwhile.
  if (from !== shownKey()) return;
  inOneStep(() => {
    show(placeToAsk(agentRef), true);
    const to = shownKey();
    if (from === null || to === null || from === to || isEmptyContent(from)) return;
    const { text, attachments, quotes } = contentOf(from);
    changeContent(from, { text: '', attachments: [], quotes: undefined });
    changeContent(to, joinMessages({ text, attachments, ...(quotes?.length && { quotes }) }, contentOf(to)));
  });
}

const RESTS: readonly ThreadStatus[] = ['idle', 'error', 'stopped'];
/** Nothing runs in the chat and nobody is asked anything there; what is asked of the user would get the question as its answer. */
export const isAtRest = (thread: ChatThread): boolean => RESTS.includes(thread.status);

/** Only the field of the quick question is there: nothing was asked yet, and nothing in the chat has to be seen before. */
export function isAsking(): boolean {
  const { visibleThreadId, draft } = useAgentUi.getState();
  if (!useSmallChat.getState().isQuick) return false;
  const thread = visibleThreadId === null ? undefined : getThread(visibleThreadId);
  return visibleThreadId === null ? draft !== null : thread !== undefined && isAtRest(thread);
}

/** With the first message the whole chat is there, and it stays. */
export function noteAsked(): void {
  const key = shownKey();
  if (useSmallChat.getState().isQuick && key !== null && contentOf(key).sending) useSmallChat.setState({ isQuick: false });
}

/** The chat the user reads now: of one that is only a field nothing was read. */
export const readThread = (): string | null => (isAsking() ? null : useAgentUi.getState().visibleThreadId);

/** The first message of an empty chat. The model the user chose last comes from Rust, which has the settings. */
export function startSmall(draft: DraftThread, input: UserInput, onOpen: (threadId: string) => void): Promise<string> {
  const { agentRef, projectId } = draft;
  const provider = draft.provider ?? useSmallChat.getState().state?.agents.find((a) => a.agentRef === agentRef)?.provider ?? agentRef.slice(BUILTIN.length);
  const isShown = (): boolean => { const now = useAgentUi.getState().draft; return now !== null && draftKey(now) === draftKey(draft); };
  return startThread(draft, input, {
    choice: {},
    run: (call) => chatHost().withFirstSteps({ key: draftKey(draft), provider, place: { projectId, provider } }, call),
    onOpen(threadId) {
      if (isShown()) show({ kind: 'thread', threadId });
      onOpen(threadId);
    },
    onGone(threadId) {
      if (useAgentUi.getState().visibleThreadId === threadId) show({ kind: 'newChat', agentRef, projectId });
    },
  });
}

/** The key of the composer on the screen. */
export function shownKey(): string | null {
  const { visibleThreadId, draft } = useAgentUi.getState();
  return visibleThreadId ?? (draft && draftKey(draft));
}

// ---- what it says ----

let said = '';
/** Several values change for one reason: in between the page shows nothing that is true. */
let steps = 0;

function inOneStep(change: () => void): void {
  steps++;
  try {
    change();
  } finally {
    steps--;
  }
  sayNow();
}

/** Tells Rust what is on the screen and whether a click elsewhere may close the window. */
export function sayNow(): void {
  if (steps > 0) return;
  const { target, isPinned, asked, tall } = useSmallChat.getState();
  const key = shownKey();
  const isLow = isAsking();
  // Its window would grow and get low again.
  if (isLow && tall === null) return;
  const says: DeskChatSays = { shows: target, asked, pinned: isPinned, ...(isLow && { tall: tall! }), busy: key !== null && (!isEmptyContent(key) || useVoice.getState().dictation === key || useBegunCards.getState().keys.length > 0) };
  const text = JSON.stringify(says);
  if (text === said) return;
  said = text;
  void window.mc.desk.chatSays(says).catch(() => { said = ''; });
}

/** What was said of the window before holds no more: it closed, or opened again. */
export function sayAnew(): void {
  said = '';
  sayNow();
}

// ---- the main window ----

type Without<T> = T extends unknown ? Omit<T, 'unsent'> : never;
type Wanted = Without<DeskHandover>;

/** What is on its way to the main window, by composer: a second click means the same wish, also when it is on another button. */
const onTheWay = new Map<string, Promise<void>>();

/** Opens something in the main window, with what is written in the composer of `key`. `goes`: the user sent that already. */
export function toMain(what: Wanted, key: string | null = null, goes = false): Promise<void> {
  const id = key ?? what.kind;
  const running = onTheWay.get(id) ?? handOver(what, key, goes).finally(() => onTheWay.delete(id));
  onTheWay.set(id, running);
  return running;
}

const isSomething = ({ text, attachments, quotes = [] }: ComposerMessage): boolean => text !== '' || attachments.length > 0 || quotes.length > 0;

/** Of what is written here nothing is lost and nothing is there twice: it leaves the field at once, so what is added meanwhile
 *  stays, and is back in it when the main window does not take it. */
async function handOver(what: Wanted, key: string | null, goes: boolean): Promise<void> {
  if (key === null) return void await isTaken({ ...what } as DeskHandover);
  await whenAdded(key);
  const { text, attachments, quotes } = contentOf(key);
  const message: ComposerMessage = { text, attachments, ...(quotes?.length && { quotes }) };
  const answers = draftsOf(key);
  const hasAnswers = Object.keys(answers).length > 0;
  changeContent(key, { text: '', attachments: [], quotes: undefined, leaving: message });
  const unsent = isSomething(message) || hasAnswers
    ? { ...message, ...(goes && isSomething(message) && { goes }), ...(hasAnswers && { answers }) } : undefined;
  if (await isTaken({ ...what, ...(unsent && { unsent }) } as DeskHandover)) {
    changeContent(key, { leaving: undefined, failure: undefined });
    takeBackDrafts(answers);
  } else {
    changeContent(key, { leaving: undefined, ...joinMessages(message, contentOf(key)) });
    if (document.activeElement === document.body) focusComposer();
  }
  flushComposerDrafts();
}

async function isTaken(what: DeskHandover): Promise<boolean> {
  const isThere = await window.mc.desk.openInMain(what).catch(() => false);
  if (!isThere) toast(tr('Nie udało się otworzyć głównego okna.'), 'error');
  return isThere;
}

/** The chat or the empty chat of a composer, as the main window opens it. */
export function placeOf(key: string): { threadId: string } | { agentRef: string; projectId: string } {
  const { draft } = useAgentUi.getState();
  return draft && draftKey(draft) === key ? { agentRef: draft.agentRef, projectId: draft.projectId } : { threadId: key };
}

/** Opens the chat of a composer in the main window. */
export function openInMain(key: string, goes = false): Promise<void> {
  const place = placeOf(key);
  return toMain('threadId' in place ? { kind: 'thread', ...place } : { kind: 'draft', ...place }, key, goes);
}

/** Opens what is on the screen in the main window. */
export function openShownInMain(): void {
  const key = shownKey();
  if (key !== null) void openInMain(key);
}

/** The user sent a message that something has to be asked before: the main window asks and sends it. The composer first has it
 *  back, as after any message that did not go out. */
export async function sendInMain(key: string): Promise<void> {
  const place = placeOf(key);
  await whenContent(key, ({ sending, starting }) => !sending && !starting);
  await toMain('threadId' in place ? { kind: 'thread', ...place } : { kind: 'draft', ...place }, key, true);
}
