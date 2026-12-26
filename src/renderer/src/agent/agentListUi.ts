/** What the plus over the list asks the list for. */
import { create } from 'zustand';
import type { ConductorChannel } from '../../../shared/conductor';

export interface AgentListUi {
  /** The dialog of a group, a new one without `channel`. */
  group: { projectId: string; channel?: ConductorChannel } | null;
  /** The search field should get the focus; the list takes it back once it did. */
  isSearchWanted: boolean;
}

export const useAgentListUi = create<AgentListUi>(() => ({ group: null, isSearchWanted: false }));

export const editGroup = (projectId: string, channel?: ConductorChannel): void => useAgentListUi.setState({ group: { projectId, channel } });
export const closeGroup = (): void => useAgentListUi.setState({ group: null });
export const searchInList = (): void => useAgentListUi.setState({ isSearchWanted: true });
