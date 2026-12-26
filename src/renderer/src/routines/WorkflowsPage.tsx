/** The Workflows page (rail page `workflows`, a lazy chunk): the workflows of the active project and the runs of one of them. */
import { useEffect, useRef, useState } from 'react';
import type { RoutineView } from '../../../shared/routines';
import type { Workflow, WorkflowRunState } from '../../../shared/workflows';
import { useI18n } from '../i18n';
import { openGallery } from '../starterGallery/openGallery';
import { ShelfHost } from '../starterGallery/ShelfHost';
import { toast, useStore } from '../store';
import { Button, Callout, Dialog, EmptyState, Field, IconButton, Input, openMenuAt, Skeleton, useConfirm } from '../ui';
import { forgetWanted, useBroughtUp, useWantedRun } from './openRuns';
import { setRoutinesOn, useRoutineData, useRoutinesOn } from './routineActions';
import { RunBadge, RunView } from './RunView';
import { isOpenRun, runTime } from './runText';
import {
  duplicateWorkflow, newWorkflow, removeWorkflow, restoreWorkflow, saveWorkflow, startWorkflow, type SaveAnswer,
} from './workflowActions';
import { WorkflowEditor } from './WorkflowEditor';
import { triggerParts, variableHint } from './workflowForm';
import './routines.css';

/** Asks for the variables a run starts with. */
function VariablesDialog({ workflow, onStart, onClose }: { workflow: Workflow; onStart: (vars: Record<string, string>) => Promise<boolean>; onClose: () => void }) {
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
      title={tr('Uruchom: {name}', { name: workflow.name })}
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
      <form id="workflow-vars" className="routine-form" onSubmit={(e) => { e.preventDefault(); void start(); }}>
        {workflow.inputs.map((name) => (
          <Field key={name} label={name} hint={variableHint(workflow.steps, name)}>
            <Input value={vars[name]} testId={`workflow-var-${name}`} onChange={(value) => setVars((now) => ({ ...now, [name]: value }))} />
          </Field>
        ))}
      </form>
    </Dialog>
  );
}

function VersionsDialog({ workflow, onClose }: { workflow: Workflow; onClose: () => void }) {
  const { tr, language } = useI18n();
  const { data: versions, failed } = useRoutineData(() => window.mc.workflows.versions(workflow.id), workflow.id);
  const [isBusy, setBusy] = useState(false);
  async function restore(older: Workflow): Promise<void> {
    setBusy(true);
    if (await restoreWorkflow(older)) onClose();
    else setBusy(false);
  }
  let content;
  if (versions === null) content = failed ? <p className="schedule-note">{tr('Nie udało się wczytać tego widoku.')}</p> : <Skeleton lines={3} />;
  else if (versions.length === 0) content = <p className="schedule-note">{tr('Nie ma starszych wersji.')}</p>;
  else {
    content = (
      <>
        <p className="schedule-note">{tr('Przywrócona wersja zostaje zapisana jako najnowsza.')}</p>
        <ul className="workflow-versions">
          {versions.map((older) => (
            <li key={older.version} className="workflow-versions__row">
              <span className="workflow-versions__text">
                <span>{tr('Wersja {version}', { version: older.version })} {'\u00b7'} {older.name}</span>
                <span className="schedule-note">{runTime(older.updatedAt, language)}</span>
              </span>
              <Button size="sm" disabled={isBusy} testId={`workflow-restore-${older.version}`} onClick={() => void restore(older)}>{tr('Przywróć')}</Button>
            </li>
          ))}
        </ul>
      </>
    );
  }
  return <Dialog open title={tr('Wersje: {name}', { name: workflow.name })} testId="dialog-workflow-versions" onClose={onClose}>{content}</Dialog>;
}

/** What starts a workflow. */
function useTriggerText(routines: readonly RoutineView[] | null): (workflow: Workflow) => string {
  const { tr } = useI18n();
  return ({ trigger }) => {
    const { kind, name } = triggerParts(trigger);
    if (kind === 'manual') return tr('Ręcznie');
    if (kind === 'wait') return tr('Po oczekiwaniu {name}', { name });
    // Until the routines were read the name is not known.
    return routines === null ? tr('Po zadaniu harmonogramu') : tr('Po zadaniu harmonogramu: {name}', { name: routines.find((routine) => routine.id === name)?.name ?? `(${tr('Usunięte zadanie')})` });
  };
}

interface RowProps {
  workflow: Workflow;
  trigger: string;
  lastRun: WorkflowRunState | undefined;
  isSelected: boolean;
  /** The user came for this workflow. */
  isWanted: boolean;
  onSelect: () => void;
  onRun: () => Promise<void>;
  onEdit: () => void;
  onVersions: () => void;
}

