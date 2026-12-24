/** The fields of one step of a workflow, at the right of the editor. */
import type { AgentEntry } from '../../../shared/catalog';
import type { PromptTarget, Step } from '../../../shared/workflows';
import { useI18n } from '../i18n';
import { Field, Input, SegmentedControl, Textarea } from '../ui';
import { AgentSelect, ProfileSelect, usualAgent, usualProfile } from './agentChoice';
import { scriptText, STEP_KINDS } from './workflowForm';

const OUTPUT_TYPES = 'text, number, int, yes/no, list, a|b|c';
const OPERATORS = '== != < > contains and or not';

/** A new target of a prompt; before the agents were read it is Claude. */
export const usualTarget = (kind: PromptTarget['kind'], agents: readonly AgentEntry[] | null): PromptTarget =>
  (kind === 'cell' ? { kind, profileId: usualProfile() } : { kind, agentRef: agents === null ? 'builtin:claude' : usualAgent(agents) });

/** The last target of each kind that a step had in the editor, by "<kind>:<step id>": a look at the other kind loses no choice. */
export type LastTargets = Map<string, PromptTarget>;

interface Props {
  step: Step;
  /** `null` until they were read. */
  agents: readonly AgentEntry[] | null;
  lastTargets: LastTargets;
  onChange: (step: Step) => void;
}

function PromptFields({ step, agents, lastTargets, onChange }: Props & { step: Extract<Step, { kind: 'prompt' }> }) {
  const { tr } = useI18n();
  const { target } = step;
  const switchTo = (kind: PromptTarget['kind']) => {
    lastTargets.set(`${target.kind}:${step.id}`, target);
    onChange({ ...step, target: lastTargets.get(`${kind}:${step.id}`) ?? usualTarget(kind, agents) });
  };
  return (
    <>
      <section className="routine-form__part">
        <h4 className="routine-form__label">{tr('Kto to robi')}</h4>
        <SegmentedControl
          ariaLabel={tr('Kto to robi')}
          value={target.kind}
          options={[{ value: 'agent', label: tr('Agent'), testId: 'workflow-target-agent' }, { value: 'cell', label: tr('Profil CLI'), testId: 'workflow-target-cell' }]}
          onChange={switchTo}
        />
      </section>
      {target.kind === 'agent' ? (
        <Field label={tr('Agent')} hint={tr('Agent robi swoje kroki jednego uruchomienia w tym samym wątku.')}>
          <AgentSelect agents={agents} value={target.agentRef} testId="workflow-agent" onChange={(agentRef) => onChange({ ...step, target: { kind: 'agent', agentRef } })} />
        </Field>
      ) : (
        <Field label={tr('Profil CLI')} hint={tr('Krok dostaje nową komórkę w siatce „{name}”.', { name: tr('Przepływy') })}>
          <ProfileSelect value={target.profileId} testId="workflow-profile" onChange={(profileId) => onChange({ ...step, target: { kind: 'cell', profileId } })} />
        </Field>
      )}
      <Field label={tr('Polecenie dla agenta')} hint={tr('Zmienne wstawisz jako {example}.', { example: `{{${tr('zmienna')}}}` })}>
        <Textarea value={step.template} rows={5} autoGrow maxRows={14} testId="workflow-template" onChange={(template) => onChange({ ...step, template })} />
      </Field>
      {target.kind === 'agent' && (
        <Field
          label={tr('Odpowiedzi (nazwa: typ)')}
          hint={tr('Każda w osobnym wierszu; w kolejnych krokach są zmiennymi. Typy: {types}. Pytajnik po nazwie oznacza odpowiedź opcjonalną.', { types: OUTPUT_TYPES })}
        >
          <Textarea className="routine-form__mono" value={step.outputs} rows={2} autoGrow spellCheck={false} placeholder={'risk: low|high\nsummary?: text'} testId="workflow-outputs" onChange={(outputs) => onChange({ ...step, outputs })} />
        </Field>
      )}
    </>
  );
}

export function StepForm({ step, agents, lastTargets, onChange }: Props) {
  const { tr } = useI18n();
  const conditionHint = tr('Operatory: {operators}. Teksty w cudzysłowie, np. {example}.', { operators: OPERATORS, example: 'risk == "high"' });
  let fields;
  switch (step.kind) {
    case 'prompt':
      fields = <PromptFields step={step} agents={agents} lastTargets={lastTargets} onChange={onChange} />;
      break;
    case 'condition':
    case 'branch':
      fields = (
        <Field
          label={tr('Warunek')}
          hint={`${tr(step.kind === 'condition' ? 'Gdy nie jest spełniony, uruchomienie kończy się na tym kroku.' : 'Od niego zależy, który blok kroków się wykona.')} ${conditionHint}`}
        >
          <Input className="routine-form__mono" value={step.expr} spellCheck={false} testId="workflow-expr" onChange={(expr) => onChange({ ...step, expr })} />
        </Field>
      );
      break;
    case 'approval':
    case 'notify':
      fields = (
        <Field label={tr(step.kind === 'approval' ? 'O co zapytać' : 'Treść powiadomienia')} hint={[tr('Zmienne wstawisz jako {example}.', { example: `{{${tr('zmienna')}}}` }), step.kind === 'notify' && tr('Powiadomienie nie pojawi się, gdy powiadomienia są wyłączone, ani w godzinach ciszy.')].filter(Boolean).join(' ')}>
          <Textarea value={step.text} rows={3} autoGrow testId="workflow-text" onChange={(text) => onChange({ ...step, text })} />
        </Field>
      );
      break;
    case 'script':
      fields = (
        <>
          <Field label={tr('Skrypt')} hint={tr('Program i jego argumenty, każdy w osobnym wierszu. Działa w folderze projektu, za Twoją zgodą.')}>
            <Textarea
              className="routine-form__mono"
              value={scriptText(step.script)}
              rows={3}
              autoGrow
              spellCheck={false}
              placeholder={'node\ncheck.mjs'}
              testId="workflow-script"
              onChange={(text) => onChange({ ...step, script: { ...step.script, argv: text.split('\n') } })}
            />
          </Field>
          <Field label={tr('Zmienna na wynik (opcjonalna)')} hint={tr('Dostanie ostatni wiersz, który wypisze skrypt.')}>
            <Input className="routine-form__mono" value={step.output ?? ''} spellCheck={false} testId="workflow-output-var" onChange={(output) => onChange({ ...step, output })} />
          </Field>
        </>
      );
  }
  return (
    <>
      <Field label={tr('Nazwa kroku')}>
        <Input value={step.title} maxLength={120} placeholder={tr(STEP_KINDS[step.kind].label)} testId="workflow-step-title" onChange={(title) => onChange({ ...step, title })} />
      </Field>
      {fields}
    </>
  );
}
