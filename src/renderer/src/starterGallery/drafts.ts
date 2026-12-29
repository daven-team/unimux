/** Turns an item of the gallery into what the editors write, and tells whether the user has it already. */
import type { AgentEntry } from '../../../shared/catalog';
import { LANGUAGES, type Language } from '../../../shared/languages';
import type { Snippet } from '../../../shared/types';
import type { Step, Workflow } from '../../../shared/workflows';
import { copyName } from '../catalog/agentForm';
import type { StarterStep } from './content/workflows';
import type { StarterAgent, StarterFlow, StarterPrompt } from './types';

/** `agentRef` answers every step that asks an agent. */
export function workflowSteps({ flow }: StarterFlow, language: Language, agentRef: string): Step[] {
  const made = (steps: readonly StarterStep[]): Step[] => steps.map((step): Step => {
    const { title, text = '' } = flow.texts[language][step.id];
    switch (step.kind) {
      case 'prompt': return { kind: step.kind, id: step.id, title, target: { kind: 'agent', agentRef }, template: text, outputs: step.outputs };
      case 'condition': return { kind: step.kind, id: step.id, title, expr: step.expr };
      case 'branch': return { kind: step.kind, id: step.id, title, expr: step.expr, thenSteps: made(step.thenSteps), elseSteps: made(step.elseSteps) };
      default: return { kind: step.kind, id: step.id, title, text };
    }
  });
  return made(flow.steps);
}

/** A workflow that is not saved: version 0 without an id. */
export const workflowDraft = (item: StarterFlow, language: Language, agentRef: string, name: string, projectId: string): Workflow => ({
  id: '', name, projectId, version: 0, steps: workflowSteps(item, language, agentRef), trigger: 'manual', inputs: item.flow.inputs.map(({ name }) => name),
  ...(item.flow.inProjectFolder ? { inProjectFolder: true } : {}), updatedAt: 0,
});

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((name) => b.includes(name));

/**
 * The user's own agent that says and may do the same, whatever its name and its provider. The gallery wrote the level `ask` into its
 * agents before; now it leaves the level to the user's own default. One of the project does not count: its
 * file may come from somebody else.
 */
export const addedAgent = (item: StarterAgent, entries: readonly AgentEntry[]): AgentEntry | undefined => entries.find(({ scope, def }) => (
  (scope === 'unimux' || scope === 'user') && def.instructions.trim() === item.instructions && def.description === item.description
  && def.tools === null && def.unimux !== null && (def.unimux.permission === null || def.unimux.permission === 'ask') && sameList(def.unimux.skills, item.skills)
  && def.unimux.mcpServers.length === 0 && def.unimux.subagents.length === 0 && !def.unimux.strictMcp
));

/**
 * The user's own agent that came from this ready one, also when its words were changed since: it is not offered a second time. One
 * made before the files had the mark `from` is known by its description, which no two ready ones share.
 */
export const agentFrom = (item: StarterAgent, entries: readonly AgentEntry[]): AgentEntry | undefined =>
  addedAgent(item, entries) ?? entries.find(({ scope, def }) => scope === 'unimux' && (def.unimux?.from ? def.unimux.from === item.id : def.description === item.description));

/** The prompt of the library with the same text, in any language: the user may have changed the language since. One that is only in another project is out of sight here. */
export const addedPrompt = (item: StarterPrompt, snippets: readonly Snippet[], projectId: string | null): Snippet | undefined => snippets.find((snippet) => (
  (!snippet.projectId || snippet.projectId === projectId) && LANGUAGES.some(({ code: language }) => item.texts[language] === snippet.text.trim())
));

/** The name itself, or the first free one after it: `reviewer-2`. */
export const freeAgentName = (name: string, taken: readonly string[]): string => (taken.includes(name) ? copyName(name, taken) : name);