function WorkflowRow({ workflow, trigger, lastRun, isSelected, isWanted, onSelect, onRun, onEdit, onVersions }: RowProps) {
  const { tr, language } = useI18n();
  const confirm = useConfirm();
  const [isStarting, setStarting] = useState(false);
  const { id, name, version } = workflow;
  const row = useRef<HTMLLIElement>(null);
  useBroughtUp(row, isWanted, 'button');

  async function start(): Promise<void> {
    setStarting(true);
    await onRun();
    setStarting(false);
  }
  async function remove(): Promise<void> {
    if (await confirm({
      title: tr('Usunąć „{name}”?', { name }),
      message: tr('Starsze wersje i historia uruchomień też zostaną usunięte, a trwające uruchomienie zostanie anulowane. Wątki i komórki zostają.'),
      confirmLabel: tr('Usuń'),
      tone: 'danger',
    })) await removeWorkflow(id);
  }
  const openMenu = (button: HTMLElement) => openMenuAt(button, [
    { id: 'edit', label: tr('Edytuj'), icon: 'edit', testId: 'workflow-menu-edit', onSelect: onEdit },
    { id: 'duplicate', label: tr('Duplikuj'), icon: 'duplicate', testId: 'workflow-menu-duplicate', onSelect: () => void duplicateWorkflow(workflow) },
    { id: 'versions', label: tr('Wersje'), icon: 'history', disabled: version < 2, testId: 'workflow-menu-versions', onSelect: onVersions },
    { separator: true },
    { id: 'remove', label: tr('Usuń'), icon: 'trash', danger: true, testId: 'workflow-menu-remove', onSelect: () => void remove() },
  ]);

  return (
    <li ref={row} className="routine-row workflow-row" data-testid={`workflow-row-${id}`} data-selected={isSelected || undefined}>
      <div className="routine-row__main">
        <button type="button" className="routine-row__text workflow-row__pick" aria-pressed={isSelected} data-testid={`workflow-pick-${id}`} onClick={onSelect}>
          <span className="routine-row__name">{name}</span>
          <span className="routine-row__line">{trigger}</span>
          {lastRun && (
            <span className="routine-row__line">
              <span>{tr('Ostatnie: {time}', { time: runTime(lastRun.startedAt, language) })}</span>
              <RunBadge run={lastRun} testId={`workflow-status-${id}`} />
            </span>
          )}
        </button>
        <div className="routine-row__actions">
          <Button size="sm" icon="play" loading={isStarting} testId={`workflow-run-${id}`} onClick={() => void start()}>{tr('Uruchom')}</Button>
          <IconButton icon="edit" size="sm" label={`${tr('Edytuj')}: ${name}`} testId={`workflow-edit-${id}`} onClick={onEdit} />
          <IconButton icon="more-horizontal" size="sm" label={`${tr('Więcej akcji')}: ${name}`} aria-haspopup="menu" testId={`workflow-menu-${id}`} onClick={(e) => openMenu(e.currentTarget)} />
        </div>
      </div>
    </li>
  );
}

type OpenDialog = { kind: 'edit' | 'run' | 'versions'; workflow: Workflow };

