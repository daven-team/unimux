/** What the agent editor edits, and how it becomes the definition the catalog writes. */
import { parseAgentRef, type AgentDefinition, type AgentEntry, type UnimuxAgentFields } from '../../../shared/catalog';
import type { PermissionLevel } from '../../../shared/chat';
import type { MessageKey } from '../../../shared/i18n';
import type { ProviderId } from '../../../shared/providers';
import type { SkillEntry } from '../../../shared/skills';
import { MAX_STARTER, MAX_STARTERS } from '../agent/agentFace';

export { isReadable, shownName } from '../../../shared/agentNames';
export { freeTitle } from '../../../shared/freeTitle';

export type AgentFormScope = 'unimux' | 'user' | 'project';

export interface AgentForm {
  name: string;
  description: string;
  provider: ProviderId;
  /** The model of the unimux block, any provider's; '' leaves it to the settings. */
  model: string;
  /** The file's own `model` key: Claude's, also when Claude Code runs the agent as a subagent. */
  claudeModel: string;
  /** How much the model thinks; '' leaves it to the model. */
  effort: string;
  /** Comma text; '' is every tool, `[]` none. */
  tools: string;
  permission: PermissionLevel;
  instructions: string;
  skills: string[];
  mcpServers: string[];
  subagents: string[];
  color: string;
  icon: string;
  /** What the user reads instead of the name. */
  displayName: string;
  title: string;
  /** One first task in a line. */
  starters: string;
  strictMcp: boolean;
  scope: AgentFormScope;
  /** Frontmatter keys unimux does not know. */
  extra: Record<string, unknown>;
}

/** What an agent file may leave open. */
export interface AgentDefaults {
  provider: ProviderId;
  permission: PermissionLevel;
}

/** An agent that names no provider runs on Claude. */
const FILE_PROVIDER: ProviderId = 'claude';
const MAX_DESCRIPTION = 1024;
const MAX_NAME = 64;

const LEVELS: readonly PermissionLevel[] = ['ask', 'auto', 'full'];

/** A project file may come from someone else's commit, so it gives neither full access nor more than the user's own default. */
export const permissionOptions = (scope: AgentFormScope, fallback: PermissionLevel): PermissionLevel[] => (
  LEVELS.filter((level) => effectiveLevel(level, scope, fallback) === level)
);

/** The level a session of the agent gets (`launch_parts` of unimux-catalog); one nobody knows asks. */
function effectiveLevel(written: string | null | undefined, scope: AgentFormScope, fallback: PermissionLevel): PermissionLevel {
  const level = Math.max(0, LEVELS.findIndex((known) => known === (written ?? fallback)));
  const cap = scope === 'project' ? Math.min(LEVELS.indexOf(fallback), LEVELS.indexOf('auto')) : level;
  return LEVELS[Math.min(level, cap)];
}

const toolsText = (tools: readonly string[] | null | undefined): string => (tools?.length === 0 ? '[]' : tools?.join(', ') ?? '');

/** The commas inside parentheses belong to a rule: `Read, Bash(git log:*, git diff:*)` is two tools. */
function parseTools(text: string): string[] | null {
  if (!text.trim()) return null;
  if (/^\s*\[\s*\]\s*$/.test(text)) return [];
  const tools = [''];
  let depth = 0;
  for (const char of text) {
    if (char === '(') depth++;
    else if (char === ')') depth = Math.max(0, depth - 1);
    if (char === ',' && depth === 0) tools.push('');
    else tools[tools.length - 1] += char;
  }
  return tools.map((tool) => tool.trim()).filter(Boolean);
}

/** The name an agent goes by; its file may say another one. */
export const agentName = (entry: AgentEntry): string => entry.agentRef.slice(entry.agentRef.lastIndexOf(':') + 1);

const starterLines = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter(Boolean);
const startersText = (starters: readonly string[] | undefined): string => (starters ?? []).map((text) => text.replace(/\s+/g, ' ').trim()).join('\n');

