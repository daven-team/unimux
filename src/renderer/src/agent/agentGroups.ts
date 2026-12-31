/** What the list of agents does to its groups and to its order (shared/agentGroups.ts decides what comes out of it). A change shows at once and is saved after it. */
import {
  endGroup, homeOf, isRefused, joinGroup, leaveGroup, makeGroup, moveRow, type GroupChange, type GroupInput, type GroupResult, type RowTarget,
} from '../../../shared/agentGroups';
import { agentModeSettingsOf, type ChatThread } from '../../../shared/chat';
import { projectForChat, type ListRow } from '../../../shared/chatList';
import { agentsOf, isGroupChat, type ConductorChannel } from '../../../shared/conductor';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import { updateSettings, uid } from '../../../shared/state';
import { tr } from '../i18n';
import { removeChannel, saveChannel } from '../routines/conductorStore';
import { getS, toast, update } from '../store';
import type { ConfirmOptions } from '../ui/ConfirmDialog';
import { BUILTIN, findAgent, nameOfAgent } from './agentDirectory';
import { useAgentListUi } from './agentListUi';
import { archiveThreads, renameThread } from './agentUi';
import { listChannels, readChannels, setChannels } from './channelIndex';
import { listThreads } from './threadIndex';

export const MAX_NAME = 80;

let shownRows: readonly ListRow[] = [];
/** The rows of the whole list, as it last showed them: a change starts from what the user sees. */
export const rowsNow = (): readonly ListRow[] => shownRows;
export const noteRows = (rows: readonly ListRow[]): void => { shownRows = rows; };

/** The providers without MCP servers, so without the team tools: their agents work on a task but cannot hand one out. */
const CANNOT_LEAD = PROVIDER_REGISTRY.filter((p) => p.agentTransport === 'pi-rpc').map((p): string => p.id);

/** Whether an agent can hand out the work of a group. */
export function canLead(agentRef: string): boolean {
  const agent = findAgent(agentRef);
  const provider = agent?.provider ?? (agentRef.startsWith(BUILTIN) ? agentRef.slice(BUILTIN.length) : undefined);
  return provider !== undefined && !agent?.broken && !CANNOT_LEAD.includes(provider);
}

const isBegun = (t: ChatThread): boolean => t.userWrote === true || t.lastMessage !== undefined;
/** The chats of a group with something in them. */
const chatsOf = ({ id }: Pick<ConductorChannel, 'id'>): readonly ChatThread[] => listThreads().filter((t) => t.channelId === id && isBegun(t));
export const isGroupBegun = (channel: Pick<ConductorChannel, 'id'>): boolean => chatsOf(channel).length > 0;

/** The groups the list has: one whose project is no longer in unimux is not among them. */
export const listedGroups = (): readonly ConductorChannel[] => listChannels().filter((c) => getS().projects.some((p) => p.id === c.projectId));

function projectOfGroup(agentRefs: readonly string[]): string | null {
  const { projects, activeProjectId } = getS();
  const home = agentRefs.flatMap((ref) => homeOf(ref) ?? [])[0];
  return home ?? projectForChat(agentRefs[0], listThreads(), projects, activeProjectId, findAgent(agentRefs[0])?.homeProject);
}

const input = (rows: readonly ListRow[]): GroupInput => ({
  rows, channels: listedGroups(), placed: agentModeSettingsOf(getS().settings).listOrder ?? [], canLead, hasChat: isGroupBegun,
  begin: (agentRefs) => ({
    id: uid(), name: agentRefs.map(nameOfAgent).join(', ').slice(0, MAX_NAME).trim(), projectId: projectOfGroup(agentRefs) ?? '',
  }),
});

function setOrder(listOrder: readonly string[]): void {
  update((st) => updateSettings(st, { agentMode: { ...agentModeSettingsOf(st.settings), listOrder: [...listOrder] } }));
}

/** Folds a group or shows who is in it. */
export function foldGroup(channelId: string, isFolded: boolean): void {
  update((st) => {
    const mode = agentModeSettingsOf(st.settings);
    const others = (mode.listFolded ?? []).filter((id) => id !== channelId);
    return updateSettings(st, { agentMode: { ...mode, listFolded: isFolded ? [...others, channelId] : others } });
  });
}

/** Changes are saved in the order they were made. */
let saving: Promise<unknown> = Promise.resolve();

/** `emptied`: the chats of groups that went to another project; nothing was said in them. `before`: the order to go back to. */
async function save(change: GroupChange, emptied: readonly string[], before: readonly string[]): Promise<boolean> {
  if (emptied.length > 0) await archiveThreads(emptied);
  for (const channel of change.save) {
    const error = await saveChannel(channel);
    if (error === null) continue;
    toast(tr('Nie udało się zapisać grupy: {error}', { error }), 'error');
    if (change.order) setOrder(before);
    await readChannels().catch(() => undefined);
    return false;
  }
  for (const channel of change.remove) await removeChannel(channel);
  return true;
}

