/** The ready workflows, over the page of the workflows (a lazy chunk): to read, and to begin one with. */
import { useState } from 'react';
import type { Step, Workflow } from '../../../shared/workflows';
import { freeTitle } from '../catalog/agentForm';
import { useI18n } from '../i18n';
import { AgentSelect, useAgents, usualAgent } from '../routines/agentChoice';
import { useRoutineData } from '../routines/routineActions';
import { saveWorkflow } from '../routines/workflowActions';
import { WorkflowEditor } from '../routines/WorkflowEditor';
import { STEP_KINDS } from '../routines/workflowForm';
import { useStore } from '../store';
import { Button, Field } from '../ui';
import { STARTER_WORKFLOWS } from './content';
import { addedWorkflow, workflowDraft, workflowSteps } from './drafts';
import { closeShelf } from './openGallery';
import { PreviewFrame, type PreviewProps } from './PreviewFrame';
import { ShelfDialog } from './ShelfDialog';
import type { StarterFlow } from './types';

function StepTexts({ steps }: { steps: readonly Step[] }) {
  const { tr } = useI18n();
  return (
    <ol className="starter-preview__steps">
      {steps.map((step) => (
        <li key={step.id}>
          <p className="starter-preview__step">{step.title} <span className="starter-preview__muted">({tr(STEP_KINDS[step.kind].label)})</span></p>
          {(step.kind === 'condition' || step.kind === 'branch') && <code>{step.expr}</code>}
          {(step.kind === 'approval' || step.kind === 'notify') && <p className="starter-preview__plain">{step.text}</p>}
          {step.kind === 'prompt' && (
            <>
              <p className="starter-preview__plain">{step.template}</p>
              <p className="starter-preview__plain starter-preview__muted">{tr('Odpowiedzi (nazwa: typ)')}{'\n'}{step.outputs}</p>
            </>
          )}
          {step.kind === 'branch' && ([['Jeśli', step.thenSteps], ['W przeciwnym razie', step.elseSteps]] as const).map(([label, inside]) => inside.length > 0 && (
            <div key={label}>
              <p className="starter-preview__muted starter-preview__line">{tr(label)}</p>
              <StepTexts steps={inside} />
            </div>
          ))}
        </li>
      ))}
    </ol>
  );
}

function FlowPreview({ item, workflows, projectId, onClose, onEdit }: PreviewProps<StarterFlow> & { workflows: readonly Workflow[]; onEdit: (draft: Workflow) => void }) {
  const { tr, language } = useI18n();
  const agents = useAgents(projectId ?? '');
  const [chosen, setChosen] = useState<string | null>(null);
  const agentRef = chosen ?? usualAgent(agents);
  const added = addedWorkflow(item, workflows);
  const steps = workflowSteps(item, language, agentRef);
  const names = workflows.map(({ name }) => name);
  return (
    <PreviewFrame
      item={item}
      onClose={onClose}
      added={added ? `${tr('Przepływy pracy')}: ${added.name}` : null}
      actions={added
        ? <Button variant="primary" testId="gallery-edit" onClick={() => closeShelf('workflows')}>{tr('Pokaż przepływy pracy')}</Button>
        : (
          <Button
            variant="primary"
            disabled={projectId === null || !agentRef}
            title={projectId === null ? tr('Wybierz folder, w którym mają pracować agenci') : undefined}
            testId="gallery-add"
            onClick={() => { if (projectId !== null) onEdit(workflowDraft(item, language, agentRef, freeTitle(tr(item.title), names), projectId)); }}
          >
            {tr('Otwórz w edytorze')}
          </Button>
        )}
      facts={[
        { label: 'Uprawnienia', value: tr('Uruchamiasz go ręcznie, a kroki mają uprawnienia wybranego agenta.') },
        ...(added ? [] : [{ label: 'Miejsce' as const, value: tr('Ten projekt. Nic się nie zapisze, dopóki nie zapiszesz go w edytorze.') }]),
        ...(item.flow.inProjectFolder ? [{ label: 'Folder' as const, value: tr('Zawsze folder projektu, bo sprawdza zmiany, których nie ma w commicie.') }] : []),
        ...(item.flow.inputs.length > 0 ? [{
          label: 'Zmienne' as const,
          value: item.flow.inputs.map(({ name, about }) => <span key={name} className="starter-preview__input"><code>{name}</code>: {tr(about)}</span>),
        }] : []),
      ]}
      textTitle="Kroki"
      text={<StepTexts steps={steps} />}
    >
      {projectId !== null && (
        <Field label={tr('Agent, który wykona kroki')}>
          <AgentSelect agents={agents} value={agentRef} onChange={setChosen} testId="gallery-agent" />
        </Field>
      )}
    </PreviewFrame>
  );
}

export default function WorkflowShelf() {
  const { tr } = useI18n();
  const projectId = useStore((st) => st.s.activeProjectId);
  const { data } = useRoutineData(async () => ({ projectId, workflows: projectId ? await window.mc.workflows.list(projectId) : [] }), projectId ?? '');
  const workflows = data?.projectId === projectId ? data.workflows : [];
  const [shown, setShown] = useState<StarterFlow | null>(null);
  const [draft, setDraft] = useState<Workflow | null>(null);
  const close = () => closeShelf('workflows');
  if (draft) return <WorkflowEditor workflow={draft} onSave={saveWorkflow} onClose={close} />;
  return (
    <>
      <ShelfDialog title={tr('Gotowe przepływy pracy')} items={STARTER_WORKFLOWS} isAdded={(item) => addedWorkflow(item, workflows) !== undefined} onShow={setShown} onClose={close} />
      {shown && <FlowPreview item={shown} workflows={workflows} projectId={projectId} onClose={() => setShown(null)} onEdit={setDraft} />}
    </>
  );
}
