/**
 * What the lists of agents and chats show: who needs the user, which chats stand in the list, in what order, and what a row
 * says. The list, the Projects panel and every count read it from here. It is in the main bundle of the page: no React, no store.
 * Who needs the user is decided by one rule in two languages: `unimux_chat::attention` is the other one, and both pass
 * `test/golden/attention.jsonl`.
 */
import { RESUME_RESERVE_MS } from './limitReset';
import { owesTo } from './agentTalk';
import type { ChatThread } from './chat';
import { tellsDone } from './chatAlerts';
import type { FailKind } from './chatEvents';
import { parseAgentRef } from './catalog';
import { agentName, agentsOf, isGroupChat, type ConductorChannel } from './conductor';
import type { MessageKey, MessageParams } from './i18n';
import { foldText } from './noteTools';
import { wordOf, type AppState } from './stateMarks';
import type { CellStatus } from './status';
import { ATTENTION_KINDS, type WaitKind } from './waiting';

// ── who needs the user ───────────────────────────────────────────────────────

/** `needsYou` is the group on top; the others say in which state a row in its own place is. */
export type Section = 'needsYou' | 'working' | 'waiting' | 'unread' | 'done';

/** How the user sees it now. `shown`: a window with the focus has it open. `inGroup`: its row stood in the group. `overFor`: for how many ms it has needed nobody. */
export interface Seen { shown?: boolean; inGroup?: boolean; overFor?: number }

export interface Attention {
  /** Null: it stands in no list. */
  section: Section | null;
  counts: boolean;
}

/** What the rule needs to know of a thing: whether only the user can go on with it, and where its row stands otherwise. */
export interface Facts { needs: boolean; rest: Section | null; muted?: boolean }

/** A row stays in the group for so long after the answer: nothing hops away from under the pointer. */
export const STAYS_MS = 2000;

/** The codes of a cell that only a sign-in or a payment ends. */
const SIGN_IN_CODES: ReadonlySet<string> = new Set(['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold', 'billing_error', 'cloud_credential_error']);

export function placed({ needs, rest, muted = false }: Facts, { shown = false, inGroup = false, overFor }: Seen = {}): Attention {
  // One that is read stays where it is: it neither comes into the group nor counts.
  const stays = inGroup && (needs || (overFor !== undefined && overFor < STAYS_MS));
  return { section: needs && !shown || stays ? 'needsYou' : rest, counts: needs && !shown && !muted };
}

export type ThreadFacts = Pick<ChatThread, 'status'> & Partial<Pick<ChatThread, 'archived' | 'needsYou' | 'asks' | 'missed' | 'unread' | 'standstill' | 'unseenFailure' | 'resumeAt'>>;

export const isWorking = ({ status }: Pick<ChatThread, 'status'>): boolean => status === 'working' || status === 'starting' || status === 'resuming';
const isAsking = ({ needsYou, status, asks }: ThreadFacts): boolean => needsYou === true || status === 'needsYou' || asks !== undefined;
/** Only the user can clear it. */
const isBlocked = ({ unseenFailure }: ThreadFacts): boolean => unseenFailure === 'auth' || unseenFailure === 'version';

export function factsOfThread(t: ThreadFacts): Facts {
  if (t.archived) return { needs: false, rest: null };
  const stands = t.standstill === 'queue' || t.standstill === 'cut-off';
  const needs = isAsking(t) || !isWorking(t) && (t.missed !== undefined || isBlocked(t) || stands);
  if (isWorking(t) || t.status === 'needsYou') return { needs, rest: 'working' };
  // A limit passes by itself.
  if (t.standstill === 'limit' || t.unseenFailure === 'limit' || t.resumeAt !== undefined) return { needs, rest: 'waiting' };
  return { needs, rest: (t.unread ?? 0) > 0 || t.unseenFailure !== undefined ? 'unread' : 'done' };
}

export interface CellFacts {
  /** False for a shell or an SSH session: such a cell is in no list. */
  agent: boolean;
  status?: CellStatus;
  wait?: WaitKind;
  /** The code of a turn that ended with an error. */
  error?: string;
  /** The user looked at it since. */
  seen?: boolean;
  /** Prompts in its queue. */
  queued?: number;
  muted?: boolean;
}

