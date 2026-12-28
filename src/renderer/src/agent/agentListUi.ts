/** What the list is asked for from elsewhere: by the button over it and by a group that was just made. */
import { create } from 'zustand';

export interface AgentListUi {
  /** The group whose name is being typed. */
  renaming: string | null;
  /** The search field should get the focus; the list takes it back once it did. */
  isSearchWanted: boolean;
}

export const useAgentListUi = create<AgentListUi>(() => ({ renaming: null, isSearchWanted: false }));

export const searchInList = (): void => useAgentListUi.setState({ isSearchWanted: true });
