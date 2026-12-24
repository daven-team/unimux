/** What the editor of a workflow does with its steps, and the way from a workflow to its form and back. */
import type { MessageKey } from '../../../shared/i18n';
import type { ScriptRef } from '../../../shared/routines';
import type { Step, StepKind, StepPath, Workflow, WorkflowTrigger } from '../../../shared/workflows';
import type { IconName } from '../ui/types';

/** In the order of the menu. */
export const STEP_KINDS: Readonly<Record<StepKind, { label: MessageKey; icon: IconName }>> = {
  prompt: { label: 'Polecenie dla agenta', icon: 'agent' },
  condition: { label: 'Warunek', icon: 'ok' },
  approval: { label: 'Zatwierdzenie', icon: 'user' },
  notify: { label: 'Powiadomienie', icon: 'bell' },
  script: { label: 'Skrypt', icon: 'terminal' },
  branch: { label: 'Rozgałęzienie', icon: 'branch' },
};

export type TriggerKind = 'manual' | 'routine' | 'wait';

/** Every trigger keeps its field, so a look at another one loses nothing. */
export interface WorkflowForm {
  name: string;
  trigger: TriggerKind;
  routineId: string;
  waitName: string;
  /** The names of the variables, separated by commas. Only a start by hand asks for them, so only then they are saved. */
  inputs: string;
  inProjectFolder: boolean;
  steps: Step[];
}

/** The two parts of a trigger; the name of a wait may have a colon in it. */
export function triggerParts(trigger: WorkflowTrigger): { kind: TriggerKind; name: string } {
  const colon = trigger.indexOf(':');
  return colon < 0 ? { kind: 'manual', name: '' } : { kind: trigger.slice(0, colon) as TriggerKind, name: trigger.slice(colon + 1) };
}

export function formFromWorkflow(workflow: Workflow): WorkflowForm {
  const { kind, name } = triggerParts(workflow.trigger);
  return {
    name: workflow.name,
    trigger: kind,
    routineId: kind === 'routine' ? name : '',
    waitName: kind === 'wait' ? name : '',
    inputs: workflow.inputs.join(', '),
    inProjectFolder: workflow.inProjectFolder === true,
    steps: workflow.steps,
  };
}

/** Every step with its place, in the order they are shown. */
export function allSteps(steps: readonly Step[], path: StepPath = []): { step: Step; path: StepPath }[] {
  return steps.flatMap((step, i) => {
    const at = [...path, i];
    const inside = step.kind === 'branch' ? [...allSteps(step.thenSteps, [...at, 'thenSteps']), ...allSteps(step.elseSteps, [...at, 'elseSteps'])] : [];
    return [{ step, path: at }, ...inside];
  });
}

export const pathOf = (steps: readonly Step[], id: string): StepPath | null => allSteps(steps).find(({ step }) => step.id === id)?.path ?? null;

export const stepAt = (steps: Step[], path: StepPath): Step | undefined => listAt(steps, path)[path[path.length - 1] as number];

/** The steps with the one of `step.id` replaced. */
export function replaceStep(steps: Step[], step: Step): Step[] {
  return steps.map((old) => {
    if (old.id === step.id) return step;
    return old.kind === 'branch' ? { ...old, thenSteps: replaceStep(old.thenSteps, step), elseSteps: replaceStep(old.elseSteps, step) } : old;
  });
}

/** The block that holds the step at `path`. */
function listAt(steps: Step[], path: StepPath): Step[] {
  const [index, block, ...rest] = path;
  const branch = steps[index as number];
  if (branch?.kind !== 'branch' || typeof block !== 'string') return steps;
  return listAt(branch[block], rest);
}

/** Where `moveStep` puts a step that goes one place up or down on the screen: also into a branch, through it and out of it. */
export function nextPlace(steps: Step[], path: StepPath, direction: 'up' | 'down'): StepPath | null {
  const list = path.slice(0, -1);
  const index = path[path.length - 1] as number;
  const siblings = listAt(steps, path);
  const block = list[list.length - 1];
  const branch = list.slice(0, -1);
  if (direction === 'down') {
    const next = siblings[index + 1];
    if (next) return next.kind === 'branch' ? [...list, index + 1, 'thenSteps', 0] : [...list, index + 2];
    if (block === 'thenSteps') return [...branch, 'elseSteps', 0];
    return block === 'elseSteps' ? [...branch.slice(0, -1), (branch[branch.length - 1] as number) + 1] : null;
  }
  const previous = siblings[index - 1];
  if (previous) return previous.kind === 'branch' ? [...list, index - 1, 'elseSteps', previous.elseSteps.length] : [...list, index - 1];
  if (block === 'elseSteps') return [...branch, 'thenSteps', listAt(steps, [...branch, 'thenSteps', 0]).length];
  return block === 'thenSteps' ? branch : null;
}