export function factsOfCell({ agent, status, wait, error, seen = false, queued = 0, muted }: CellFacts): Facts {
  if (!agent) return { needs: false, rest: null };
  const asks = wait !== undefined && ATTENTION_KINDS.has(wait);
  // The queue of an agent that ended waits for nothing.
  const hasQueue = queued > 0 && status !== 'exited';
  // An error holds the queue until the user lets it go, also one they saw.
  const needs = asks || (wait === 'error' || wait === 'failed') && (hasQueue || !seen && error !== undefined && SIGN_IN_CODES.has(error));
  if (status === 'working' || asks) return { needs, rest: 'working', muted };
  if (wait === 'limit') return { needs, rest: 'waiting', muted };
  if (wait !== undefined && !seen) return { needs, rest: 'unread', muted };
  return { needs, rest: hasQueue ? 'waiting' : 'done', muted };
}

/** A run stands in the group only: its own place is its page. */
export const factsOfRun = ({ status }: { status: string }): Facts => ({ needs: status === 'waitingApproval', rest: null });

/** A workflow run that waits for a decision of the user. */
export interface WaitingRun {
  runId: string;
  workflowId: string;
  projectId: string;
  /** The name of the workflow. */
  title: string;
  question: string;
  /** Since when it waits. */
  at: number;
}

// ── the group ────────────────────────────────────────────────────────────────

export interface ListedCell { cellId: string; projectId: string; tabId: string; facts: CellFacts; at: number }

export const threadKey = (id: string): string => `thread:${id}`;
export const cellKey = (id: string): string => `cell:${id}`;
export const runKey = (id: string): string => `run:${id}`;
const CUT_OFF_ROW = 'cut-off';

export interface Place {
  /** Null while it needs the user, else since when it does not. */
  over: number | null;
  /** Where it stands: since when it waited, also once it was answered. */
  at: number;
  /** It is one of the chats in the row of those that were cut off. */
  isJoined?: boolean;
}
/** What stands in the group. */
export type Places = ReadonlyMap<string, Place>;

export type NeedRow =
  /**
   * A chat: its row, and the chat with the question, which may be one of a copy that its agent started, or of a member of its
   * group. `host` is null for a group whose lead has no chat.
   */
  | { kind: 'chat'; id: string; projectId: string; host: ChatThread | null; channel?: ConductorChannel; opens: ChatThread; at: number }
  | { kind: 'cell'; id: string; projectId: string; cell: ListedCell; at: number }
  | { kind: 'run'; id: string; projectId: string; run: WaitingRun; at: number }
  /** Several chats that the end of unimux cut off. `threads`: also those that just went on; `left`: those that still wait. */
  | { kind: 'cutOff'; id: string; threads: readonly ChatThread[]; left: readonly ChatThread[]; at: number };

export interface NeedsInput {
  threads: readonly ChatThread[];
  cells: readonly ListedCell[];
  runs: readonly WaitingRun[];
  channels: readonly ConductorChannel[];
  /** By the key of a chat or cell: a window with the focus has it open. */
  isShown: (key: string) => boolean;
  places: Places;
  now: number;
  /** The pointer or a key is in the list: nothing comes into the group and nothing leaves it. */
  isStill?: boolean;
}

type Counted = 'chats' | 'cells' | 'runs';

export interface NeedsGroup {
  /** The longest wait first. */
  rows: NeedRow[];
  /** The chats, cells and runs that need the user and that they do not look at; `counts` has them one by one. */
  count: number;
  counts: Readonly<Record<Counted, number>>;
  /** The same count of each project. */
  byProject: ReadonlyMap<string, number>;
  places: Places;
  /** When a row leaves that was answered; null when none is about to. */
  nextAt: number | null;
}

/** Since when a chat waits. While it does nothing else changes it. */
const waitsSince = (t: ChatThread): number => t.missed?.at ?? t.updatedAt;

/** The end of unimux cut it off, and nothing else is in the way. */
const isOnlyCutOff = (t: ChatThread): boolean => t.standstill === 'cut-off' && !isAsking(t) && !t.missed && !isBlocked(t);

type Channels = ReadonlyMap<string, ConductorChannel>;
type Threads = ReadonlyMap<string, ChatThread>;
const byId = <T extends { id: string }>(all: readonly T[]): ReadonlyMap<string, T> => new Map(all.map((one) => [one.id, one]));

const leadOf = (channel: ConductorChannel, threads: Iterable<ChatThread>): ChatThread | null =>
  [...threads].find((t) => isGroupChat(t, channel) && !t.archived) ?? null;

/** The group a chat belongs to. Whoever left it took their chats along. */
function channelOf(t: ChatThread, channels: Channels): ConductorChannel | undefined {
  const channel = t.channelId === undefined ? undefined : channels.get(t.channelId);
  return channel && agentsOf(channel).includes(t.agentRef) ? channel : undefined;
}

