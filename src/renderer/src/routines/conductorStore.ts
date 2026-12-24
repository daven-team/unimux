/** The conductor channels as the window knows them, and what the user does with them. */
import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { agentLabel } from '../../../shared/agentNames';
import type { ChatResult, ChatThread } from '../../../shared/chat';
import { agentName, threadIdOf, type ConductorChannel, type ConductorRequestView } from '../../../shared/conductor';
import { findCell } from '../../../shared/state';
import { nameOfAgent, useAgentDirectory, type AgentSummary } from '../agent/agentDirectory';
import { closeTab, openThread } from '../agent/agentUi';
import { chatFailure } from '../agent/chatCall';
import { ChatRequestError, failureOf, failureText, type ChatFailure } from '../agent/chatErrors';
import { withFolderTrust } from '../agent/folderTrust';
import { initThreadIndex, listThreads, noteThread, useThreads } from '../agent/threadIndex';
import { tr } from '../i18n';
import { getS, toast } from '../store';

const useStored = create<{ channels: readonly ConductorChannel[] }>(() => ({ channels: [] }));

/** Counts reads and changes: the answer of a read that something overtook is old. */
let version = 0;

function setChannels(change: (channels: readonly ConductorChannel[]) => readonly ConductorChannel[]): void {
  version++;
  useStored.setState(({ channels }) => ({ channels: change(channels) }));
}

async function loadChannels(): Promise<void> {
  const mine = ++version;
  const channels = await window.mc.chat.channels.list();
  if (mine === version) useStored.setState({ channels });
}

/** Every channel; whoever shows channels reads them again. */
function useAllChannels(): readonly ConductorChannel[] {
  useEffect(() => { loadChannels().catch(() => undefined); }, []);
  return useStored((st) => st.channels);
}

export function useChannels(projectId: string): readonly ConductorChannel[] {
  const all = useAllChannels();
  return useMemo(() => all.filter((c) => c.projectId === projectId), [all, projectId]);
}

export function useChannel(id: string | undefined): ConductorChannel | null {
  return useAllChannels().find((c) => c.id === id) ?? null;
}

/** The threads of a channel, the last used first. */
export function useChannelThreads({ id, projectId }: ConductorChannel): readonly ChatThread[] {
  const threads = useThreads({ projectId });
  return useMemo(() => threads.filter((t) => t.channelId === id), [threads, id]);
}

/** The requests of a channel, the oldest first, read again whenever they change. */
export function useRequests(channelId: string): readonly ConductorRequestView[] {
  const [read, setRead] = useState<{ of: string; requests: readonly ConductorRequestView[] }>({ of: channelId, requests: [] });
  useEffect(() => {
    // The answers may come in another order than the questions.
    let last = 0;
    const load = () => {
      const mine = ++last;
      window.mc.chat.channels.requests(channelId).then((requests) => { if (mine === last) setRead({ of: channelId, requests }); }, () => undefined);
    };
    load();
    const off = window.mc.on('chat:conductor', (id) => { if (id === channelId) load(); });
    return () => {
      last = -1;
      off();
    };
  }, [channelId]);
  return read.of === channelId ? read.requests : [];
}

const ALL_THREADS = { includeArchived: true };

/**
 * What to call a member: its name in the list of agents. The lead may also give a task to a thread of another channel, which
 * goes by the name of its agent, and to a terminal cell.
 */
export function useMemberName(): (ref: string) => string {
  const agents = useAgentDirectory();
  const threads = useThreads(ALL_THREADS);
  return (ref) => {
    const threadId = threadIdOf(ref);
    const agentRef = threadId === null ? ref : threads.find((t) => t.id === threadId)?.agentRef;
    if (agentRef === undefined) return tr('Agent niedostępny');
    const agent = agents.find((a) => a.agentRef === agentRef);
    return (agent && agentLabel(agent, agents, tr)) ?? findCell(getS(), ref)?.cell.name ?? agentName(agentRef);
  };
}

/** The agent of a member, for its face; a cell or an agent that is gone has none. */
export function useMemberAgent(ref: string): AgentSummary | undefined {
  return useAgentDirectory().find((a) => a.agentRef === ref);
}

export function routingLine(req: ConductorRequestView, name: (ref: string) => string): string {
  const names = req.routedTo.map((ref) => (req.queued.includes(ref) ? tr('{name} (czeka)', { name: name(ref) }) : name(ref)));
  return tr('Przekazuję do: {names}', { names: names.join(', ') });
}

/** Whoever has something of a request: those it goes to, then those it no longer goes to that had begun. */
export const requestMembers = ({ routedTo, tasks }: ConductorRequestView): string[] => [...new Set([...routedTo, ...Object.keys(tasks)])];