/** The program and its arguments, one in a line. */
export const scriptText = (script: ScriptRef): string => script.argv.join('\n');

/** The step as it is saved. `old`: the saved steps. */
function cleanStep(step: Step, old: readonly Step[]): Step {
  const title = step.title.trim();
  switch (step.kind) {
    // A CLI cell gives no typed answers, and its form does not show them.
    case 'prompt': return { ...step, title, outputs: step.target.kind === 'cell' ? '' : step.outputs };
    case 'script': {
      const { output, ...rest } = step;
      const known = old.find((other) => other.id === step.id);
      // Lines cannot show every argument (a line break inside, an empty one), and a changed script needs a new consent.
      const isSame = known?.kind === 'script' && scriptText(known.script) === scriptText(step.script);
      const argv = isSame ? known.script.argv : step.script.argv.map((line) => line.trim()).filter(Boolean);
      return { ...rest, title, script: { ...step.script, argv }, ...(output?.trim() ? { output: output.trim() } : {}) };
    }
    case 'branch': {
      const clean = (steps: Step[]) => steps.map((inside) => cleanStep(inside, old));
      return { ...step, title, thenSteps: clean(step.thenSteps), elseSteps: clean(step.elseSteps) };
    }
    default: return { ...step, title };
  }
}

function missingIn(step: Step): MessageKey | null {
  switch (step.kind) {
    case 'prompt':
      if (!step.template.trim()) return 'Polecenie jest wymagane.';
      return (step.target.kind === 'agent' ? step.target.agentRef : step.target.profileId) ? null : 'Wybierz agenta albo profil CLI.';
    case 'condition':
    case 'branch': return step.expr.trim() ? null : 'Niepoprawny warunek.';
    case 'script': return step.script.argv.length > 0 ? null : 'Skrypt jest wymagany.';
    default: return null;
  }
}

/**
 * The workflow the form describes, or the message key of what is missing and the step it is missing in. The rest is checked
 * by the app when it saves.
 */
export function workflowFromForm(form: WorkflowForm, old: Workflow): { workflow: Workflow } | { error: MessageKey; stepId?: string } {
  const name = form.name.trim();
  if (!name) return { error: 'Nazwa jest wymagana.' };
  let trigger: WorkflowTrigger = 'manual';
  if (form.trigger === 'routine') {
    if (!form.routineId) return { error: 'Wybierz zadanie z harmonogramu.' };
    trigger = `routine:${form.routineId}`;
  } else if (form.trigger === 'wait') {
    if (!form.waitName.trim()) return { error: 'Podaj nazwę oczekiwania.' };
    trigger = `wait:${form.waitName.trim()}`;
  }
  const saved = allSteps(old.steps).map(({ step }) => step);
  const steps = form.steps.map((step) => cleanStep(step, saved));
  for (const { step } of allSteps(steps)) {
    const error = missingIn(step);
    if (error) return { error, stepId: step.id };
  }
  const inputs = form.trigger === 'manual' ? [...new Set(form.inputs.split(/[\s,]+/).filter(Boolean))] : [];
  const { inProjectFolder: _, ...rest } = old;
  return { workflow: { ...rest, name, trigger, inputs, steps, ...(form.inProjectFolder ? { inProjectFolder: true as const } : {}) } };
}

const MAX_HINT = 160;

/** What the workflow says about a start variable: the first line that names it, with a gap in its place. */
export function variableHint(steps: readonly Step[], name: string): string | undefined {
  const place = new RegExp(`\\{\\{ *${name} *\\}\\}`, 'g');
  for (const { step } of allSteps(steps)) {
    const text = step.kind === 'prompt' ? step.template : 'text' in step ? step.text : '';
    const line = text.split('\n').find((part) => part.search(place) >= 0)?.trim();
    if (line === undefined) continue;
    const hint = line.replace(place, '...');
    if (/\p{L}/u.test(hint) && hint.length <= MAX_HINT) return hint;
  }
  return undefined;
}
