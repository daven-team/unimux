// The user's own MCP servers (plan 09, contract 8): `settings.mcpServers` and the rule that says which session gets which
// server. A definition holds names of secrets only; their values live in the vault (<data>/mcp-servers/vault.json).
// The Rust twin is `normalize::mcp_servers`; both run the cases of test/fixtures/mcp-servers-normalize.json.

export interface McpServerDef {
  id: string;
  /** The name agents see in tool names; never `unimux`. */
  name: string;
  transport: 'stdio' | 'http';
  /** stdio only. */
  command?: string;
  /** stdio only. */
  args?: string[];
  /** http only. */
  url?: string;
  /**
   * Plain variables, saved as they are. Their values, `command`, `args` and `url` may name a secret as `${NAME}`: it is filled
   * in when the server starts. Codex cannot start a server with one there (only as a variable or header of its own).
   */
  env?: { name: string; value: string }[];
  /** Names of the variables whose values are in the vault. */
  secretEnv?: string[];
  /** Request headers whose value comes from a variable of `env` or `secretEnv`. */
  headersFromEnv?: { header: string; env: string }[];
  enabled: boolean;
  /** Where the server is used; a list that is absent matches everything. */
  scope: { projects?: string[]; agents?: string[]; profiles?: string[] };
}

/** What a test of a server found: the names of its tools, or why it failed (a Polish message key, or the server's own words). */
export type McpServerTestResult = { ok: true; tools: string[]; ms: number } | { ok: false; error: string; stderrTail?: string };

/** Something the import did not take over, or what the user has to know about it: a Polish message key. */
export interface McpImportNote { key: string; params?: Record<string, string> }

/** A server of `importPreview`. The settings keep only what `McpServerDef` has. */
export interface McpServerImport extends McpServerDef {
  notes?: McpImportNote[];
  /** unimux cannot have this one: it has a name and a note, no command or address. */
  skipped?: boolean;
}

/** window.mc.mcpServers (contract 7.6). The definitions themselves are saved through state edits of `settings.mcpServers`. */
export interface McpServersApi {
  /**
   * Starts the server (or connects to it) and lists its tools, for at most 15 s. `secrets` are the values typed in the form:
   * they are used for this test only and never stored; the saved ones fill in the rest.
   */
  test(def: McpServerDef, secrets?: { name: string; value: string }[]): Promise<McpServerTestResult>;
  /**
   * The servers of the user's Claude Code, of a project's `.mcp.json` or of Codex, turned off and without a single value: the
   * names to ask for are in `secretEnv`. What looks like a secret in an argument or address is such a name too, and the
   * notes tell what was left behind. Only reads the files.
   */
  importPreview(source: 'claudeUser' | 'project' | 'codex', projectId?: string): Promise<McpServerImport[]>;
  /** Saves a secret of a server that is in the settings; null removes it. */
  setSecret(serverId: string, name: string, value: string | null): Promise<{ ok: boolean }>;
  /** The names of the server's saved secrets. */
  secretNames(serverId: string): Promise<string[]>;
}

/** What a session asks for: its project, agent definition and profile, and the servers its agent definition names. */
export interface McpScopeQuery {
  projectId: string | null;
  agentRef: string | null;
  profileId: string | null;
  /** Server names from the agent definition; they apply whatever the scope says, unless `namedInScope`. */
  named: readonly string[];
  /** The definition is a file of the project, which may come from someone else's commit: the scopes hold for its names too. */
  namedInScope?: boolean;
  /** Only the named servers. */
  strict: boolean;
}

/** The name of the app's own MCP server; no user server may take it, in any case. */
export const RESERVED_MCP_NAME = 'unimux';

/** Variables a server definition may not set (compared upper-cased: Windows names ignore case). */
export const RESERVED_ENV_NAMES: readonly string[] = [
  'PATH', 'HOME', 'USERPROFILE', 'NODE_OPTIONS', 'UNIMUX_MCP_TOKEN', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT',
];

/** unimux's own variables (`MC_CELL_ID`): a definition may not set one either. */
const RESERVED_ENV_PREFIX = 'MC_';
/**
 * Variables Claude and Codex read themselves (`NO_PROXY`: unimux keeps their requests to itself out of a proxy with it). A
 * secret is in the environment of the agent, where such a name would change its account or address; a plain variable reaches
 * the server only and may have it.
 */
const AGENT_ENV = /^(?:(?:ANTHROPIC|CLAUDE|CODEX|OPENAI)_.*|NO_PROXY)$/i;

