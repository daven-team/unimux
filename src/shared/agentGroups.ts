/**
 * What the user does with the rows of the list of agents: puts them in order and into groups, with the pointer or with the keys.
 * Every function says what is to be saved; nothing is saved here. A row goes by its id in the list: the `agentRef` of an agent,
 * `channelKey` of a group.
 */
import { parseAgentRef } from './catalog';
import { MAX_LIST_ROWS } from './chat';
import { channelKey, type ListRow } from './chatList';
import { agentsOf, CHANNEL_LIMITS, type ConductorChannel } from './conductor';
import type { MessageKey, MessageParams } from './i18n';

/** Where a row goes: next to another one (beside an agent of a group: into that group), onto it, or to the end of the list. */
export type RowTarget = { kind: 'before' | 'after' | 'into'; id: string } | { kind: 'end' };

export interface GroupChange {
  /** Those that got an agent come first: nothing is lost when a later one cannot be saved. */
  save: ConductorChannel[];
  /** Groups nobody is in any more, or one agent without a chat. */
  remove: ConductorChannel[];
  /** The new order of the rows; null when it stays as it is. */
  order: string[] | null;
  /** The group that was made. */
  made?: ConductorChannel;
}
export interface GroupRefusal { refused: MessageKey; params?: MessageParams }
export type GroupResult = GroupChange | GroupRefusal;

export interface GroupInput {
  /** The rows of the list as they stand. */
  rows: readonly ListRow[];
  channels: readonly ConductorChannel[];
  /** The order the user gave them before; empty: none yet. */
  placed: readonly string[];
  canLead: (agentRef: string) => boolean;
  /** Something was said in a chat of the group. */
  hasChat: (channel: ConductorChannel) => boolean;
  /** What a new group is made with: its id, its name and the project its chat works in. */
  begin: (agentRefs: readonly string[]) => Pick<ConductorChannel, 'id' | 'name' | 'projectId'>;
}

/** The lead and the members. */
export const MAX_IN_GROUP = CHANNEL_LIMITS.members[1] + 1;
export const NO_LEAD: GroupRefusal = { refused: 'Dodaj agenta, który może prowadzić grupę' };

export const isRefused = (result: GroupResult): result is GroupRefusal => 'refused' in result;
export const homeOf = (agentRef: string): string | undefined => parseAgentRef(agentRef)?.projectId;

/** The order of all rows, those that do not stand in the list now in their places: a new one comes first, as `inPlace` shows it. */
function fullOrder({ rows, placed }: GroupInput): string[] {
  const known = new Set(placed);
  return [...rows.map((row) => row.id).filter((id) => !known.has(id)), ...placed];
}

/** `id` next to `beside`; at the end without one. */
function putBeside(ids: readonly string[], id: string, beside: string | null, isAfter: boolean): string[] {
  const rest = ids.filter((other) => other !== id);
  const at = beside === null ? -1 : rest.indexOf(beside);
  if (at < 0) return [...rest, id].slice(-MAX_LIST_ROWS);
  return [...rest.slice(0, at + (isAfter ? 1 : 0)), id, ...rest.slice(at + (isAfter ? 1 : 0))].slice(0, MAX_LIST_ROWS);
}

/** The order once these groups are gone: whoever is left of them stands in their place. */
const withoutGroups = (order: readonly string[], gone: readonly ConductorChannel[], leaver?: string): string[] => order.flatMap((id) => {
  const group = gone.find((channel) => channelKey(channel.id) === id);
  return group ? agentsOf(group).filter((ref) => ref !== leaver && !order.includes(ref)) : [id];
});

/** The group without an agent. The next one that can leads it when the lead goes. */
function without(channel: ConductorChannel, agentRef: string, input: GroupInput): ConductorChannel | 'over' | null {
  const left = agentsOf(channel).filter((ref) => ref !== agentRef);
  if (left.length === 0 || left.length === 1 && !input.hasChat(channel)) return 'over';
  const lead = agentRef === channel.leadAgentRef ? left.find(input.canLead) : channel.leadAgentRef;
  return lead === undefined ? null : { ...channel, leadAgentRef: lead, memberAgentRefs: left.filter((ref) => ref !== lead) };
}

/** Takes an agent out of every group but `kept`: an agent stands in one place. */
function leaving(agentRef: string, input: GroupInput, kept?: string): Pick<GroupChange, 'save' | 'remove'> | GroupRefusal {
  const save: ConductorChannel[] = [];
  const remove: ConductorChannel[] = [];
  for (const channel of input.channels) {
    if (channel.id === kept || !agentsOf(channel).includes(agentRef)) continue;
    const next = without(channel, agentRef, input);
    if (next === null) return NO_LEAD;
    if (next === 'over') remove.push(channel);
    else save.push(next);
  }
  return { save, remove };
}

/** Takes an agent out of its group. Its place in the list follows only where the user gave the rows one. */
export function leaveGroup(input: GroupInput, agentRef: string): GroupResult {
  const left = leaving(agentRef, input);
  if ('refused' in left) return left;
  const group = groupRowOf(input.rows, agentRef);
  return { ...left, order: input.placed.length > 0 ? withoutGroups(putBeside(fullOrder(input), agentRef, group?.id ?? null, true), left.remove, agentRef) : null };
}

/** Ends a group: its agents stand in the list again. */
export const endGroup = (input: GroupInput, channel: ConductorChannel): GroupChange =>
  ({ save: [], remove: [channel], order: input.placed.length > 0 ? withoutGroups(fullOrder(input), [channel]) : null });