export function WorkflowsPage() {
  const { tr } = useI18n();
  const areRoutinesOn = useRoutinesOn();
  const projectId = useStore((st) => st.s.activeProjectId);
  const { data, failed, reload } = useRoutineData(async () => ({ projectId, workflows: projectId ? await window.mc.workflows.list(projectId) : [] }), projectId ?? '');
  const { data: allRuns } = useRoutineData(() => window.mc.workflows.runs(), '', 'workflows:run');
  const { data: routines } = useRoutineData(() => window.mc.routines.list(), '');
  const triggerText = useTriggerText(routines);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const wanted = useWantedRun();
  // The answer for the last project stays until the one for this project is there.
  const workflows = data?.projectId === projectId ? data.workflows : null;
  const isRunGone = wanted?.runId !== undefined && allRuns !== null && !allRuns.some((run) => run.runId === wanted.runId);
  // Its runs went with it, and nothing tells the list of runs so.
  const isWorkflowGone = wanted !== null && wanted.projectId === projectId && workflows !== null
    && !workflows.some((workflow) => workflow.id === wanted.workflowId);
  useEffect(() => {
    if (!wanted) return;
    setChosenId(wanted.workflowId);
    if (!isRunGone && !isWorkflowGone) return;
    toast(tr(isWorkflowGone ? 'Tego przepływu pracy już nie ma.' : 'Tego uruchomienia już nie ma.'), 'error');
    forgetWanted();
  }, [wanted, isRunGone, isWorkflowGone, tr]);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const closeDialog = () => setDialog(null);

  const runsOf = (id: string): WorkflowRunState[] => allRuns?.filter((run) => run.workflowId === id) ?? [];
  // Without a choice: the one that may wait for the user.
  const selected = workflows?.find((workflow) => workflow.id === chosenId) ?? workflows?.find((workflow) => runsOf(workflow.id).some(isOpenRun)) ?? workflows?.[0];
  const runs = selected ? runsOf(selected.id) : [];
  const needsRoutines = !areRoutinesOn && workflows?.some((workflow) => workflow.trigger !== 'manual');

  async function start(workflow: Workflow, vars: Record<string, string>): Promise<boolean> {
    const hasStarted = await startWorkflow(workflow.id, vars);
    if (hasStarted) setChosenId(workflow.id);
    return hasStarted;
  }
  async function run(workflow: Workflow): Promise<void> {
    if (workflow.inputs.length > 0) setDialog({ kind: 'run', workflow });
    else await start(workflow, {});
  }
  async function save(workflow: Workflow): Promise<SaveAnswer> {
    const answer = await saveWorkflow(workflow);
    if (answer.workflow) setChosenId(answer.workflow.id);
    return answer;
  }

  return (
    <div className="schedule-page" data-testid="workflows-page">
      <header className="schedule-head">
        <h1 className="schedule-title">{tr('Przepływy pracy')}</h1>
        {/* An empty page has it in the middle. */}
        {workflows?.length !== 0 && <Button icon="layout" testId="workflows-gallery" onClick={() => openGallery('workflows')}>{tr('Gotowe przepływy pracy')}</Button>}
        <Button
          variant="primary"
          icon="plus"
          disabled={!projectId}
          title={projectId ? undefined : tr('Najpierw dodaj projekt')}
          testId="workflow-new"
          onClick={() => { if (projectId) setDialog({ kind: 'edit', workflow: newWorkflow(projectId) }); }}
        >
          {tr('Nowy przepływ pracy')}
        </Button>
      </header>
      {needsRoutines && (
        <Callout tone="warning" testId="workflows-opt-in" actions={<Button variant="primary" testId="workflows-turn-on" onClick={() => setRoutinesOn(true)}>{tr('Włącz harmonogram')}</Button>}>
          {tr('Bez harmonogramu przepływy pracy nie uruchomią się same.')} {tr('Harmonogram uruchamia agentów bez Ciebie i zużywa Twoją subskrypcję.')}
        </Callout>
      )}
      {workflows === null && (failed
        ? <EmptyState icon="warning" title={tr('Nie udało się wczytać tego widoku.')} actions={<Button testId="workflows-retry" onClick={reload}>{tr('Spróbuj ponownie')}</Button>} />
        : <Skeleton lines={4} />)}
      {workflows?.length === 0 && (
        <EmptyState icon="workflows" title={tr('Nie ma jeszcze przepływów pracy')} description={tr('Przepływ pracy prowadzi agentów krok po kroku: z warunkami, skryptami i Twoim zatwierdzeniem.')} actions={<Button testId="workflows-empty-gallery" onClick={() => openGallery('workflows')}>{tr('Gotowe przepływy pracy')}</Button>} testId="workflows-empty" />
      )}
      {workflows !== null && workflows.length > 0 && (
        <ul className="schedule-routines" aria-label={tr('Przepływy pracy')}>
          {workflows.map((workflow) => (
            <WorkflowRow
              key={workflow.id}
              workflow={workflow}
              trigger={triggerText(workflow)}
              lastRun={runsOf(workflow.id)[0]}
              isSelected={workflow.id === selected?.id}
              isWanted={wanted?.workflowId === workflow.id && wanted.runId === undefined}
              onSelect={() => setChosenId(workflow.id)}
              onRun={() => run(workflow)}
              onEdit={() => setDialog({ kind: 'edit', workflow })}
              onVersions={() => setDialog({ kind: 'versions', workflow })}
            />
          ))}
        </ul>
      )}
      {selected && (
        <section className="schedule-section" aria-labelledby="workflow-runs-title">
          <h2 id="workflow-runs-title" className="schedule-section__title">{tr('Uruchomienia: {name}', { name: selected.name })}</h2>
          {runs.length === 0
            ? <p className="schedule-note">{tr('Nie ma jeszcze uruchomień')}</p>
            : <ul className="workflow-runs">{runs.map((entry, i) => <RunView key={entry.runId} run={entry} isNewest={i === 0} isWanted={entry.runId === wanted?.runId} />)}</ul>}
        </section>
      )}
      {dialog?.kind === 'edit' && <WorkflowEditor workflow={dialog.workflow} onSave={save} onClose={closeDialog} />}
      {dialog?.kind === 'run' && <VariablesDialog workflow={dialog.workflow} onStart={(vars) => start(dialog.workflow, vars)} onClose={closeDialog} />}
      {dialog?.kind === 'versions' && <VersionsDialog workflow={dialog.workflow} onClose={closeDialog} />}
      <ShelfHost kind="workflows" />
    </div>
  );
}

export default WorkflowsPage;