/** A name as the routing compares mentions (Rust `mention_key`). */
const mentionKey = (ref: string): string => agentName(ref).replace(/[-_\s]/g, '').toLowerCase();

/**
 * Whether "@name: text" reaches just this member: not when the name is shared, also as the shown name of another one, means
 * everyone, or the text goes on with a mention of its own (Rust `route_message` ignores them all when one is unknown).
 */
export function canMention(ref: string, members: readonly string[], text: string): boolean {
  const key = mentionKey(ref);
  const file = agentName(ref).toLowerCase();
  if (members.some((m) => m !== ref && nameOfAgent(m).toLowerCase() === file)) return false;
  return key !== 'all' && key !== 'wszyscy' && !text.trimStart().startsWith('@') && members.filter((m) => mentionKey(m) === key).length === 1;
}

/** Why a change of a channel or of a request failed: the conductor says in the language of the app why it refuses. */
const reason = (failure: ChatFailure): string =>
  (failure.code === 'refused' && !failure.key && failure.message ? failure.message : tr(failureText(failure)));

async function ran(call: () => Promise<ChatResult<object>>, say: (failure: ChatFailure) => string): Promise<boolean> {
  const failure = await chatFailure(call);
  if (failure) toast(say(failure), 'error');
  return failure === null;
}

/** Channels whose lead gets its thread right now: a second click must not start a second one. */
const opening = new Set<string>();

/** Shows the thread of the lead; the first time it is made. No session starts before a message. */
export async function openChannel({ id, name, projectId, leadAgentRef }: ConductorChannel): Promise<void> {
  if (opening.has(id)) return;
  opening.add(id);
  try {
    await initThreadIndex();
    const known = listThreads({ projectId, agentRef: leadAgentRef }).find((t) => t.channelId === id);
    if (known) return openThread(known.id);
    const result = await window.mc.chat.start({ agentRef: leadAgentRef, projectId, channelId: id, title: name });
    if (!result.ok) throw new ChatRequestError(result);
    noteThread(result.thread);
    openThread(result.thread.id);
  } catch (e) {
    toast(tr(failureText(failureOf(e))), 'error');
  } finally {
    opening.delete(id);
  }
}

/** Saves a channel; what went wrong, or `null`. */
export async function saveChannel(channel: ConductorChannel): Promise<string | null> {
  let saved: ConductorChannel | null = null;
  const failure = await chatFailure(async () => {
    const result = await window.mc.chat.channels.save(channel);
    if (result.ok) saved = result.channel;
    return result;
  });
  if (failure) return reason(failure);
  setChannels((all) => (all.some((c) => c.id === channel.id) ? all.map((c) => (c.id === channel.id ? saved! : c)) : [...all, saved!]));
  return null;
}

/** Removes a channel; its threads go to the archive, so their tabs close. */
export async function removeChannel({ id, projectId }: ConductorChannel): Promise<void> {
  const threads = listThreads({ projectId }).filter((t) => t.channelId === id);
  const failure = await chatFailure(() => window.mc.chat.channels.remove(id));
  if (failure) return toast(tr('Nie udało się usunąć kanału: {error}', { error: reason(failure) }), 'error');
  setChannels((all) => all.filter((c) => c.id !== id));
  for (const thread of threads) closeTab(thread.id);
}

/** Sends a request to these members instead; whether it went. */
export const reroute = (channelId: string, requestId: string, members: string[]): Promise<boolean> =>
  ran(() => window.mc.chat.channels.reroute(channelId, requestId, members), (failure) => tr('Nie udało się zmienić przydziału: {error}', { error: reason(failure) }));

/** Stops what a member does or is about to begin for one request; the conductor closes its task and says so. */
export const stopTask = (channelId: string, requestId: string, member: string): Promise<boolean> =>
  ran(() => window.mc.chat.channels.stopTask(channelId, requestId, member), (failure) => tr('Nie udało się zatrzymać agenta: {error}', { error: reason(failure) }));

/** Sends a message to one member: through the thread of the lead, so that it becomes a request, else to its own thread. */
export function replyToMember({ memberAgentRefs }: ConductorChannel, lead: ChatThread, member: { ref: string; thread?: ChatThread }, text: string): Promise<boolean> {
  const isMention = canMention(member.ref, memberAgentRefs, text) || !member.thread;
  // The colon ends the name: "@claude Code is wrong" would name Claude Code and lose a word.
  const [threadId, message] = isMention ? [lead.id, `@${agentName(member.ref)}: ${text}`] : [member.thread!.id, text];
  return ran(() => withFolderTrust(() => window.mc.chat.send(threadId, { text: message, attachments: [] }, 'queue')), (failure) => tr('Nie udało się wysłać: {error}', { error: tr(failureText(failure)) }));
}