/** Server names, and ids. */
export const MCP_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
export const MCP_HEADER = /^[A-Za-z0-9-]{1,64}$/;
export const MCP_URL = /^https?:\/\//;
export const MAX_SERVERS = 50;
/** The most args, env variables, secret names and headers of one server. */
const MAX_ITEMS = 64;
const MAX_ARG = 4096;
const MAX_URL = 2048;
const MAX_ENV_VALUE = 8192;
const MAX_SCOPE_ITEMS = 200;
const MAX_SCOPE_ITEM = 200;

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const isText = (v: unknown, min: number, max: number): v is string => typeof v === 'string' && v.length >= min && v.length <= max;
export const isReservedMcpEnv = (name: string): boolean => RESERVED_ENV_NAMES.includes(name.toUpperCase()) || name.toUpperCase().startsWith(RESERVED_ENV_PREFIX);
/** A variable the agent itself reads: no name for a secret. */
export const isAgentEnv = (name: string): boolean => AGENT_ENV.test(name);
/** A variable a server definition may set. */
export const isMcpEnvName = (v: unknown): v is string => typeof v === 'string' && ENV_NAME.test(v) && !isReservedMcpEnv(v);
const isMcpSecretName = (v: unknown): v is string => isMcpEnvName(v) && !isAgentEnv(v);

/** The last value of a repeated name wins and the name keeps its first place, like the provider env lists. */
function normalizeEnv(v: unknown): { name: string; value: string }[] {
  const env = new Map<string, string>();
  for (const item of listOf(v)) {
    if (isPlainObject(item) && isMcpEnvName(item.name) && isText(item.value, 0, MAX_ENV_VALUE)) env.set(item.name, item.value);
  }
  return [...env].slice(0, MAX_ITEMS).map(([name, value]) => ({ name, value }));
}

function normalizeServer(raw: unknown): McpServerDef | undefined {
  if (!isPlainObject(raw)) return undefined;
  const { id, name, transport, command, url } = raw;
  if (typeof id !== 'string' || !MCP_NAME.test(id)) return undefined;
  if (typeof name !== 'string' || !MCP_NAME.test(name) || name.toLowerCase() === RESERVED_MCP_NAME) return undefined;

  let target: Pick<McpServerDef, 'transport' | 'command' | 'args' | 'url'>;
  if (transport === 'stdio' && isText(command, 1, MAX_ARG)) {
    const args = listOf(raw.args).filter((a): a is string => isText(a, 0, MAX_ARG)).slice(0, MAX_ITEMS);
    target = { transport, command, ...(args.length ? { args } : {}) };
  } else if (transport === 'http' && isText(url, 1, MAX_URL) && MCP_URL.test(url)) {
    target = { transport, url };
  } else return undefined;

  const env = normalizeEnv(raw.env);
  const secretEnv = [...new Set(listOf(raw.secretEnv).filter(isMcpSecretName))].slice(0, MAX_ITEMS);
  const known = new Set([...env.map((e) => e.name), ...secretEnv]);
  const headersFromEnv: { header: string; env: string }[] = [];
  for (const item of listOf(raw.headersFromEnv)) {
    if (headersFromEnv.length >= MAX_ITEMS) break;
    if (!isPlainObject(item) || typeof item.header !== 'string' || !MCP_HEADER.test(item.header)) continue;
    if (typeof item.env === 'string' && known.has(item.env)) headersFromEnv.push({ header: item.header, env: item.env });
  }
  const scope: McpServerDef['scope'] = {};
  for (const key of ['projects', 'agents', 'profiles'] as const) {
    const items = listOf(isPlainObject(raw.scope) ? raw.scope[key] : undefined).filter((s): s is string => isText(s, 1, MAX_SCOPE_ITEM));
    if (items.length) scope[key] = items.slice(0, MAX_SCOPE_ITEMS);
  }
  return {
    id,
    name,
    ...target,
    ...(env.length ? { env } : {}),
    ...(secretEnv.length ? { secretEnv } : {}),
    ...(headersFromEnv.length ? { headersFromEnv } : {}),
    enabled: raw.enabled === true,
    scope,
  };
}

/**
 * `settings.mcpServers`: at most 50 valid servers, unknown fields dropped. A repeated id, or a repeated name in any case,
 * keeps the first server. An empty optional list leaves no key, and no servers are `undefined` (the setting stays absent).
 */
export function normalizeMcpServers(v: unknown): McpServerDef[] | undefined {
  const out: McpServerDef[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const raw of listOf(v)) {
    if (out.length >= MAX_SERVERS) break;
    const def = normalizeServer(raw);
    if (!def || ids.has(def.id) || names.has(def.name.toLowerCase())) continue;
    ids.add(def.id);
    names.add(def.name.toLowerCase());
    out.push(def);
  }
  return out.length ? out : undefined;
}

/**
 * Whether a session gets this server: never when it is off; when named (with `namedInScope` only when every scope list
 * matches); else, unless strict, when every scope list matches.
 */
export function serverAppliesTo(def: McpServerDef, q: McpScopeQuery): boolean {
  if (!def.enabled) return false;
  const named = q.named.includes(def.name);
  if (named && !q.namedInScope) return true;
  if (!named && q.strict) return false;
  const matches = (list: string[] | undefined, value: string | null) => !list?.length || (value !== null && list.includes(value));
  return matches(def.scope.projects, q.projectId) && matches(def.scope.agents, q.agentRef) && matches(def.scope.profiles, q.profileId);
}
