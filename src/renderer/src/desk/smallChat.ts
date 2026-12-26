/** What the small chat shows and what it says of itself. The conversation is the one of the main window; what the app knows
 *  beyond it comes cut down from Rust (`desk:chatState`), and nothing here is written back into the state of the app. */
import { create } from 'zustand';
import { parseAgentRef } from '../../../shared/catalog';
import { agentModeSettingsOf, type UserInput } from '../../../shared/chat';
import { saidAt } from '../../../shared/chatList';
import { agentName } from '../../../shared/conductor';
import type { DeskAgent, DeskChatState, DeskChatTarget, DeskHandover, DeskProvider, DeskUnsent } from '../../../shared/desk';
import type { ProviderView } from '../../../shared/providers';
import { BUILTIN, setCatalogAgents, setProviderViews, type AgentSummary } from '../agent/agentDirectory';
import { faceColor, faceOf, jobOf, startersOf } from '../agent/agentFace';
import { useAgentUi } from '../agent/chatUi';
import { chatHost } from '../agent/chatHost';
import { changeContent, contentOf, draftKey, isEmptyContent, whenAdded, type DraftThread } from '../agent/composerContent';
import { flushComposerDrafts } from '../agent/composerDrafts';
import { startThread } from '../agent/draftStart';
import { noteProviderViews } from '../agent/providerReady';
import { getThread, listThreads } from '../agent/threadIndex';
import { applyAppearance } from '../appearance';
import { hexColor } from '../catalog/agentForm';
import { tr } from '../i18n';
import { toast, useStore } from '../store';

interface SmallChat {
  state: DeskChatState | null;
  target: DeskChatTarget | null;
  isPinned: boolean;
}

export const useSmallChat = create<SmallChat>(() => ({ state: null, target: null, isPinned: false }));

export const setPinned = (isPinned: boolean): void => useSmallChat.setState({ isPinned });

// ---- what the app knows ----

function agentOf(agent: DeskAgent, providers: readonly DeskProvider[]): AgentSummary {
  const { agentRef, name, provider, description, starters, title, icon, color, claudeColor, broken } = agent;
  const fileName = agentName(agentRef);
  return {
    agentRef, name, provider, builtin: false, broken,
    color: faceColor(hexColor(color), claudeColor, fileName),
    face: faceOf(icon, fileName, description),
    job: jobOf(title, description),
    starters: startersOf(starters),
    ready: providers.some((p) => p.id === provider && p.agentReady),
  };
}

const viewOf = ({ name, version, ...rest }: DeskProvider): ProviderView =>
  ({ ...rest, displayName: name, version: version ?? undefined, enabled: true, installMethods: [], runningSessions: 0 });

/** Gives the parts of the chat what they ask the state of the app for. */
export function takeState(state: DeskChatState): void {
  const { language, appearance, projects, activeProjectId, agents, providers, sendKey, turnSteps } = state;
  const { s } = useStore.getState();
  useStore.setState({
    ready: true,
    s: {
      ...s,
      activeProjectId,
      projects: projects.map(({ id, name }) => ({ id, name, path: '', color: '', tabs: [], archive: [], activeTabId: null })),
      settings: {
        ...s.settings, language, appearance,
        agentMode: { ...agentModeSettingsOf({}), sendKey, turnSteps },
        customProviders: providers.filter(({ id }) => id.startsWith('custom-')).map(({ id, name }) => ({ id: id as `custom-${string}`, name, command: '', args: [], env: [], mode: 'acp' })),
        endpoints: providers.filter(({ id }) => id.startsWith('endpoint-')).map(({ id, name }) => ({ id: id as `endpoint-${string}`, name, baseUrl: '', api: 'openai', model: '', runsIn: 'opencode', secretEnv: [] })),
      },
    },
  });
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

/** Where an empty chat with an agent works: its own project, else the one the user talked to it in last, else the active one. */
export function projectFor(agentRef: string, wanted: string | null | undefined): string | null {
  const { projects = [], activeProjectId = null } = useSmallChat.getState().state ?? {};
  const own = parseAgentRef(agentRef)?.projectId;
  const last = [...listThreads({ agentRef, includeArchived: true })].sort((a, b) => saidAt(b) - saidAt(a)).map((t) => t.projectId);
  return [wanted, own, ...last, activeProjectId, projects[0]?.id].find((id) => projects.some((p) => p.id === id)) ?? null;
}

export function show(target: DeskChatTarget): void {
  const draftOf = (agentRef: string): DraftThread | null => {
    const projectId = projectFor(agentRef, target.kind === 'newChat' ? target.projectId : null);
    return projectId === null ? null : { agentRef, projectId, model: null, permission: null };
  };
  if (target.kind === 'thread') useAgentUi.setState({ visibleThreadId: target.threadId, draft: null });
  else useAgentUi.setState({ visibleThreadId: null, draft: target.agentRef === undefined ? null : draftOf(target.agentRef) });
  useSmallChat.setState({ target });
}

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

/** Something written in the fields of the cards, which are no composer. */
const isCardWritten = (): boolean => [...document.querySelectorAll<HTMLInputElement>('.chat-pending :is(textarea, input:not([type="radio"], [type="checkbox"]))')].some(({ value }) => value.trim() !== '');

let said = '';

/** Tells Rust what is on the screen and whether a click elsewhere may close the window. */
export function sayNow(): void {
  const { target, isPinned } = useSmallChat.getState();
  const key = shownKey();
  const says = { shows: target, pinned: isPinned, busy: key !== null && (!isEmptyContent(key) || isCardWritten()) };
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

/** Of what is written here nothing is lost on the way: it goes along, and leaves this window only once the other one has it. */
export async function toMain(what: Without<DeskHandover>, key: string | null = null): Promise<void> {
  let unsent: DeskUnsent | undefined;
  if (key !== null) {
    await whenAdded(key);
    const { text, attachments, quotes } = contentOf(key);
    if (text || attachments.length > 0 || quotes?.length) unsent = { text, attachments: [...attachments], ...(quotes && { quotes: [...quotes] }) };
  }
  const isTaken = await window.mc.desk.openInMain({ ...what, ...(unsent && { unsent }) } as DeskHandover).catch(() => false);
  if (!isTaken) return toast(tr('Nie udało się otworzyć głównego okna.'), 'error');
  if (key === null) return;
  if (unsent && contentOf(key).text === unsent.text) changeContent(key, { text: '', attachments: [], quotes: undefined });
  changeContent(key, { failure: undefined });
  flushComposerDrafts();
}

/** The chat or the empty chat of a composer, as the main window opens it. */
export function placeOf(key: string): { threadId: string } | { agentRef: string; projectId: string } {
  const { draft } = useAgentUi.getState();
  return draft && draftKey(draft) === key ? { agentRef: draft.agentRef, projectId: draft.projectId } : { threadId: key };
}

/** Opens what is on the screen in the main window. */
export function openShownInMain(): void {
  const key = shownKey();
  if (key === null) return;
  const place = placeOf(key);
  void toMain('threadId' in place ? { kind: 'thread', ...place } : { kind: 'draft', ...place }, key);
}

/** The agent of the chat on the screen. */
export function shownAgentRef(): string | null {
  const { visibleThreadId, draft } = useAgentUi.getState();
  return visibleThreadId ? getThread(visibleThreadId)?.agentRef ?? null : draft?.agentRef ?? null;
}
