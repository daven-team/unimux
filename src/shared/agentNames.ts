/** What the user reads instead of the ref of an agent: the name its file gives it, and what tells two of one name apart. */
import type { AgentEntry } from './catalog';
import { agentName } from './conductor';
import type { MessageKey } from './i18n';
import { providerDisplayName, type ProviderNameSource } from './providers';

export const MAX_DISPLAY_NAME = 60;

/** A text of a file on one line, without the characters that nobody sees or that turn the text around, and never longer than `max`. */
export function shortLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  const chars = [...line];
  return chars.length <= max ? line : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

/** Whether `entry.def` holds what the file says; otherwise nothing of it may be shown, edited or copied. */
export const isReadable = (entry: AgentEntry): boolean => !entry.problems.some((p) => p.code === 'invalidFrontmatter' || p.code === 'tooLarge');

/** What the user calls it: its name in the language of the app, else the one its file gives it, else the one of the file. */
export const shownName = (entry: AgentEntry): string =>
  (isReadable(entry) && shortLine(entry.shown?.name ?? entry.def.unimux?.displayName ?? '', MAX_DISPLAY_NAME)) || agentName(entry.agentRef);

export interface NamedAgent {
  agentRef: string;
  name: string;
  /** Where the file is; a built-in agent has none. */
  scope?: 'unimux' | 'user' | 'project';
  /** The name of its project, where agents of several projects stand together. */
  project?: string;
}

export const namedAgent = (entry: AgentEntry, settings: ProviderNameSource): NamedAgent => (entry.scope === 'builtin'
  ? { agentRef: entry.agentRef, name: providerDisplayName(agentName(entry.agentRef), settings) }
  : { agentRef: entry.agentRef, name: shownName(entry), scope: entry.scope });

type Tr = (key: MessageKey) => string;

/** The file and the place of an agent when another one of `all` has the same name; a file is the only one of its name in its place. */
export function agentMark({ agentRef, name, scope, project }: NamedAgent, all: readonly NamedAgent[], tr: Tr): string | null {
  const key = name.toLowerCase();
  if (!scope || !all.some((other) => other.agentRef !== agentRef && other.name.toLowerCase() === key)) return null;
  const place = scope === 'unimux' ? 'unimux' : scope === 'user' ? tr('Dla mnie') : project ?? tr('Projekt');
  const file = agentName(agentRef);
  return file === name ? place : `${file}, ${place}`;
}

/** The name for a choice between agents: "Reviewer", or "Reviewer (reviewer-fast, unimux)" when there are two. */
export function agentLabel(agent: NamedAgent, all: readonly NamedAgent[], tr: Tr): string {
  const mark = agentMark(agent, all, tr);
  return mark === null ? agent.name : `${agent.name} (${mark})`;
}