export type Confirm = (options: ConfirmOptions) => Promise<boolean>;

/** Shows a change and saves it; false when it cannot be made. Before the chats of a group go to the archive the user is asked, if there is a `confirm`. */
async function apply(result: GroupResult, confirm?: Confirm): Promise<boolean> {
  if (isRefused(result)) {
    toast(tr(result.refused, result.params), 'error');
    return false;
  }
  if (result.made?.projectId === '') return false;
  const over = result.remove.find(isGroupBegun);
  if (over && confirm && !await confirm({
    title: tr('Rozwiązać grupę „{name}”?', { name: over.name }), message: tr('Agenci wrócą na listę, a czaty grupy trafią do archiwum.'), confirmLabel: tr('Rozwiąż grupę'), tone: 'danger',
  })) return false;
  const channels = listChannels();
  const old = (id: string) => channels.find((c) => c.id === id);
  const away = result.save.filter((c) => old(c.id) !== undefined && old(c.id)!.projectId !== c.projectId).map((c) => c.id);
  const emptied = listThreads().filter((t) => t.channelId !== undefined && away.includes(t.channelId)).map((t) => t.id);
  for (const next of result.save) {
    const last = old(next.id);
    if (last && last.leadAgentRef !== next.leadAgentRef && !agentsOf(next).includes(last.leadAgentRef)) toast(tr('Teraz prowadzi: {name}', { name: nameOfAgent(next.leadAgentRef) }));
  }
  const before = agentModeSettingsOf(getS().settings).listOrder ?? [];
  if (result.save.length + result.remove.length > 0) {
    setChannels((all) => [
      ...all.filter((c) => !result.remove.some((gone) => gone.id === c.id)).map((c) => result.save.find((next) => next.id === c.id) ?? c),
      ...result.save.filter((next) => !all.some((c) => c.id === next.id)),
    ]);
  }
  if (result.order) setOrder(result.order);
  if (result.made) {
    foldGroup(result.made.id, false);
    useAgentListUi.setState({ renaming: result.made.id });
  }
  if (result.save.length + result.remove.length > 0) saving = saving.then(() => save(result, emptied, before));
  return true;
}

/** Whether everything that was changed is saved, for whoever needs a group that was just made. */
export const whenSaved = (): Promise<unknown> => saving;

export const moveInList = (rows: readonly ListRow[], id: string, target: RowTarget, confirm: Confirm): Promise<boolean> => apply(moveRow(input(rows), id, target), confirm);
export const addToGroup = (rows: readonly ListRow[], channel: ConductorChannel, agentRef: string, confirm: Confirm): Promise<boolean> =>
  apply(joinGroup(input(rows), channel, agentRef), confirm);
/** A group that begins with one agent; the others come later. */
export const newGroup = (rows: readonly ListRow[], agentRef: string, confirm: Confirm): Promise<boolean> => apply(makeGroup(input(rows), [agentRef]), confirm);
/** Ends a group; its agents stay. */
export const dissolveGroup = (rows: readonly ListRow[], channel: ConductorChannel, confirm: Confirm): Promise<boolean> => apply(endGroup(input(rows), channel), confirm);
/** Takes an agent out of its group. The last one out takes the group along. */
export const takeOut = (rows: readonly ListRow[], agentRef: string, confirm: Confirm): Promise<boolean> => apply(leaveGroup(input(rows), agentRef), confirm);

const change = (channel: ConductorChannel): Promise<boolean> => apply({ save: [channel], remove: [], order: null });

export const setLead = (channel: ConductorChannel, leadAgentRef: string): Promise<boolean> =>
  change({ ...channel, leadAgentRef, memberAgentRefs: agentsOf(channel).filter((ref) => ref !== leadAgentRef) });

/** How many of a group work at the same time. */
export const setAtOnce = (channel: ConductorChannel, maxParallel: number): Promise<boolean> => change({ ...channel, maxParallel });

/** The chat that has the name of its group gets the new one too. */
export function renameGroup(channel: ConductorChannel, name: string): void {
  const next = name.trim().slice(0, MAX_NAME).trim();
  if (!next || next === channel.name) return;
  void change({ ...channel, name: next });
  const chat = listThreads({ agentRef: channel.leadAgentRef }).find((t) => isGroupChat(t, channel) && t.title === channel.name);
  if (chat) void renameThread(chat.id, next);
}

/** Lets a group work in another project; only before anything was said in it. */
export async function moveGroup(channel: ConductorChannel, projectId: string): Promise<boolean> {
  return await change({ ...channel, projectId }) && await saving === true;
}

/** An agent that was removed is in no group any more. A group nobody is left to lead keeps it, and says who is gone. */
export function forgetInGroups(agentRef: string): void {
  if (!listedGroups().some((c) => agentsOf(c).includes(agentRef))) return;
  const result = leaveGroup(input([]), agentRef);
  if (!isRefused(result)) void apply({ ...result, order: null });
}
