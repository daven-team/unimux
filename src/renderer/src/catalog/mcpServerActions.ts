/** Changes of the user's MCP servers in the settings. */
import { normalizeMcpServers, type McpServerDef } from '../../../shared/mcpServers';
import { update } from '../store';

export function editServers(edit: (servers: readonly McpServerDef[]) => McpServerDef[]): void {
  update((s) => {
    const { mcpServers, ...settings } = s.settings;
    const next = normalizeMcpServers(edit(mcpServers ?? []));
    return { ...s, settings: next ? { ...settings, mcpServers: next } : settings };
  });
}

export function setServerEnabled(id: string, enabled: boolean): void {
  editServers((servers) => servers.map((d) => (d.id === id ? { ...d, enabled } : d)));
}