/**
 * The chat that started this one, when both are of the same agent: a copy of itself that the user never wrote to stands with it.
 * Every other chat stands with its own agent, whoever started it (`host_of` in `dock_model.rs` is the same rule).
 */
export function makerOf(t: ChatThread, getThread: (id: string) => ChatThread | undefined): ChatThread | undefined {
  const maker = t.userWrote ? undefined : getThread(t.spawn?.byThreadId ?? '');
  return maker?.agentRef === t.agentRef ? maker : undefined;
}

/** Where a chat stands in the lists: a member in its group, a copy of an agent with the chat that started it, any other by itself. */
function hostOf(thread: ChatThread, threads: Threads, channels: Channels): { host: ChatThread | null; channel?: ConductorChannel } {
  let host = thread;
  for (const seen = new Set([host.id]); ;) {
    const channel = channelOf(host, channels);
    if (channel) return { host: leadOf(channel, threads.values()), channel };
    const maker = makerOf(host, (id) => threads.get(id));
    if (!maker || maker.archived || seen.has(maker.id)) return { host };
    seen.add(maker.id);
    host = maker;
  }
}

const byPlace = (a: { id: string; place: Pick<Place, 'at'> }, b: { id: string; place: Pick<Place, 'at'> }): number => a.place.at - b.place.at || (a.id < b.id ? -1 : 1);

/** The group on top of the lists, over every project. `threads`: the archived ones may be among them. */
export function needsGroup({ threads, cells, runs, channels, isShown, places, now, isStill = false }: NeedsInput): NeedsGroup {
  const next = new Map<string, Place>();
  const counted = { chats: 0, cells: 0, runs: 0 };
  const byProject = new Map<string, number>();
  let nextAt: number | null = null;
  /** Its place in the group; null when it does not stand there. */
  function placeOf(kind: Counted, key: string, projectId: string, facts: Facts, since: number): Place | null {
    const before = places.get(key);
    const over = facts.needs || !before ? null : before.over ?? now;
    const { section, counts } = placed(facts, { shown: isShown(key), inGroup: before !== undefined, overFor: over === null ? undefined : now - over });
    if (counts) {
      counted[kind]++;
      byProject.set(projectId, (byProject.get(projectId) ?? 0) + 1);
    }
    if (isStill ? !before || facts.rest === null && !facts.needs : section !== 'needsYou') return null;
    const place = { over, at: before && (isStill || !facts.needs) ? before.at : since, isJoined: before?.isJoined };
    next.set(key, place);
    if (over !== null) nextAt = Math.min(nextAt ?? Infinity, over + STAYS_MS);
    return place;
  }

  const [threadsById, channelsById] = [byId(threads), byId(channels)];
  const waiting = threads.flatMap((thread) => {
    const place = placeOf('chats', threadKey(thread.id), thread.projectId, factsOfThread(thread), waitsSince(thread));
    return place ? [{ id: thread.id, thread, place }] : [];
  }).sort(byPlace);
  const isSeveral = waiting.filter(({ thread }) => isOnlyCutOff(thread)).length > 1;
  const rows = new Map<string, { id: string; row: NeedRow; place: Place }>();
  const joined: typeof waiting = [];
  for (const one of waiting) {
    const { thread, place } = one;
    const isCut = isOnlyCutOff(thread);
    // One that went on leaves with the row it stood in: it never gets a row of its own under the button.
    place.isJoined = place.isJoined ? isStill || isCut || place.over !== null : isCut && isSeveral && !isStill;
    if (place.isJoined) {
      joined.push(one);
      continue;
    }
    const { host, channel } = hostOf(thread, threadsById, channelsById);
    const id = channel ? channelKey(channel.id) : threadKey(host!.id);
    const known = rows.get(id);
    // Two copies that one chat started are one row, with the longer wait; one that was answered gives way to the other.
    if (known && (known.place.over === null || place.over !== null)) continue;
    rows.set(id, { id, row: { kind: 'chat', id, projectId: thread.projectId, host, channel, opens: thread, at: waitsSince(thread) }, place: { ...place, at: known?.place.at ?? place.at } });
  }
  if (joined.length > 0) {
    const all = joined.map(({ thread }) => thread);
    rows.set(CUT_OFF_ROW, { id: CUT_OFF_ROW, row: { kind: 'cutOff', id: CUT_OFF_ROW, threads: all, left: all.filter(isOnlyCutOff), at: waitsSince(all[0]) }, place: joined[0].place });
  }
  for (const cell of cells) {
    const id = cellKey(cell.cellId);
    const place = placeOf('cells', id, cell.projectId, factsOfCell(cell.facts), cell.at);
    if (place) rows.set(id, { id, row: { kind: 'cell', id, projectId: cell.projectId, cell, at: cell.at }, place });
  }
  for (const run of runs) {
    const id = runKey(run.runId);
    const place = placeOf('runs', id, run.projectId, factsOfRun({ status: 'waitingApproval' }), run.at);
    if (place) rows.set(id, { id, row: { kind: 'run', id, projectId: run.projectId, run, at: run.at }, place });
  }
  const count = counted.chats + counted.cells + counted.runs;
  return { rows: [...rows.values()].sort(byPlace).map(({ row }) => row), count, counts: counted, byProject, places: next, nextAt };
}

