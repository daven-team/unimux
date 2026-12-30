/** Opens the pages of the catalog in the main area from anywhere. The pages themselves load on first use. */
import { create } from 'zustand';
import { openRailView } from '../shell/railView';
import { useUnsavedForms } from '../shell/unsavedEdits';
import type { McpServerDraft } from './mcpServerForm';

/** The two halves of the page of the agents and skills (readyPage/ReadyPage.tsx, rail page `skills`). */
export type ReadyTab = 'agents' | 'skills';

const useTab = create<{ tab: ReadyTab }>(() => ({ tab: 'agents' }));

/** The half that is shown; the page comes back with the one it was left with. */
export const useReadyTab = (): ReadyTab => useTab((s) => s.tab);
export const chooseReadyTab = (tab: ReadyTab): void => useTab.setState({ tab });

export function openReadyPage(tab: ReadyTab): void {
  // A skill that is being written there stands over its own list.
  if (!useUnsavedForms.getState().forms.some(({ view, isDirty }) => view === 'skills' && isDirty)) chooseReadyTab(tab);
  openRailView('skills');
}
export const openSkillsView = (): void => openReadyPage('skills');

const useDraft = create<{ draft: McpServerDraft | null }>(() => ({ draft: null }));

/** Shows the MCP servers page; a draft also opens its form, filled in, where the user types the secrets and saves. */
export function openMcpServersView(draft?: McpServerDraft): void {
  if (draft) useDraft.setState({ draft });
  openRailView('mcpServers');
}

/** The draft that waits for its form. */
export const useMcpServerDraft = (): McpServerDraft | null => useDraft((s) => s.draft);
export const clearMcpServerDraft = (): void => useDraft.setState({ draft: null });
