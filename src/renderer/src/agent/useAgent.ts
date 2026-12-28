import type { ProviderId } from '../../../shared/providers';
import { useStore } from '../store';
import { findAgent, unlistedAgent, useDirectory, type AgentSummary } from './agentDirectory';

/** One agent; for one that is not in the list (its provider is off, or it is of another project) what its thread and its file still tell. */
export function useAgent(agentRef: string, provider?: ProviderId): AgentSummary {
  // All of it: an answer that comes later may tell more of one that is not in the list.
  const directory = useDirectory();
  const settings = useStore((st) => st.s.settings);
  const activeProjectId = useStore((st) => st.s.activeProjectId);
  return findAgent(agentRef, directory) ?? unlistedAgent(agentRef, provider, settings, activeProjectId);
}