// ── who is in the list ───────────────────────────────────────────────────────

/** A chat of its agent like any other: the user began it or wrote in it, or another agent did. `maker`: see `makerOf`. */
const isOwn = (t: ChatThread, maker: ChatThread | undefined): boolean => t.userWrote === true || !t.automation && !t.channelId && !maker;

/** Whether a chat stands in the list by itself. One of a routine, a workflow or a group and a copy of an agent (`maker`) have a home elsewhere until the user writes in them; without that home they show what nobody else would tell. */
export function isListed(t: ChatThread, maker?: ChatThread): boolean {
  if (t.archived) return false;
  return isOwn(t, maker) || (!maker || maker.archived) && (factsOfThread(t).needs || t.unseenFailure !== undefined);
}

/**
 * How many answers in it the user has to read. In their own chats an answer that went back to an agent is not counted
 * (`count_answer` in Rust). What a program or another agent asked for is theirs to read, until the user writes
 * there too (`ChatThread::letters` in Rust), so finished chats of that kind do not pile up as unread.
 */
export const letters = (t: ChatThread): number => (tellsDone(t) ? t.unread : 0);
/** An answer to somebody else that the user has not seen: a dot, no number. */
export const isUnseen = (t: ChatThread): boolean => t.unread > 0 && letters(t) === 0;

/** When something was last said in it; what a program noted in it is no reason to move its row. */
export const saidAt = (t: ChatThread): number => t.lastMessage?.at ?? t.updatedAt;
const bySaid = (a: ChatThread, b: ChatThread): number => saidAt(b) - saidAt(a) || (a.id < b.id ? -1 : 1);

/** The most urgent first: what a row speaks for when it stands for several chats. */
function urgency(t: ChatThread): number {
  if (isAsking(t)) return 0;
  if (hasFailed(t)) return 1;
  if (isWorking(t)) return 2;
  if (t.missed || t.standstill || t.waitsForPlace) return 3;
  return letters(t) > 0 ? 4 : 5;
}
export const hasNews = (t: ChatThread): boolean => urgency(t) < 5;
export const byUrgency = (a: ChatThread, b: ChatThread): number => urgency(a) - urgency(b) || bySaid(a, b);
/** The one of them that has waited for the user the longest. */
const longestWait = (chats: readonly ChatThread[]): ChatThread | undefined =>
  chats.filter((t) => factsOfThread(t).needs).sort((a, b) => waitsSince(a) - waitsSince(b))[0];
const hasFailed = (t: ChatThread): boolean => t.unseenFailure !== undefined && t.unseenFailure !== 'limit';
/** The chat of the last words, when the user has not seen them: also an answer to somebody else, but not an old one under a newer chat. */
function lastWords(chats: readonly ChatThread[]): ChatThread | undefined {
  const [last] = [...chats].sort(bySaid);
  return last && last.unread > 0 ? last : undefined;
}

/** Whose line stands in a row of several chats: that of a wait, a failure or an answer nobody saw, else the last words. */
export function spokenFor(chats: readonly ChatThread[]): ChatThread | null {
  const urgent = longestWait(chats) ?? [...chats].sort(byUrgency)[0];
  return urgent && urgency(urgent) < 4 ? urgent : lastWords(chats) ?? urgent ?? null;
}

/** The answers a row of several chats tells of: the number of those to the user, else whether it speaks for one they have not seen. */
export function answersOf(chats: readonly ChatThread[]): { unread: number; isUnseen: boolean } {
  const unread = chats.reduce((sum, t) => sum + letters(t), 0);
  const speaker = spokenFor(chats);
  return { unread, isUnseen: unread === 0 && speaker !== null && isUnseen(speaker) };
}

/** The main chats of an agent: one for each project it was talked to in, the last said first. */
export const mainChats = (agentRef: string, threads: readonly ChatThread[]): ChatThread[] =>
  threads.filter((t) => t.isMain === true && !t.archived && t.agentRef === agentRef).sort(bySaid);