/** A colour a file names, only as `#rrggbb`: it goes into styles. */
export const hexColor = (color: string | null | undefined): string | null => (color && /^#[0-9a-f]{6}$/i.test(color) ? color : null);

/** `null` starts a new agent. A ready agent has its texts in the language of the app here; the catalog keeps those of the file when they are saved as they are. */
export function formFromEntry(entry: AgentEntry | null, defaults: AgentDefaults): AgentForm {
  if (!entry) {
    return {
      name: '', description: '', provider: defaults.provider, model: '', claudeModel: '', effort: '', tools: '', permission: defaults.permission, instructions: '',
      skills: [], mcpServers: [], subagents: [], color: '', icon: '', displayName: '', title: '', starters: '', strictMcp: false, scope: 'unimux', extra: {},
    };
  }
  const { def, shown } = entry;
  const own = def.unimux;
  const scope = entry.scope === 'user' || entry.scope === 'project' ? entry.scope : 'unimux';
  return {
    name: entry.agentRef ? agentName(entry) : def.name,
    description: def.description,
    provider: own?.provider || FILE_PROVIDER,
    model: own?.model ?? '',
    claudeModel: def.model ?? '',
    effort: own?.effort ?? '',
    tools: toolsText(def.tools),
    permission: effectiveLevel(own?.permission, scope, defaults.permission),
    instructions: def.instructions,
    skills: own?.skills ?? [],
    mcpServers: own?.mcpServers ?? [],
    subagents: own?.subagents ?? [],
    color: own?.color ?? '',
    icon: own?.icon ?? '',
    displayName: shown?.name ?? own?.displayName ?? '',
    title: shown?.title ?? own?.title ?? '',
    starters: startersText(shown?.starters ?? own?.starters),
    strictMcp: own?.strictMcp ?? false,
    scope,
    extra: def.extra,
  };
}

/**
 * The definition to write. `base` is what the form was filled from: what the form does not show stays as it is there. With
 * `defaults` the level stays as it is written, also when it is left open, held down or unknown, until the user chooses another one.
 */
export function definitionFromForm(form: AgentForm, base: AgentDefinition | null, defaults?: AgentDefaults): AgentDefinition {
  const old = base?.unimux;
  const isProviderOpen = base !== null && !old?.provider && form.provider === FILE_PROVIDER;
  const level = old?.permission ?? null;
  const isLevelKept = base !== null && defaults !== undefined && form.permission === effectiveLevel(level, form.scope, defaults.permission);
  const unimux: UnimuxAgentFields = {
    provider: isProviderOpen ? null : form.provider,
    model: form.model || null,
    effort: form.effort || null,
    permission: isLevelKept ? level : form.permission,
    skills: form.skills,
    mcpServers: form.mcpServers,
    icon: form.icon || null,
    color: form.color || null,
    displayName: form.displayName.trim() || null,
    title: form.title.trim() || null,
    starters: old && form.starters === startersText(old.starters) ? old.starters : starterLines(form.starters),
    subagents: form.subagents,
    strictMcp: form.strictMcp === (old?.strictMcp ?? false) ? old?.strictMcp ?? null : form.strictMcp,
    ...(old?.from !== undefined && { from: old.from }),
    ...(old?.project !== undefined && { project: old.project }),
    extra: old?.extra ?? {},
  };
  const isEmpty = Object.values(unimux).every((value) => value === null || (typeof value === 'object' && Object.keys(value).length === 0));
  return {
    name: form.name,
    description: form.description,
    tools: base && form.tools === toolsText(base.tools) ? base.tools : parseTools(form.tools),
    model: form.claudeModel || null,
    color: base?.color ?? null,
    instructions: form.instructions,
    unimux: isEmpty ? null : unimux,
    extra: form.extra,
  };
}

export const NAME_PROBLEM = 'Nazwa: małe litery, cyfry i myślniki (do 64 znaków)';
export const DESCRIPTION_PROBLEM = 'Opis: od 1 do 1024 znaków';
export const STARTERS_PROBLEM = 'Najwyżej 3 zadania, każde do 160 znaków';
export const TAKEN_PROBLEM = 'Agent o tej nazwie już istnieje';

/** What keeps the form from being saved, the rules of unimux-catalog. */
export function formProblems(form: AgentForm, takenNames: readonly string[]): MessageKey[] {
  const problems: MessageKey[] = [];
  if (!parseAgentRef(`unimux:${form.name}`)) problems.push(NAME_PROBLEM);
  else if (takenNames.includes(form.name)) problems.push(TAKEN_PROBLEM);
  if (!form.description.trim() || [...form.description].length > MAX_DESCRIPTION) problems.push(DESCRIPTION_PROBLEM);
  const starters = starterLines(form.starters);
  if (starters.length > MAX_STARTERS || starters.some((text) => [...text].length > MAX_STARTER)) problems.push(STARTERS_PROBLEM);
  return problems;
}

export const refForForm = (form: AgentForm, projectId: string): string => (
  form.scope === 'project' ? `project:${projectId}:${form.name}` : `${form.scope}:${form.name}`
);

const named = (model: string): string => (model === 'inherit' ? '' : model);

/** The model a session of the agent gets, '' for the default: Claude takes the file's own key first. */
export const agentModel = (form: AgentForm): string => (form.provider === FILE_PROVIDER && named(form.claudeModel)) || named(form.model);

/** Another model, with the effort chosen for it: that of the last one may be none of its levels. */
export const withModel = (form: AgentForm, model: string, effort = ''): AgentForm => (
  form.provider === FILE_PROVIDER ? { ...form, claudeModel: model, model: '', effort } : { ...form, model, effort }
);

/** A model of one provider and its effort mean nothing to another. */
export const withProvider = (form: AgentForm, provider: ProviderId): AgentForm => (
  provider === form.provider ? form : { ...form, provider, model: '', effort: '' }
);

/** What the user reads as the one sentence about an agent: its title when the file has one, else the description. */
export const purposeOf = (form: AgentForm): string => (form.title.trim() ? form.title : form.description);

/** Changes the sentence where it was read from. Instructions that say just the same follow it. */
export function withPurpose(form: AgentForm, text: string): AgentForm {
  const purpose = text.trim();
  const instructions = form.instructions.trim() === purposeOf(form).trim() ? purpose : form.instructions;
  return form.title.trim() ? { ...form, title: purpose.replace(/\s+/g, ' '), instructions } : { ...form, description: purpose, instructions };
}

/** The name the user reads in the form: the one to show, else that of the file. */
export const nameOf = (form: AgentForm): string => form.displayName.trim() || form.name;

/** A free name for a copy: `reviewer-2`. */
export function copyName(name: string, takenNames: readonly string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'agent';
  for (let n = 2; ; n++) {
    const copy = `${base.slice(0, MAX_NAME - `-${n}`.length).replace(/-+$/, '')}-${n}`;
    if (!takenNames.includes(copy)) return copy;
  }
}

export interface SkillNotes {
  /** Turned off. */
  off: string[];
  /** Not in the open project. */
  elsewhere: string[];
  /** Of the open project alone, for an agent that runs in others too: each of those has its own skill of that name, or none. */
  onlyHere: string[];
  /** Links lead them out of the project. */
  outside: string[];
}

/** The chosen skills an agent does not get, or not everywhere. `isOfProject`: the agent belongs to the open project. */
export function skillNotes(chosen: readonly string[], skills: readonly SkillEntry[], isOfProject: boolean): SkillNotes {
  const notes: SkillNotes = { off: [], elsewhere: [], onlyHere: [], outside: [] };
  for (const name of chosen) {
    const here = skills.filter((skill) => skill.name === name);
    // Of two equal names the user's comes first.
    const used = here.find((skill) => skill.enabled && skill.scope === 'user') ?? here.find((skill) => skill.enabled);
    if (!here.length) notes.elsewhere.push(name);
    else if (!used) notes.off.push(name);
    else if (used.problems.some((problem) => problem.code === 'leadsOutside')) notes.outside.push(name);
    else if (used.scope === 'project' && !isOfProject) notes.onlyHere.push(name);
  }
  return notes;
}
