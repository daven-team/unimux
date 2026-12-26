/** What the editor of a workflow does with its steps, and the way from a workflow to its form and back. */
import type { MessageKey } from '../../../shared/i18n';
import type { ScriptRef } from '../../../shared/routines';
import type { Step, StepKind, StepPath, Workflow, WorkflowTrigger } from '../../../shared/workflows';
import type { IconName } from '../ui/types';
import { nameFromPrompt } from './routineForm';

export const STEP_KINDS: Readonly<Record<StepKind, { label: MessageKey; icon: IconName }>> = {
  prompt: { label: 'Agent', icon: 'agent' },
  approval: { label: 'Moja zgoda', icon: 'user' },
  notify: { label: 'Powiadomienie', icon: 'bell' },
  condition: { label: 'Jeśli', icon: 'ok' },
  branch: { label: 'Rozgałęzienie', icon: 'branch' },
  script: { label: 'Skrypt', icon: 'terminal' },
};
/** The groups of the menu that adds a step: what most need, then the rest. */
export const STEP_MENU: readonly (readonly StepKind[])[] = [['prompt', 'approval', 'notify'], ['condition', 'branch', 'script']];

export type TriggerKind = 'manual' | 'routine' | 'wait';

/** Every trigger keeps its field, so a look at another one loses nothing. */
export interface WorkflowForm {
  name: string;
  trigger: TriggerKind;
  routineId: string;
  waitName: string;
  /** Names of start variables that no step says (`foundVariables` has those), separated by commas. */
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
    inputs: workflow.inputs.filter((name) => !foundVariables(workflow.steps).includes(name)).join(', '),
    inProjectFolder: workflow.inProjectFolder === true,
    steps: workflow.steps,
  };
}

/** What a condition compares, without its texts in quotation marks. */
const QUOTED = /"[^"]*"|'[^']*'/g;
const WORD = /(?<![\w.])[A-Za-z_]\w*/g;
/** One word in the brackets that is no name of a variable: the agent would get it as it stands here. */
const ANY_PLACE = /\{\{ *([\p{L}\p{N}_-]+) *\}\}/gu;
const PLACE = /\{\{ *([A-Za-z_][A-Za-z0-9_]*) *\}\}/g;
/** Words of the language of the conditions, which cannot name a variable (`is_variable_name` in `unimux-routines/src/condition.rs`). */
const RESERVED = new Set(['and', 'or', 'not', 'contains', 'yes', 'no', 'true', 'false']);

/** The names of the answers that a step declares. */
const answersOf = (step: Step): string[] => {
  if (step.kind === 'script') return step.output?.trim() ? [step.output.trim()] : [];
  if (step.kind !== 'prompt' || step.target.kind === 'cell') return [];
  return step.outputs.split('\n').flatMap((line) => { const name = line.split(':')[0].trim().replace(/\s*\?$/, ''); return line.includes(':') && name ? [name] : []; });
};

const textOf = (step: Step): string => (step.kind === 'prompt' ? step.template : 'text' in step ? step.text : '');

/** The names that a step uses, in its text or in its condition. */
const namesIn = (step: Step): string[] => ('expr' in step
  ? step.expr.replace(QUOTED, ' ').match(WORD) ?? []
  : [...textOf(step).matchAll(PLACE)].map(([, name]) => name));

/** The variables that the steps want and no step before gives: a start by hand asks for them. */
export function foundVariables(steps: readonly Step[]): string[] {
  const given = new Set<string>();
  const found = new Set<string>();
  for (const { step } of allSteps(steps)) {
    for (const name of namesIn(step)) if (!given.has(name) && !RESERVED.has(name.toLowerCase())) found.add(name);
    for (const name of answersOf(step)) given.add(name);
  }
  return [...found];
}

