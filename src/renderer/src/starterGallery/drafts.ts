/** Turns an item of the gallery into what the editors write, and tells whether the user has it already. */
import type { AgentDefinition, AgentEntry } from '../../../shared/catalog';
import { LANGUAGES, type Language } from '../../../shared/languages';
import type { ProviderId } from '../../../shared/providers';
import type { Snippet } from '../../../shared/types';
import type { Step, Workflow } from '../../../shared/workflows';
import { copyName, definitionFromForm, formFromEntry } from '../catalog/agentForm';
import type { StarterAgent, StarterFlow, StarterPrompt } from './types';

export const agentDefinition = ({ description, instructions, skills }: StarterAgent, name: string, provider: ProviderId): AgentDefinition => (
  definitionFromForm({ ...formFromEntry(null, { provider, permission: 'ask' }), name, description, instructions, skills: [...skills] }, null)
);

/** `agentRef` answers every step that asks an agent. */
export function workflowSteps({ flow }: StarterFlow, language: Language, agentRef: string): Step[] {
  return flow.steps.map((step): Step => {
    const { title, text = '' } = flow.texts[language][step.id];
    if (step.kind === 'prompt') return { kind: 'prompt', id: step.id, title, target: { kind: 'agent', agentRef }, template: text, outputs: step.outputs };
    return step.kind === 'condition' ? { kind: 'condition', id: step.id, title, expr: step.expr } : { kind: 'approval', id: step.id, title, text };
  });
}

/** A workflow that is not saved: version 0 without an id. */
export const workflowDraft = (item: StarterFlow, language: Language, agentRef: string, name: string, projectId: string): Workflow => ({
  id: '', name, projectId, version: 0, steps: workflowSteps(item, language, agentRef), trigger: 'manual', inputs: [...item.flow.inputs], updatedAt: 0,
});

/** What the steps do, without who does them. */
const stepTexts = (steps: readonly Step[]): string => JSON.stringify(steps.map((step) => {
  if (step.kind === 'prompt') return [step.kind, step.template.trim(), step.outputs.trim()];
  if (step.kind === 'condition') return [step.kind, step.expr.trim()];
  return step.kind === 'approval' ? [step.kind, step.text.trim()] : [step.kind, step.id];
}));

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((name) => b.includes(name));

/** The user's own agent that says and may do the same, whatever its name and its provider. */
export const addedAgent = (item: StarterAgent, entries: readonly AgentEntry[]): AgentEntry | undefined => entries.find(({ scope, def }) => (
  scope !== 'builtin' && def.instructions.trim() === item.instructions && def.description === item.description
  && sameList(def.unimux?.skills ?? [], item.skills) && def.unimux?.permission === 'ask'
));

/** The prompt of the library with the same text, in any language: the user may have changed the language since. */
export const addedPrompt = (item: StarterPrompt, snippets: readonly Snippet[]): Snippet | undefined =>
  snippets.find(({ text }) => LANGUAGES.some(({ code: language }) => item.texts[language] === text.trim()));

export function addedWorkflow(item: StarterFlow, workflows: readonly Workflow[]): Workflow | undefined {
  const texts = LANGUAGES.map(({ code: language }) => stepTexts(workflowSteps(item, language, '')));
  return workflows.find(({ steps }) => texts.includes(stepTexts(steps)));
}

/** The name itself, or the first free one after it: `reviewer-2`. */
export const freeAgentName = (name: string, taken: readonly string[]): string => (taken.includes(name) ? copyName(name, taken) : name);

/** The title itself, or the first free one after it: `Review (2)`. */
export function freeTitle(title: string, taken: readonly string[]): string {
  let free = title;
  for (let n = 2; taken.includes(free); n++) free = `${title} (${n})`;
  return free;
}
