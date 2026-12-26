/** The agents of Agent mode and what their threads say about them: the list on the left, the tabs and the chat read it from here. */
import { create } from 'zustand';
import { builtInFace, type FaceId, type FaceMood } from '../../../shared/agentFaces';
import { parseAgentRef } from '../../../shared/catalog';
import type { ChatThread, PermissionLevel } from '../../../shared/chat';
import { agentName } from '../../../shared/conductor';
import { foldText } from '../../../shared/noteTools';
import { providerDisplayName, type ProviderId, type ProviderNameSource, type ProviderView } from '../../../shared/providers';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import { FACE_COLORS } from '../theme/tokens';
import { faceColor, faceOf } from './agentFace';

export interface AgentSummary {
  /** `builtin:<provider>`, or the reference of an agent the user defined. */
  agentRef: string;
  name: string;
  provider: ProviderId;
  /** The colour of its face. */
  color: string;
  face: FaceId;
  /** What it does, of an own agent; a built-in one does anything (`useAgentJob`). */
  job?: string;
  /** First tasks its file offers. */
  starters?: readonly string[];
  builtin: boolean;
  /** Its provider can run in Agent mode now. */
  ready: boolean;
  /** Where the file of an own agent is; Claude Code reads the ones of a project and of the user too. */
  scope?: 'unimux' | 'user' | 'project';
  /** What its file says about them, `null`: nothing. Absent while the file was not read, and of a built-in agent. */
  model?: string | null;
  effort?: string | null;
  /** The level its file gives it; without one the settings say. */
  permission?: PermissionLevel;
  /** The file cannot be read or has a name no agent can have: nothing starts from it. */
  broken?: boolean;
  /** It is in no list: its file is gone, or its provider is off. Its threads can still be read. */
  gone?: boolean;
  /** Nobody read yet whether it can work, or whether it is still there: the lists have only the active project, and CLI mode reads none. */
  unknown?: boolean;
}

export const BUILTIN = 'builtin:';

export { agentRefSlug } from '../../../shared/catalog';
/** Of an own agent the name of its file, of a built-in one its provider. */
export { agentName as agentFileName } from '../../../shared/conductor';

function builtinFace(provider: ProviderId): Pick<AgentSummary, 'face' | 'color'> {
  const { face, tint } = builtInFace(provider);
  return { face, color: FACE_COLORS[tint - 1] };
}

export function builtinAgents(views: readonly ProviderView[]): AgentSummary[] {
  return PROVIDER_REGISTRY.flatMap(({ id, agentTransport }) => {
    const view = views.find((v) => v.id === id);
    if (!agentTransport || !view?.enabled) return [];
    return [{ agentRef: BUILTIN + id, name: view.displayName, provider: id, ...builtinFace(id), builtin: true, ready: view.agentReady }];
  });
}

interface Directory {
  /** `null` until the providers were read. */
  builtin: readonly AgentSummary[] | null;
  catalog: readonly AgentSummary[];
  /** The files of the active project were read too. */
  isCatalogRead: boolean;
  /** Every agent: the built-in ones, then the user's by name. */
  all: AgentSummary[];
  /** What the files read so far say, by reference; also of agents of other projects and of those that are gone. */
  looks: Readonly<Record<string, AgentLook>>;
  newAgent: (() => void) | null;
}

type AgentLook = Pick<AgentSummary, 'name' | 'face' | 'color'>;

export const useDirectory = create<Directory>(() => ({ builtin: null, catalog: [], isCatalogRead: false, all: [], looks: {}, newAgent: null }));

function change(part: Partial<Pick<Directory, 'builtin' | 'catalog' | 'isCatalogRead'>>): void {
  useDirectory.setState((d) => {
    const { builtin, catalog, isCatalogRead } = { ...d, ...part };
    // Without the providers no own agent is known to be ready, and none to be asleep.
    const own = builtin === null ? catalog.map((agent) => ({ ...agent, unknown: true })) : [...catalog];
    return { builtin, catalog, isCatalogRead, all: [...(builtin ?? []), ...own.sort((a, b) => a.name.localeCompare(b.name))] };
  });
}