/** The main chat of an agent in one project; null while it has none there. */
export const mainChatIn = (agentRef: string, projectId: string, threads: readonly ChatThread[]): ChatThread | null =>
  mainChats(agentRef, threads).find((t) => t.projectId === projectId) ?? null;

/**
 * The chat a click on an agent opens, and the one its row speaks for: its main chat in its own project, else in the active one, else
 * in the one its file names (`homeProject`), else the main chat used last. Null: its main chat is still to begin. Whoever wants "the chat of an agent" asks here (`main_chat_of` in
 * `unimux_chat::mains` is the same rule).
 */
export function mainChatOf(agentRef: string, threads: readonly ChatThread[], activeProjectId: string | null, homeProject?: string): ChatThread | null {
  const mains = mainChats(agentRef, threads);
  const home = parseAgentRef(agentRef)?.projectId;
  if (home !== undefined) return mains.find((t) => t.projectId === home) ?? null;
  return mains.find((t) => t.projectId === activeProjectId) ?? mains.find((t) => t.projectId === homeProject) ?? mains[0] ?? null;
}

/** An agent as the list needs it (`AgentSummary`). */
export interface ListedAgent {
  agentRef: string;
  name: string;
  builtin: boolean;
  ready: boolean;
  scope?: 'unimux' | 'user' | 'project';
  broken?: boolean;
  gone?: boolean;
  /** The project its file says it works in. */
  homeProject?: string;
}

/** `main`: the chat the row speaks for and opens, also while it stands in the group on top. `chats`: those to list, the last said first. */
export interface AgentRow<A extends ListedAgent = ListedAgent> { kind: 'agent'; id: string; agent: A; main: ChatThread | null; chats: readonly ChatThread[]; at: number }

export type ListRow<A extends ListedAgent = ListedAgent> =
  | AgentRow<A>
  /** `chats`: those the group has together. `agents`: who is in it, the one that leads it first; one that is in several groups stands in the first. */
  | { kind: 'group'; id: string; channel: ConductorChannel; chats: readonly ChatThread[]; agents: readonly AgentRow<A>[]; at: number };

export const channelKey = (id: string): string => `channel:${id}`;

/** Every agent once, over all projects. */
export interface RowsInput<A extends ListedAgent> {
  /** Those with a file or a provider, and those that are gone with their chats or are still in a group. */
  agents: readonly A[];
  threads: readonly ChatThread[];
  channels: readonly ConductorChannel[];
  /** The rows of the group: what stands there does not stand below. */
  needs: readonly NeedRow[];
  /** The agent of the empty chat on the screen. */
  draftRef?: string | null;
  /** Its main chat is the one an agent of several projects shows. */
  activeProjectId?: string | null;
  /** The rows as they stood when the pointer came into the list: they keep their order. */
  order?: readonly string[] | null;
  /** The rows as the user put them (`listOrder`); without it the last said comes first. */
  placed?: readonly string[];
}

/** The chats that stand in the list by themselves. */
export function listedChats(threads: readonly ChatThread[], channels: readonly ConductorChannel[]): ChatThread[] {
  const [threadsById, channelsById] = [byId(threads), byId(channels)];
  return threads.filter((t) => {
    if (t.archived || channelOf(t, channelsById)) return false;
    return isListed(t, makerOf(t, (id) => threadsById.get(id)));
  }).sort(bySaid);
}

/** The chats that were put away, the last said first. */
export function archivedOf(threads: readonly ChatThread[]): ChatThread[] {
  const all = byId(threads);
  return threads.filter((t) => t.archived && isOwn(t, makerOf(t, (id) => all.get(id)))).sort(bySaid);
}
/** Those of one agent. */
export const archivedChats = (agentRef: string, threads: readonly ChatThread[]): ChatThread[] => archivedOf(threads.filter((t) => t.agentRef === agentRef));

/** The project a new chat with an agent works in: its own one, else the one its file names (`homeProject`), else the one the user last talked to it in, else the active one. Null when there is none. */
export function projectForChat(agentRef: string, threads: readonly ChatThread[], projects: readonly { id: string }[], activeProjectId: string | null, homeProject?: string): string | null {
  const isThere = (id: string | null | undefined): id is string => projects.some((p) => p.id === id);
  const home = parseAgentRef(agentRef)?.projectId;
  if (home !== undefined) return isThere(home) ? home : null;
  if (isThere(homeProject)) return homeProject;
  const [last] = threads.filter((t) => t.agentRef === agentRef && tellsDone(t) && !t.channelId && isThere(t.projectId)).sort(bySaid);
  return last?.projectId ?? (isThere(activeProjectId) ? activeProjectId : projects[0]?.id ?? null);
}

