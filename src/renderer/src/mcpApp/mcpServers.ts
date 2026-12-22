// 1.3.0 MCP app tools, group `mcpServers`: turning the user's own MCP servers on and off, and a server an agent proposes. The
// core asks the user first for on and off; a proposal only opens the form of the MCP servers page, filled in, where the user
// types the secrets and saves. `list` and `test` run in the core (unimux-app/src/mcp_app/mcp_servers.rs).
import { MCP_NAME, MCP_URL, RESERVED_MCP_NAME } from '../../../shared/mcpServers';
import { setServerEnabled } from '../catalog/mcpServerActions';
import type { McpServerDraft } from '../catalog/mcpServerForm';
import { openMcpServersView } from '../catalog/views';
import { getS } from '../store';
import type { GroupHandlers, WindowHandler } from './types';

const servers = () => getS().settings.mcpServers ?? [];
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

const turn = (enabled: boolean): WindowHandler => async (args) => {
  const id = String(args.serverId);
  const server = servers().find((d) => d.id === id);
  if (!server) throw new Error(`MCP server not found: ${id}. Server IDs come from mcpServers list.`);
  setServerEnabled(id, enabled);
  return { serverId: id, name: server.name, enabled };
};

/** What the form would refuse anyway is refused here, where the agent can still correct it. */
function draftOf(args: Record<string, unknown>): McpServerDraft {
  const name = String(args.name);
  if (!MCP_NAME.test(name)) throw new Error('name may have letters, digits, - and _ only, at most 64.');
  if (name.toLowerCase() === RESERVED_MCP_NAME) throw new Error('The name unimux is reserved.');
  if (servers().some((d) => d.name.toLowerCase() === name.toLowerCase())) throw new Error(`An MCP server named ${name} exists already.`);
  const askEnv = texts(args.askEnv);
  if (args.transport === 'stdio') {
    const command = text(args.command);
    if (!command) throw new Error('A stdio server needs command: the program alone, its arguments go to args.');
    return { name, transport: 'stdio', command, args: texts(args.args), askEnv };
  }
  const url = text(args.url);
  if (!url || !MCP_URL.test(url)) throw new Error('An http server needs url: an http or https address.');
  return { name, transport: 'http', url, askEnv, askHeaders: texts(args.askHeaders) };
}

export const mcpServersActions: GroupHandlers = {
  enable: turn(true),
  disable: turn(false),
  requestAdd: async (args) => {
    openMcpServersView(draftOf(args));
    return { opened: true };
  },
};
