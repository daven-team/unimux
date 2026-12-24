/** Turns an item of the gallery into what the editors write, and tells whether the user has it already. */
import type { AgentDefinition, AgentEntry } from '../../../shared/catalog';
import { translate } from '../../../shared/i18n';
import { LANGUAGES, type Language } from '../../../shared/languages';
import type { ProviderId } from '../../../shared/providers';
import type { Snippet } from '../../../shared/types';
import type { Step, Workflow } from '../../../shared/workflows';
import { copyName, definitionFromForm, formFromEntry } from '../catalog/agentForm';
import type { StarterStep } from './content/workflows';
import type { StarterAgent, StarterFlow, StarterPrompt } from './types';

/** `displayName`, the job and the first tasks are for the user, so they are written in the language of the app; the rest is for the agents. */
export const agentDefinition = (item: StarterAgent, name: string, displayName: string, provider: ProviderId, language: Language): AgentDefinition => (
  definitionFromForm({
    ...formFromEntry(null, { provider, permission: 'ask' }),
    name, displayName, description: item.description, instructions: item.instructions, skills: [...item.skills], icon: item.icon, color: item.color,
    title: translate(language, item.job), starters: item.starters.map((text) => translate(language, text)).join('\n'),
  }, null)
);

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

/** What the steps do, without who does them. */
const stepTexts = (steps: readonly Step[]): string => JSON.stringify(steps.map((step) => {
  switch (step.kind) {
    case 'prompt': return [step.kind, step.template.trim(), step.outputs.trim()];
    case 'condition': return [step.kind, step.expr.trim()];
    case 'branch': return [step.kind, step.expr.trim(), stepTexts(step.thenSteps), stepTexts(step.elseSteps)];
    case 'script': return [step.kind, step.id];
    default: return [step.kind, step.text.trim()];
  }
}));

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((name) => b.includes(name));

/**
 * The user's own agent that says and may do the same, whatever its name and its provider. One of the project does not count: its
 * file may come from somebody else.
 */
export const addedAgent = (item: StarterAgent, entries: readonly AgentEntry[]): AgentEntry | undefined => entries.find(({ scope, def }) => (
  (scope === 'unimux' || scope === 'user') && def.instructions.trim() === item.instructions && def.description === item.description
  && def.tools === null && def.unimux?.permission === 'ask' && sameList(def.unimux.skills, item.skills)
  && def.unimux.mcpServers.length === 0 && def.unimux.subagents.length === 0 && !def.unimux.strictMcp
));

/** The prompt of the library with the same text, in any language: the user may have changed the language since. One that is only in another project is out of sight here. */
export const addedPrompt = (item: StarterPrompt, snippets: readonly Snippet[], projectId: string | null): Snippet | undefined => snippets.find((snippet) => (
  (!snippet.projectId || snippet.projectId === projectId) && LANGUAGES.some(({ code: language }) => item.texts[language] === snippet.text.trim())
));

export function addedWorkflow(item: StarterFlow, workflows: readonly Workflow[]): Workflow | undefined {
  const texts = LANGUAGES.map(({ code: language }) => stepTexts(workflowSteps(item, language, '')));
  return workflows.find(({ steps, inProjectFolder }) => inProjectFolder === item.flow.inProjectFolder && texts.includes(stepTexts(steps)));
}

/** The name itself, or the first free one after it: `reviewer-2`. */
export const freeAgentName = (name: string, taken: readonly string[]): string => (taken.includes(name) ? copyName(name, taken) : name);