/** The rows as the user put them. One they never moved is new, so it comes first. */
export function inPlace<T extends { id: string }>(rows: readonly T[], placed: readonly string[]): T[] {
  const placeOf = new Map(placed.map((id, i) => [id, i]));
  return [...rows].sort((a, b) => (placeOf.get(a.id) ?? -1) - (placeOf.get(b.id) ?? -1));
}

/** The rows under a pointer: those of `order` keep their places, the others come after them. */
function inOrder<T extends { id: string }>(rows: readonly T[], order: readonly string[]): T[] {
  const placeOf = ({ id }: T): number => (order.includes(id) ? order.indexOf(id) : order.length);
  return [...rows].sort((a, b) => placeOf(a) - placeOf(b));
}

/** The chats with an answer nobody read, also those of its groups. `kept`: those shown since the tab was opened, in their order: they stay when they are read, and in their places while the list `isStill`. */
export function unreadChats(threads: readonly ChatThread[], channels: readonly ConductorChannel[], kept: ReadonlySet<string> = new Set(), isStill = false): ChatThread[] {
  const leads = channels.flatMap((channel) => leadOf(channel, threads) ?? []);
  const found = [...listedChats(threads, channels), ...leads].filter((t) => letters(t) > 0 || kept.has(t.id)).sort(bySaid);
  return isStill ? inOrder(found, [...kept]) : found;
}

/** The agents and the groups: as the user put them, else the last message first, and those without one follow by name. */
export function listRows<A extends ListedAgent>({ agents, threads, channels, needs, draftRef = null, activeProjectId = null, order = null, placed = [] }: RowsInput<A>): ListRow<A>[] {
  const above = new Set(needs.flatMap((row) => (row.kind === 'chat' && row.host && !row.channel ? [row.host.id] : row.kind === 'cutOff' ? row.threads.map((t) => t.id) : [])));
  const groupsAbove = new Set(needs.flatMap((row) => (row.kind === 'chat' && row.channel ? [row.channel.id] : [])));
  const all = listedChats(threads, channels);
  const channelsById = byId(channels);
  const rowOf = (agent: A, chats: readonly ChatThread[]): AgentRow<A> => {
    const main = mainChatOf(agent.agentRef, threads, activeProjectId, agent.homeProject);
    // A quiet thread moves no row: it does not show.
    const told = chats.filter((t) => t === main || hasNews(t));
    return { kind: 'agent', id: agent.agentRef, agent, main, chats, at: Math.max(0, ...(told.length > 0 ? told : chats).map(saidAt)) };
  };
  const chatsOf = (agent: A): ChatThread[] => all.filter((t) => t.agentRef === agent.agentRef);
  const grouped = new Set<string>();
  const rows: ListRow<A>[] = [];
  for (const channel of channels) {
    const chats = groupsAbove.has(channel.id) ? [] : threads.filter((t) => !t.archived && channelOf(t, channelsById) === channel).sort(bySaid);
    const inside = agentsOf(channel).flatMap((ref) => {
      const agent = grouped.has(ref) ? undefined : agents.find((a) => a.agentRef === ref);
      grouped.add(ref);
      return agent ? [rowOf(agent, chatsOf(agent).filter((t) => !above.has(t.id)))] : [];
    });
    rows.push({ kind: 'group', id: channelKey(channel.id), channel, chats, agents: inside, at: Math.max(chats[0] ? saidAt(chats[0]) : 0, ...inside.map((row) => row.at)) });
  }
  for (const agent of agents) {
    if (grouped.has(agent.agentRef)) continue;
    const own = chatsOf(agent);
    const chats = own.filter((t) => !above.has(t.id));
    const isOpen = agent.agentRef === draftRef;
    if (chats.length > 0 || isOpen || own.length === 0 && agent.scope === 'unimux') rows.push(rowOf(agent, chats));
  }
  const nameOf = (row: ListRow<A>): string => (row.kind === 'agent' ? row.agent.name : row.channel.name);
  rows.sort((a, b) => b.at - a.at || nameOf(a).localeCompare(nameOf(b)));
  const found = placed.length > 0 ? inPlace(rows, placed) : rows;
  return order === null ? found : inOrder(found, order);
}

/** Whether the list has no row of its own: nobody made an agent or a group yet, and no chat is open. The empty app offers to make one. */
export const isListEmpty = ({ agents, threads, channels }: Pick<RowsInput<ListedAgent>, 'agents' | 'threads' | 'channels'>): boolean =>
  channels.length === 0 && !agents.some((agent) => agent.scope === 'unimux') && listedChats(threads, channels).length === 0;