/** The providers as last read. */
export const setProviderViews = (views: readonly ProviderView[]): void => change({ builtin: builtinAgents(views) });

/** The agents the user defined; without `isRead` more of them may come. */
export const setCatalogAgents = (entries: AgentSummary[], isRead = true): void => {
  change({ catalog: entries, isCatalogRead: isRead });
  rememberLooks(entries);
};

/** Keeps the faces and names of agents whose files were read. */
export function rememberLooks(agents: readonly AgentSummary[]): void {
  if (agents.length === 0) return;
  useDirectory.setState(({ looks }) => ({ looks: { ...looks, ...Object.fromEntries(agents.map(({ agentRef, name, face, color }) => [agentRef, { name, face, color }])) } }));
}

/** What "+ Nowy agent" does; without it the list has no such button. */
export const setNewAgentHandler = (fn: (() => void) | null): void => useDirectory.setState({ newAgent: fn });

export const useAgentDirectory = (): AgentSummary[] => useDirectory((d) => d.all);
export const findAgent = (agentRef: string): AgentSummary | undefined => useDirectory.getState().all.find((a) => a.agentRef === agentRef);
/** The name of an agent, also of one that is gone and in CLI mode, which does not read the list. */
export const nameOfAgent = (agentRef: string): string =>
  findAgent(agentRef)?.name ?? PROVIDER_REGISTRY.find((p) => BUILTIN + p.id === agentRef)?.displayName ?? agentName(agentRef);
/** Every agent and whether the providers were read, outside React. */
export const listAgents = (): readonly AgentSummary[] => useDirectory.getState().all;
export const isDirectoryRead = (): boolean => useDirectory.getState().builtin !== null;
export const useIsDirectoryRead = (): boolean => useDirectory((d) => d.builtin !== null);
/** Whether an agent that is not in the list is gone, not only on its way. */
export const useIsListComplete = (): boolean => useDirectory((d) => d.builtin !== null && d.isCatalogRead);
export const useNewAgentHandler = (): (() => void) | null => useDirectory((d) => d.newAgent);

/** What is known of an agent that is in no list, by its reference and the provider of its thread. */
export function goneAgent(agentRef: string, provider: ProviderId | undefined, settings: ProviderNameSource): AgentSummary {
  const builtin = agentRef.startsWith(BUILTIN);
  const id = provider ?? agentRef.slice(agentRef.indexOf(':') + 1);
  const fileName = agentName(agentRef);
  const { face, color } = builtin ? builtinFace(id) : useDirectory.getState().looks[agentRef] ?? { face: faceOf(null, fileName, ''), color: faceColor(null, null, fileName) };
  return { agentRef, name: builtin ? providerDisplayName(id, settings) : fileName, provider: id, face, color, builtin, ready: false, gone: true };
}

/** An agent that is not in the list: gone only when the list would have it, else its file or its provider was not read yet. */
export function unlistedAgent(agentRef: string, provider: ProviderId | undefined, settings: ProviderNameSource, activeProjectId: string | null): AgentSummary {
  const { builtin, isCatalogRead, looks } = useDirectory.getState();
  const agent = goneAgent(agentRef, provider, settings);
  const { projectId = activeProjectId } = parseAgentRef(agentRef) ?? {};
  if (builtin !== null && isCatalogRead && projectId === activeProjectId) return agent;
  return { ...agent, name: looks[agentRef]?.name ?? agent.name, gone: false, unknown: true };
}

