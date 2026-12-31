/** The fields of one step of a flow, in its node and beside the list: what it needs, and the rest under "Więcej". */
import type { ReactNode } from 'react';
import type { AgentEntry } from '../../../shared/catalog';
import type { PromptTarget, Step } from '../../../shared/workflows';
import { useI18n } from '../i18n';
import { Button, Field, Input, Textarea } from '../ui';
import { FormMore } from '../ui/DetailForm';
import { ModelLine, usualAgent, WhoSelect } from './agentChoice';
import { scriptText, STEP_KINDS } from './workflowForm';

const OUTPUT_TYPES = 'text, number, int, yes/no, list, a|b|c';
const OPERATORS = '== != < > contains and or not';

/** Whom a new prompt asks; before the agents were read it is Claude. */
export const usualTarget = (agents: readonly AgentEntry[] | null): PromptTarget => ({ kind: 'agent', agentRef: agents === null ? 'builtin:claude' : usualAgent(agents) });

interface Props {
  step: Step;
  /** `null` until they were read. */
  agents: readonly AgentEntry[] | null;
  /** What is wrong with the choice of the agent, and with the main field of the step. */
  whoError?: string;
  whatError?: string;
  onChange: (step: Step) => void;
  onRemove: () => void;
  /** Beside the button that removes it: what tries it. */
  children?: ReactNode;
}

export function StepForm({ step, agents, whoError, whatError, onChange, onRemove, children }: Props) {
  const { tr } = useI18n();
  const variable = tr('Zmienne wstawisz jako {example}.', { example: `{{${tr('zmienna')}}}` });
  let fields: ReactNode;
  /** What stands under "Więcej" beside the name of the step. */
  let more: ReactNode = null;
  let isMoreUsed = false;
  switch (step.kind) {
    case 'prompt': {
      const { target } = step;
      fields = (
        <>
          <div className="automation-form__part">
            <Field label={tr('Kto')} error={whoError}>
              <WhoSelect agents={agents} value={target} testId="workflow-agent" onChange={(who) => onChange({ ...step, target: who })} />
            </Field>
            {target.kind === 'agent' && <ModelLine agent={agents?.find(({ agentRef }) => agentRef === target.agentRef)} testId="workflow-model" />}
          </div>
          <Field label={tr('Co ma zrobić')} error={whatError} hint={variable}>
            <Textarea value={step.template} rows={5} autoGrow maxRows={14} placeholder={tr('Napisz, co ma zrobić.')} testId="workflow-template" onChange={(template) => onChange({ ...step, template })} />
          </Field>
        </>
      );
      if (target.kind === 'agent') {
        isMoreUsed = step.outputs.trim() !== '';
        more = (
          <Field
            label={tr('Odpowiedzi (nazwa: typ)')}
            hint={tr('Każda w osobnym wierszu; w kolejnych krokach są zmiennymi. Typy: {types}. Pytajnik po nazwie oznacza odpowiedź opcjonalną.', { types: OUTPUT_TYPES })}
          >
            <Textarea className="automation-form__mono" value={step.outputs} rows={2} autoGrow spellCheck={false} placeholder={'risk: low|high\nsummary?: text'} testId="workflow-outputs" onChange={(outputs) => onChange({ ...step, outputs })} />
          </Field>
        );
      }
      break;
    }
    case 'condition':
    case 'branch':
      fields = (
        <Field
          label={tr('Warunek')}
          error={whatError}
          hint={`${tr(step.kind === 'condition' ? 'Gdy nie jest spełniony, uruchomienie kończy się na tym kroku.' : 'Od niego zależy, który blok kroków się wykona.')} ${tr('Operatory: {operators}. Teksty w cudzysłowie, np. {example}.', { operators: OPERATORS, example: 'risk == "high"' })}`}
        >
          <Input className="automation-form__mono" value={step.expr} spellCheck={false} testId="workflow-expr" onChange={(expr) => onChange({ ...step, expr })} />
        </Field>
      );
      break;
    case 'approval':
    case 'notify':
      fields = (
        <Field label={tr(step.kind === 'approval' ? 'O co zapytać' : 'Treść powiadomienia')} error={whatError}>
          <Textarea value={step.text} rows={3} autoGrow placeholder={variable} testId="workflow-text" onChange={(text) => onChange({ ...step, text })} />
        </Field>
      );
      break;
    case 'script':
      fields = (
        <Field label={tr('Skrypt')} error={whatError} hint={tr('Program i jego argumenty, każdy w osobnym wierszu. Działa w folderze projektu, za Twoją zgodą.')}>
          <Textarea
            className="automation-form__mono"
            value={scriptText(step.script)}
            rows={3}
            autoGrow
            spellCheck={false}
            placeholder={'node\ncheck.mjs'}
            testId="workflow-script"
            onChange={(text) => onChange({ ...step, script: { ...step.script, argv: text.split('\n') } })}
          />
        </Field>
      );
      isMoreUsed = Boolean(step.output?.trim());
      more = (
        <Field label={tr('Zmienna na wynik (opcjonalna)')} hint={tr('Dostanie ostatni wiersz, który wypisze skrypt.')}>
          <Input className="automation-form__mono" value={step.output ?? ''} spellCheck={false} testId="workflow-output-var" onChange={(output) => onChange({ ...step, output })} />
        </Field>
      );
  }
  return (
    <>
      {fields}
      <FormMore changed={isMoreUsed} testId="workflow-step-more">
        <Field label={tr('Nazwa kroku')}>
          <Input value={step.title} maxLength={120} placeholder={tr(STEP_KINDS[step.kind].label)} testId="workflow-step-title" onChange={(title) => onChange({ ...step, title })} />
        </Field>
        {more}
      </FormMore>
      <div className="workflow-editor__foot">
        <Button variant="ghost" icon="trash" testId="workflow-step-remove" onClick={onRemove}>{tr('Usuń krok')}</Button>
        {children}
      </div>
    </>
  );
}
