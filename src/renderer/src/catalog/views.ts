/** Opens the pages of the catalog in the main area from anywhere. The pages themselves load on first use. */
import { create } from 'zustand';
import { openRailView } from '../shell/railView';
import type { McpServerDraft } from './mcpServerForm';

export function openSkillsView(): void {
  openRailView('skills');
}

const useDraft = create<{ draft: McpServerDraft | null }>(() => ({ draft: null }));

/** Shows the MCP servers page; a draft also opens its form, filled in, where the user types the secrets and saves. */
export function openMcpServersView(draft?: McpServerDraft): void {
  if (draft) useDraft.setState({ draft });
  openRailView('mcpServers');
}

/** The draft that waits for its form. */
export const useMcpServerDraft = (): McpServerDraft | null => useDraft((s) => s.draft);
export const clearMcpServerDraft = (): void => useDraft.setState({ draft: null });