/** What a search finds: the agents and groups by name, file and job, and the chats by title and last message, also those that are put away. `chats` are those to list. */
export function searchRows<A extends ListedAgent & { job?: string }>(
  { agents, threads, channels, activeProjectId = null }: Pick<RowsInput<A>, 'agents' | 'threads' | 'channels' | 'activeProjectId'>, query: string,
): ListRow<A>[] {
  const wanted = foldText(query.trim());
  const matches = (text: string | undefined): boolean => text !== undefined && foldText(text).includes(wanted);
  const own = [...threads].sort((a, b) => Number(a.archived) - Number(b.archived) || bySaid(a, b));
  const rows = agents.flatMap((agent): ListRow<A>[] => {
    const mine = own.filter((t) => t.agentRef === agent.agentRef);
    const found = mine.filter((t) => matches(t.title) || matches(t.lastMessage?.text));
    if (found.length === 0 && ![agent.name, agent.job, agentName(agent.agentRef)].some(matches)) return [];
    const chats = found.length > 0 ? found : mine.slice(0, LAST_CHATS);
    return [{ kind: 'agent', id: agent.agentRef, agent, main: mainChatOf(agent.agentRef, threads, activeProjectId, agent.homeProject), chats, at: 0 }];
  });
  const channelsById = byId(channels);
  const groups = channels.filter((c) => matches(c.name)).map((channel): ListRow<A> => (
    { kind: 'group', id: channelKey(channel.id), channel, chats: own.filter((t) => !t.archived && channelOf(t, channelsById) === channel), agents: [], at: 0 }
  ));
  return [...rows, ...groups];
}

/** So many chats of an agent stand for all of them in a search that found the agent and none of its chats. */
const LAST_CHATS = 3;
/** So many threads with news stand under an agent; more would push the other agents out of sight. */
export const NEWS_THREADS = 5;

export interface SubThreads { shown: readonly ChatThread[]; quiet: readonly ChatThread[] }

/**
 * The threads under an agent: those that work, wait or have something unread, and the one on the screen. The others are `quiet`,
 * behind one row. `before`: the rows as they stood when the pointer came into the list; they stay, and a new thread comes last.
 */
export function threadsUnder(threads: readonly ChatThread[], visibleId: string | null, before: SubThreads | null = null): SubThreads {
  if (before) {
    const still = (rows: readonly ChatThread[]): ChatThread[] => rows.flatMap(({ id }) => threads.find((t) => t.id === id) ?? []);
    const known = new Set([...before.shown, ...before.quiet].map((t) => t.id));
    return { shown: [...still(before.shown), ...threads.filter((t) => !known.has(t.id))], quiet: still(before.quiet) };
  }
  const news = threads.filter(hasNews).sort(byUrgency).slice(0, NEWS_THREADS);
  const shown = [...news, ...threads.filter((t) => t.id === visibleId && !news.includes(t))];
  return { shown, quiet: threads.filter((t) => !shown.includes(t)) };
}

/** At most so many agents stand in the menu of a new chat. */
export const MAX_NEW_CHATS = 8;

/** Whom a new chat can be with: the agents the user has, then the providers alone (`builtin`); of each the last used first, then the others that can start (`ready`), last those that need a sign-in. */
export function newChatRows<A extends ListedAgent>(agents: readonly A[], threads: readonly ChatThread[], max = MAX_NEW_CHATS): { rows: A[]; hasMore: boolean } {
  const usedAt = (agent: A): number => Math.max(0, ...threads.filter((t) => t.agentRef === agent.agentRef && tellsDone(t)).map(saidAt));
  const used = new Map(agents.map((agent) => [agent, usedAt(agent)]));
  const usable = agents.filter((agent) => !agent.broken && !agent.gone)
    .sort((a, b) => Number(a.builtin) - Number(b.builtin) || Number(b.ready) - Number(a.ready) || used.get(b)! - used.get(a)!);
  return { rows: usable.slice(0, max), hasMore: usable.length > max };
}

// ── what a row says ──────────────────────────────────────────────────────────

const FAIL_TEXTS: Record<FailKind, MessageKey> = {
  'process-exited': 'Agent niespodziewanie się zamknął',
  limit: 'Osiągnięto limit użycia',
  auth: 'Wymagane logowanie u dostawcy',
  version: 'Ta wersja dostawcy nie działa w trybie Agent',
  protocol: 'Błąd dostawcy',
  provider: 'Błąd dostawcy',
};