/** What a start by hand asks for: the found ones and the ones named besides; those that were there keep their places. */
export function startVariables(steps: readonly Step[], typed: string, old: readonly string[]): string[] {
  const all = new Set([...foundVariables(steps), ...typed.split(/[\s,]+/).filter(Boolean)]);
  return [...old.filter((name) => all.has(name)), ...[...all].filter((name) => !old.includes(name))];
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

/** What is wrong and the field that has it; `what` is the main field of a step. */
export interface FormError { error: MessageKey; field: 'name' | 'routine' | 'wait' | 'who' | 'what'; stepId?: string }

function wrongIn(step: Step): FormError | null {
  const wrong = (error: MessageKey, field: 'who' | 'what' = 'what'): FormError => ({ error, field, stepId: step.id });
  for (const [, name] of textOf(step).matchAll(ANY_PLACE)) {
    if (!/^[A-Za-z_]\w*$/.test(name)) return wrong('Nazwa zmiennej zaczyna się od litery i ma tylko znaki a-z, cyfry i _.');
    if (RESERVED.has(name.toLowerCase())) return wrong('Niepoprawna nazwa zmiennej.');
  }
  switch (step.kind) {
    case 'prompt':
      if (!step.template.trim()) return wrong('Napisz, co ma zrobić.');
      return (step.target.kind === 'agent' ? step.target.agentRef : step.target.profileId) ? null : wrong('Wybierz, kto ma to zrobić.', 'who');
    case 'condition':
    case 'branch': return step.expr.trim() ? null : wrong('Niepoprawny warunek.');
    case 'script': return step.script.argv.length > 0 ? null : wrong('Skrypt jest wymagany.');
    default: return null;
  }
}

/** The workflow the form describes, or what is wrong and where. The rest is checked by the app when it saves. */
export function workflowFromForm(form: WorkflowForm, old: Workflow): { workflow: Workflow } | FormError {
  const name = form.name.trim() || suggestedName(form.steps);
  if (!name) return { error: 'Nazwa jest wymagana.', field: 'name' };
  let trigger: WorkflowTrigger = 'manual';
  if (form.trigger === 'routine') {
    if (!form.routineId) return { error: 'Wybierz automatyzację.', field: 'routine' };
    trigger = `routine:${form.routineId}`;
  } else if (form.trigger === 'wait') {
    if (!form.waitName.trim()) return { error: 'Podaj nazwę zdarzenia.', field: 'wait' };
    trigger = `wait:${form.waitName.trim()}`;
  }
  const saved = allSteps(old.steps).map(({ step }) => step);
  const steps = form.steps.map((step) => cleanStep(step, saved));
  for (const { step } of allSteps(steps)) {
    const wrong = wrongIn(step);
    if (wrong) return wrong;
  }
  const inputs = form.trigger === 'manual' ? startVariables(steps, form.inputs, old.inputs) : [];
  const { inProjectFolder: _, ...rest } = old;
  return { workflow: { ...rest, name, trigger, inputs, steps, ...(form.inProjectFolder ? { inProjectFolder: true as const } : {}) } };
}

/** The first words that an agent gets, as the name of a flow that has none. */
export function suggestedName(steps: readonly Step[]): string {
  const first = allSteps(steps).find(({ step }) => step.kind === 'prompt')?.step;
  return first?.kind === 'prompt' ? nameFromPrompt(first.template) : '';
}

const MAX_HINT = 160;

/** What the workflow says about a start variable: the first line that names it, with a gap in its place. */
export function variableHint(steps: readonly Step[], name: string): string | undefined {
  const place = new RegExp(`\\{\\{ *${name} *\\}\\}`, 'g');
  for (const { step } of allSteps(steps)) {
    const line = textOf(step).split('\n').find((part) => part.search(place) >= 0)?.trim();
    if (line === undefined) continue;
    const hint = line.replace(place, '...');
    if (/\p{L}/u.test(hint) && hint.length <= MAX_HINT) return hint;
  }
  return undefined;
}
