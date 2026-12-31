// The agent catalog (plan 09, contract 7.5): agent definitions of the unimux folder, the user's Claude folder and the
// projects, plus the built-in agent of every enabled provider. The types are the JSON of the Rust crate `unimux-catalog`,
// which reads and writes the files.
import type { PermissionLevel } from './chat';
import type { ProviderId } from './providers';

export type AgentScope = 'builtin' | 'unimux' | 'project' | 'user';

/** The unimux fields of an agent file (the frontmatter key `unimux`). */
export interface UnimuxAgentFields {
  provider: ProviderId | null;
  model: string | null;
  effort: string | null;
  /** `ask`, `auto` or `full`; the file may say anything else (problem `badPermission`). */
  permission: string | null;
  skills: string[];
  mcpServers: string[];
  icon: string | null;
  color: string | null;
  /** What the user reads instead of the file name, which stays the identity of the agent. */
  displayName: string | null;
  /** Its job in a few words, under the name. */
  title: string | null;
  /** First tasks an empty chat offers. */
  starters: string[];
  /** Names of the catalog agents a Claude session gets as subagents. */
  subagents: string[];
  /** Only the servers of `mcpServers`, none of the CLI's own. */
  strictMcp: boolean | null;
  /** The ready agent it was made from, by its id; `face`: only its face came ready. */
  from?: string;
  /** The project it works in when nobody names one, by its id. */
  project?: string;
  /** Keys of the block unimux does not know; they are kept. */
  extra: Record<string, unknown>;
}

export interface AgentDefinition {
  /** Equals the file name without `.md`. */
  name: string;
  description: string;
  /** `null` = every tool, an empty list = no tools. */
  tools: string[] | null;
  model: string | null;
  color: string | null;
  /** The body of the file. */
  instructions: string;
  unimux: UnimuxAgentFields | null;
  /** Frontmatter keys unimux does not know; they are kept. */
  extra: Record<string, unknown>;
}

export type ProblemCode =
  | 'invalidFrontmatter' | 'nameMismatch' | 'nameFormat' | 'descriptionLength' | 'unknownProvider' | 'unknownSkill' | 'unknownMcpServer'
  | 'unknownSubagent' | 'badPermission' | 'badEffort' | 'fullIgnoredInProject' | 'notReadByProvider' | 'tooLarge' | 'duplicateName' | 'leadsOutside';

export interface CatalogProblem {
  code: ProblemCode;
  /** The frontmatter key, e.g. `unimux.provider`. */
  field: string | null;
  /** The offending value or the parser's message (English). */
  detail: string;
}

export interface AgentEntry {
  agentRef: string;
  scope: AgentScope;
  projectId: string | null;
  /** `null` for a built-in agent. */
  path: string | null;
  /** What `save` and `remove` expect back; it changes with the file. */
  hash: string;
  def: AgentDefinition;
  /** Claude Code loads the file in its own sessions too. */
  readByClaude: boolean;
  problems: CatalogProblem[];
  editable: boolean;
  /** Texts of a ready agent in the language of the app, only those the file has as they came. Absent: as in the file, and `def` always is. */
  shown?: { name?: string; title?: string; starters?: string[] };
}

/** How an agent starts a session. */
export interface AgentLaunchSpec {
  agentRef: string;
  provider: ProviderId;
  /** `null`: the CLI's own default. */
  model: string | null;
  /** The effort of `model`, else of the provider's default model. */
  effort?: string;
  permission: PermissionLevel;
  /** The agent names no level: `permission` is the user's default. */
  isDefaultPermission?: boolean;
  instructions: string;
  skills: string[];
  /** What a session is told about the skills, after the instructions; left out when there is nothing to tell. */
  skillsBlock?: string;
  mcpServers: string[];
  /** The subagents, as Claude's `--agents` JSON. */
  agentsJson: unknown | null;
  strictMcp: boolean;
}

export const CATALOG_ERROR_CODES = ['conflict', 'invalid', 'exists', 'notFound', 'readOnly', 'busy', 'io', 'noBin'] as const;
/** `conflict`: the file changed since it was read; `busy`: another process holds it; `noBin`: the bin did not take what was to be deleted. */
export type CatalogErrorCode = (typeof CATALOG_ERROR_CODES)[number];

export type CatalogResult<T> = ({ ok: true } & T) | { ok: false; code: CatalogErrorCode; problems?: CatalogProblem[] };

export interface CatalogApi {
  /** The agents of every project-less scope, and those of the project. */
  list(projectId?: string): Promise<AgentEntry[]>;
  read(agentRef: string): Promise<CatalogResult<{ entry: AgentEntry }>>;
  /** `expectedHash` is the hash of the entry it was edited from, `null` for a new agent. */
  save(agentRef: string, def: AgentDefinition, expectedHash: string | null): Promise<CatalogResult<{ entry: AgentEntry }>>;
  /** Moves the file to the bin (`noBin` when that fails), or deletes it for good. */
  remove(agentRef: string, expectedHash: string, isForGood: boolean): Promise<CatalogResult<{}>>;
  duplicate(agentRef: string, newName: string, scope: 'unimux' | 'user' | 'project', projectId?: string): Promise<CatalogResult<{ entry: AgentEntry }>>;
  launchSpec(agentRef: string, projectId: string): Promise<CatalogResult<{ spec: AgentLaunchSpec }>>;
}

/** The ref as a part of a `data-testid`. */
export const agentRefSlug = (ref: string): string => ref.replaceAll(':', '-');

const MAX_NAME = 64;
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const REF = /^(?:(builtin|unimux|user)|(project):(.+)):([^:]+)$/;

/** The parts of `builtin:<provider>`, `unimux:<name>`, `user:<name>` or `project:<projectId>:<name>`; `null` for anything else. */
export function parseAgentRef(ref: string): { scope: AgentScope; projectId?: string; name: string } | null {
  const [, shared, project, projectId, name] = REF.exec(ref) ?? [];
  if (!name || name.length > MAX_NAME || !NAME.test(name)) return null;
  return project ? { scope: 'project', projectId, name } : { scope: shared as AgentScope, name };
}