/** The agents of `threads` that are not among `agents`, by name. */
export function goneAgents(threads: readonly ChatThread[], agents: readonly AgentSummary[], settings: ProviderNameSource): AgentSummary[] {
  const known = new Set(agents.map((a) => a.agentRef));
  const lost = new Map(threads.filter((t) => !known.has(t.agentRef)).map((t) => [t.agentRef, goneAgent(t.agentRef, t.provider, settings)]));
  return [...lost.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** `cutOff`: the end of unimux cut its work off, and it waits for "Kontynuuj". `limit` passes by itself. */
export type AgentStatus = 'needsYou' | 'working' | 'error' | 'cutOff' | 'limit' | 'idle';

function threadStatus(t: ChatThread): AgentStatus {
  if (t.needsYou || t.status === 'needsYou') return 'needsYou';
  if (t.status === 'working' || t.status === 'starting' || t.status === 'resuming') return 'working';
  const failure = t.unseenFailure ?? (t.status === 'error' ? t.failure ?? 'provider' : undefined);
  if (failure) return failure === 'limit' ? 'limit' : 'error';
  return t.standstill === 'cut-off' ? 'cutOff' : t.standstill === 'limit' ? 'limit' : 'idle';
}

const URGENCY: readonly AgentStatus[] = ['needsYou', 'working', 'error', 'cutOff', 'limit'];

/** The most urgent state among the threads. */
export function agentStatus(threads: readonly ChatThread[]): AgentStatus {
  const states = new Set(threads.map(threadStatus));
  return URGENCY.find((status) => states.has(status)) ?? 'idle';
}

const MOODS: Readonly<Record<Exclude<AgentStatus, 'idle'>, FaceMood>> = { needsYou: 'waiting', working: 'working', error: 'worried', cutOff: 'waiting', limit: 'asleep' };

/**
 * The mood of an agent's face, from the threads it is shown for. Nothing else in the window decides one. A place that knows more
 * of a thread than the index gives the `status` it shows, so that the face and the mark beside it say the same.
 */
export function moodOf(
  threads: readonly ChatThread[], { ready, gone, broken, unknown }: Pick<AgentSummary, 'ready' | 'gone' | 'broken' | 'unknown'>, status: AgentStatus = agentStatus(threads),
): FaceMood {
  if (status === 'needsYou' || status === 'working') return MOODS[status];
  if (gone || broken || (!ready && !unknown)) return 'asleep';
  if (status !== 'idle') return MOODS[status];
  return threads.some((t) => t.unread > 0) ? 'done' : 'idle';
}

export interface ThreadGroups {
  /** The oldest thread the agent did not open from another one. */
  main: ChatThread | null;
  /** The newest first. */
  side: ChatThread[];
  archived: ChatThread[];
}

export function threadGroups(threads: readonly ChatThread[], agentRef: string, projectId: string): ThreadGroups {
  const own = threads.filter((t) => t.agentRef === agentRef && t.projectId === projectId).sort((a, b) => b.createdAt - a.createdAt);
  const open = own.filter((t) => !t.archived);
  const main = open.filter((t) => !t.parentThreadId).at(-1) ?? null;
  return { main, side: open.filter((t) => t !== main), archived: own.filter((t) => t.archived) };
}

export interface AgentThreads extends ThreadGroups {
  agent: AgentSummary;
}

/** The agents whose name, file name or job holds `query`, with all their threads, and those with such thread titles, with only these threads. */
export function searchAgents(rows: readonly AgentThreads[], query: string): readonly AgentThreads[] {
  const wanted = foldText(query.trim());
  if (!wanted) return rows;
  const matches = (text: string) => foldText(text).includes(wanted);
  return rows.flatMap((row) => {
    const { name, job = '', agentRef } = row.agent;
    if ([name, job, agentName(agentRef)].some(matches)) return [row];
    const main = row.main && matches(row.main.title) ? row.main : null;
    const side = row.side.filter((t) => matches(t.title));
    const archived = row.archived.filter((t) => matches(t.title));
    return main || side.length > 0 || archived.length > 0 ? [{ ...row, main, side, archived }] : [];
  });
}

const MAX_TABS = 20;

/** Adds a tab at the end; past the limit the one left longest ago (`shown`: the last one first) goes, never the `active` one. */
export function openThreadTab(open: readonly string[], id: string, active: string | null, shown: readonly string[] = []): string[] {
  if (open.includes(id)) return [...open];
  if (open.length < MAX_TABS) return [...open, id];
  const others = open.filter((t) => t !== active);
  const oldest = others.find((t) => !shown.includes(t)) ?? [...shown].reverse().find((t) => others.includes(t));
  return [...open.filter((t) => t !== oldest), id];
}

export function closeThreadTab(open: readonly string[], id: string): string[] {
  return open.filter((t) => t !== id);
}