/** Puts an agent into a group, at the end or next to one of its agents. The lead stays the first. */
export function joinGroup(input: GroupInput, channel: ConductorChannel, agentRef: string, beside: string | null = null, isAfter = true): GroupResult {
  const inside = agentsOf(channel);
  const isIn = inside.includes(agentRef);
  if (agentRef === channel.leadAgentRef || isIn && beside === null) return { save: [], remove: [], order: null };
  if (!isIn && inside.length >= MAX_IN_GROUP) return { refused: 'W grupie może być najwyżej {count} agentów', params: { count: MAX_IN_GROUP } };
  const moved = moveToHome(input, channel, agentRef);
  if ('refused' in moved) return moved;
  const left = leaving(agentRef, input, channel.id);
  if ('refused' in left) return left;
  const members = beside === channel.leadAgentRef ? [agentRef, ...channel.memberAgentRefs.filter((ref) => ref !== agentRef)] : putBeside(channel.memberAgentRefs, agentRef, beside, isAfter);
  return {
    save: [{ ...moved, memberAgentRefs: members }, ...left.save], remove: left.remove,
    order: input.placed.length > 0 ? withoutGroups(fullOrder(input), left.remove, agentRef).filter((id) => id !== agentRef) : null,
  };
}

/** An agent of a project works nowhere else, so the group goes there with it while nothing was said in it. */
function moveToHome(input: GroupInput, channel: ConductorChannel, agentRef: string): ConductorChannel | GroupRefusal {
  const home = homeOf(agentRef);
  if (home === undefined || home === channel.projectId) return channel;
  const isTied = agentsOf(channel).some((ref) => homeOf(ref) !== undefined);
  return isTied || input.hasChat(channel) ? OTHER_PROJECT : { ...channel, projectId: home };
}
const OTHER_PROJECT: GroupRefusal = { refused: 'Ten agent działa tylko w swoim projekcie, a ta grupa w innym' };

/** Makes a group of these agents at the place of the first one. The first of them that can leads it. Only the last may come out of another group. */
export function makeGroup(input: GroupInput, agentRefs: readonly string[]): GroupResult {
  const lead = agentRefs.find(input.canLead);
  if (lead === undefined) return NO_LEAD;
  if (new Set(agentRefs.flatMap((ref) => homeOf(ref) ?? [])).size > 1) return OTHER_PROJECT;
  const made: ConductorChannel = {
    ...input.begin(agentRefs), leadAgentRef: lead, memberAgentRefs: agentRefs.filter((ref) => ref !== lead),
    maxParallel: CHANNEL_LIMITS.maxParallel[2], maxAutoAssignmentsPerRequest: CHANNEL_LIMITS.maxAutoAssignmentsPerRequest[2],
  };
  const leaver = agentRefs.at(-1)!;
  const left = leaving(leaver, input);
  if ('refused' in left) return left;
  const at = groupRowOf(input.rows, agentRefs[0])?.id ?? agentRefs[0];
  const order = withoutGroups(putBeside(fullOrder(input), channelKey(made.id), at, true), left.remove, leaver).filter((id) => !agentRefs.includes(id));
  return { save: [made, ...left.save], remove: left.remove, order: input.placed.length > 0 ? order : null, made };
}

type GroupRow = Extract<ListRow, { kind: 'group' }>;
/** The row of the group an agent stands in. */
export const groupRowOf = (rows: readonly ListRow[], agentRef: string): GroupRow | undefined =>
  rows.find((row): row is GroupRow => row.kind === 'group' && row.agents.some((agent) => agent.id === agentRef));

/** Moves a row to where it was dropped or stepped. */
export function moveRow(input: GroupInput, id: string, target: RowTarget): GroupResult {
  const nothing: GroupChange = { save: [], remove: [], order: null };
  const { rows } = input;
  if (target.kind !== 'end' && target.id === id) return nothing;
  const isGroup = rows.some((row) => row.kind === 'group' && row.id === id);
  if (target.kind === 'end') return placeAt(input, id, isGroup, null, true);
  const isAfter = target.kind !== 'before';
  const over = rows.find((row) => row.id === target.id);
  const around = over ? undefined : groupRowOf(rows, target.id);
  if (isGroup) return target.kind === 'into' ? nothing : placeAt(input, id, true, over?.id ?? around?.id ?? null, isAfter);
  if (around) return joinGroup(input, around.channel, id, target.id, isAfter);
  if (target.kind !== 'into') return placeAt(input, id, false, target.id, isAfter);
  if (!over) return nothing;
  return over.kind === 'group' ? joinGroup(input, over.channel, id) : makeGroup(input, [over.id, id]);
}

/** Gives a row its place among those outside the groups. */
function placeAt(input: GroupInput, id: string, isGroup: boolean, beside: string | null, isAfter: boolean): GroupResult {
  const left = isGroup ? { save: [], remove: [] } : leaving(id, input);
  if ('refused' in left) return left;
  return { ...left, order: withoutGroups(putBeside(fullOrder(input), id, beside, isAfter), left.remove, id) };
}

/** Where one step up or down takes a row; null at the end of the list. The lead of a group is the first in it, so it has no step. */
export function stepTarget(rows: readonly ListRow[], id: string, step: -1 | 1): RowTarget | null {
  const kind = step < 0 ? 'before' : 'after';
  const group = groupRowOf(rows, id);
  if (group) {
    const { leadAgentRef } = group.channel;
    if (id === leadAgentRef) return null;
    const next = group.agents[group.agents.findIndex((agent) => agent.id === id) + step];
    return { kind, id: next && next.id !== leadAgentRef ? next.id : group.id };
  }
  const next = rows[rows.findIndex((row) => row.id === id) + step];
  return next ? { kind, id: next.id } : null;
}