/** Why a turn failed; a kind of a newer version reads as a plain provider error. */
export const failText = (kind: FailKind): MessageKey => FAIL_TEXTS[kind] ?? FAIL_TEXTS.provider;

/** The second line of a row, as a text of the app or as words that were said; `isMine`: the user said them. */
export type ListLine = { state: AppState; tone?: 'attention' | 'danger'; isMine?: true } & ({ key: MessageKey; params?: MessageParams } | { text: string });

/** `question`: what its agent asks in a dialog of the window. `helpers`: how many of the agents it started work now. `timeOf` puts a time in words. */
export interface LineContext { question?: string; helpers?: number; timeOf: (at: number) => string }

/** What a chat says in one line, the first that is true; null before the first message. */
export function lineOf(t: ChatThread, { question, helpers = 0, timeOf }: LineContext): ListLine | null {
  const word = (state: AppState, about?: { what?: string; time?: string }) => ({ state, ...wordOf(state, about)! });
  if (question) return { state: 'question', tone: 'attention', text: question };
  if (isAsking(t)) {
    const kind = t.asks?.kind ?? 'question';
    const text = t.asks?.text || undefined;
    // Only the words tell a command that waits for a yes from one that was run.
    return { tone: 'attention', ...(kind === 'question' && text ? { state: kind, text } : word(kind, { what: text })) };
  }
  if (isWorking(t)) return helpers > 0 ? helpersLine(helpers) : word('working');
  if (t.waitsForPlace) return { state: 'rest', key: 'Czeka na wolne miejsce' };
  if (t.missed) return { tone: 'attention', ...word('missed', { what: t.missed.text || undefined }) };
  if (t.unseenFailure && hasFailed(t)) return { state: 'failed', tone: 'danger', key: failText(t.unseenFailure) };
  if (t.standstill === 'limit' || t.unseenFailure === 'limit' || t.resumeAt !== undefined) return word('limit', { time: t.resumeAt === undefined ? undefined : timeOf(t.resumeAt - RESUME_RESERVE_MS) });
  if (t.standstill === 'cut-off') return { tone: 'attention', ...word('cutOff') };
  if (t.standstill === 'queue') return { state: 'cutOff', tone: 'attention', key: 'Kolejka czeka na Ciebie' };
  if (helpers > 0) return helpersLine(helpers);
  if (!t.lastMessage) return null;
  const { from, text, kind } = t.lastMessage;
  const state = t.unread > 0 ? 'done' : 'rest';
  if (!text && kind) return { state, key: kind === 'picture' ? 'Obraz' : 'Plik' };
  return { state, text, ...(from === 'user' && { isMine: true as const }) };
}

const helpersLine = (count: number): ListLine => ({ state: 'working', ...(count === 1 ? { key: 'Pracuje z 1 agentem' } : { key: 'Pracuje z {n} agentami', params: { n: count } }) });

/** How many of the agents a chat started or wrote to work for it now. */
export const workingHelpers = (threadId: string, threads: readonly ChatThread[]): number =>
  threads.filter((t) => (t.spawn?.byThreadId === threadId || owesTo(t, threadId)) && !t.archived && (isWorking(t) || t.status === 'needsYou')).length;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** How many days ago by the calendar; 0 is today. */
const daysSince = (at: number, now: number): number => Math.max(0, Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / DAY));

/** When something was said, short: "teraz", "5 min", "12:40", "wczoraj", "pon.", "12 gru". */
export function timeLabel(at: number, now: number, language: string, tr: (key: MessageKey, params?: MessageParams) => string): string {
  const minutes = Math.floor(Math.max(0, now - at) / MINUTE);
  if (minutes < 1) return tr('teraz');
  if (minutes < 60) return tr('{n} min', { n: minutes });
  const date = new Date(at);
  const days = daysSince(at, now);
  if (days === 0) return date.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });
  if (days === 1) return new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(-1, 'day');
  if (days < 7) return date.toLocaleDateString(language, { weekday: 'short' });
  return date.toLocaleDateString(language, { day: 'numeric', month: 'short', ...(date.getFullYear() !== new Date(now).getFullYear() && { year: 'numeric' }) });
}

/** The same as a screen reader says it: "2 minuty temu". */
export function timeWords(at: number, now: number, language: string, tr: (key: MessageKey) => string): string {
  const minutes = Math.floor(Math.max(0, now - at) / MINUTE);
  if (minutes < 1) return tr('teraz');
  const ago = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
  if (minutes < 60) return ago.format(-minutes, 'minute');
  const days = daysSince(at, now);
  return days === 0 ? ago.format(-Math.floor(minutes / 60), 'hour') : ago.format(-days, 'day');
}
