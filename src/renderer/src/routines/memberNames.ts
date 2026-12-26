/** What a group and its members are called, for every window that shows its chat. */
import { agentLabel } from '../../../shared/agentNames';
import { agentName, threadIdOf, type ConductorChannel } from '../../../shared/conductor';
import { findCell } from '../../../shared/state';
import { useAgentDirectory } from '../agent/agentDirectory';
import { useAllChannels } from '../agent/channelIndex';
import { useThreads } from '../agent/threadIndex';
import { tr } from '../i18n';
import { getS } from '../store';

export function useChannel(id: string | undefined): ConductorChannel | null {
  return useAllChannels().find((c) => c.id === id) ?? null;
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
