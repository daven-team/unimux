/** The small dialogs of the page of automations: a new one in the user's own words, what a run starts with, and older versions. */
import { useState } from 'react';
import type { Workflow } from '../../../shared/workflows';
import { useI18n } from '../i18n';
import { Button, Dialog, Field, Input, Skeleton } from '../ui';
import { AskForm } from './RequestRows';
import { useRoutineData } from './routineActions';
import { runTime } from './runText';
import { restoreWorkflow } from './workflowActions';
import { variableHint } from './workflowForm';

export function AskDialog({ projectId, known, onClose }: { projectId: string; known: readonly string[]; onClose: () => void }) {
  const { tr } = useI18n();
  return (
    <Dialog open title={tr('Nowa automatyzacja')} testId="dialog-automation-ask" onClose={onClose}>
      <AskForm projectId={projectId} known={known} onSent={onClose} />
    </Dialog>
  );
}

/** Asks for the variables a run starts with. */
export function VariablesDialog({ workflow, onStart, onClose }: { workflow: Workflow; onStart: (vars: Record<string, string>) => Promise<boolean>; onClose: () => void }) {
  const { tr } = useI18n();
  const [vars, setVars] = useState<Record<string, string>>(() => Object.fromEntries(workflow.inputs.map((name) => [name, ''])));
  const [isBusy, setBusy] = useState(false);
  async function start(): Promise<void> {
    if (isBusy) return;
    setBusy(true);
    if (await onStart(vars)) onClose();
    else setBusy(false);
  }
  return (
    <Dialog
      open
      size="sm"
      title={workflow.name}
      testId="dialog-workflow-vars"
      onClose={onClose}
      dismissable={!isBusy}
      footer={(
        <>
          <Button disabled={isBusy} onClick={onClose}>{tr('Anuluj')}</Button>
          <Button variant="primary" type="submit" form="workflow-vars" loading={isBusy} testId="workflow-start">{tr('Uruchom')}</Button>
        </>
      )}
    >
      <form id="workflow-vars" className="automation-form" onSubmit={(e) => { e.preventDefault(); void start(); }}>
        {workflow.inputs.map((name) => (
          <Field key={name} label={name} hint={variableHint(workflow.steps, name)}>
            <Input value={vars[name]} testId={`workflow-var-${name}`} onChange={(value) => setVars((now) => ({ ...now, [name]: value }))} />
          </Field>
        ))}
      </form>
    </Dialog>
  );
}

/** The older versions by the time they were saved; the one taken back becomes the newest. */
export function VersionsDialog({ workflow, onClose }: { workflow: Workflow; onClose: () => void }) {
  const { tr, language } = useI18n();
  const { data: versions, failed } = useRoutineData(() => window.mc.workflows.versions(workflow.id), workflow.id);
  const [isBusy, setBusy] = useState(false);
  async function restore(older: Workflow): Promise<void> {
    setBusy(true);
    if (await restoreWorkflow(older)) onClose();
    else setBusy(false);
  }
  let content;
  if (versions === null) content = failed ? <p className="automation-quiet">{tr('Nie udało się wczytać tego widoku.')}</p> : <Skeleton lines={3} />;
  else if (versions.length === 0) content = <p className="automation-quiet">{tr('Nie ma starszych wersji.')}</p>;
  else {
    content = (
      <ul className="automation-versions">
        {versions.map((older) => (
          <li key={older.version} className="automation-versions__row">
            <span className="automation-versions__text">
              <span>{runTime(older.updatedAt, language)}</span>
              <span className="automation-quiet">{[older.name, tr('Kroki: {count}', { count: older.steps.length })].join(' \u00b7 ')}</span>
            </span>
            <Button size="sm" disabled={isBusy} testId={`workflow-restore-${older.version}`} onClick={() => void restore(older)}>{tr('Przywróć')}</Button>
          </li>
        ))}
      </ul>
    );
  }
  return <Dialog open title={tr('Starsze wersje')} testId="dialog-workflow-versions" onClose={onClose}>{content}</Dialog>;
}
