/** One run of a workflow: how it goes, step by step, with the question of the approval it waits for. */
import { useEffect, useRef, useState } from 'react';
import type { Step, WorkflowRunState, WorkflowStepRecord } from '../../../shared/workflows';
import { findCell } from '../../../shared/state';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Badge, Button, Callout, Card, Field, Icon, IconButton, Textarea } from '../ui';
import { showCellAnywhere } from '../waiting';
import { useBroughtUp } from './openRuns';
import { showRunThread } from './routineActions';
import { answerProblems, cellWaitText, isOpenRun, outputText, runLook, runTime, STEP_LOOK, WORKFLOW_RUN_LOOK } from './runText';
import { answerApproval, cancelRun } from './workflowActions';
import { STEP_KINDS } from './workflowForm';

const CELL = 'cell:';
/** The error of a run whose agent did not answer as the step asked (`BAD_ANSWER` in `unimux-routines/src/runner.rs`). */
const BAD_ANSWER = 'Agent nie podał odpowiedzi w oczekiwanym formacie.';

export function RunBadge({ run, testId }: { run: WorkflowRunState; testId?: string }) {
  const { tr } = useI18n();
  const { text, tone } = runLook(run);
  return <Badge dot tone={tone} data-status={run.status} testId={testId}>{tr(text)}</Badge>;
}

interface ShownStep { step: Step; depth: number; record: WorkflowStepRecord | undefined }

/** The steps in their order. Of a branch only the block it took: before it decides nobody knows which one. */
function shownSteps(steps: readonly Step[], run: WorkflowRunState, depth = 0): ShownStep[] {
  return steps.flatMap((step) => {
    const record = run.log.find((entry) => entry.stepId === step.id);
    const inside = step.kind === 'branch' && typeof record?.output === 'boolean' ? (record.output ? step.thenSteps : step.elseSteps) : [];
    return [{ step, depth, record }, ...shownSteps(inside, run, depth + 1)];
  });
}

/** The thread, or "cell:<id>", that did a prompt. */
const workerOf = (run: WorkflowRunState, step: Step): string | undefined =>
  (step.kind === 'prompt' ? run.threadIds[step.target.kind === 'agent' ? step.target.agentRef : step.id] : undefined);

/** Why the prompt of the current step in a cell does not go on; a turn that works needs no word. */
function CellNote({ run, step }: { run: WorkflowRunState; step: Step }) {
  const { tr } = useI18n();
  const worker = run.status === 'waitingTurn' && run.currentStep === step.id && !run.waitsFor ? workerOf(run, step) : undefined;
  const cellId = worker?.startsWith(CELL) ? worker.slice(CELL.length) : '';
  const state = useStore((st) => st.s);
  const isWorking = useStore((st) => st.ui.statuses[cellId] === 'working');
  const cell = cellId ? findCell(state, cellId)?.cell : undefined;
  if (!cell) return null;
  const waits = cellWaitText(state, cell, tr);
  if (!waits && isWorking) return null;
  return (
    <div className="workflow-run-step__text" data-testid={`workflow-run-cell-${run.runId}-${step.id}`}>
      {waits ?? tr('Agent w komórce teraz nie pracuje. Jeśli o coś pyta, odpowiedz mu tam.')}
    </div>
  );
}

/** The thread or the cell that did a prompt. */
function WorkerButton({ run, step }: { run: WorkflowRunState; step: Step }) {
  const { tr } = useI18n();
  const state = useStore((st) => st.s);
  const worker = workerOf(run, step);
  if (!worker) return null;
  const testId = `workflow-thread-${run.runId}-${step.id}`;
  if (!worker.startsWith(CELL)) return <Button size="sm" variant="ghost" testId={testId} onClick={() => void showRunThread(worker)}>{tr('Pokaż wątek')}</Button>;
  const cellId = worker.slice(CELL.length);
  return findCell(state, cellId) && <Button size="sm" variant="ghost" testId={testId} onClick={() => showCellAnywhere(cellId)}>{tr('Pokaż komórkę')}</Button>;
}

function Approval({ run, step, text }: { run: WorkflowRunState; step: Step; text: string }) {
  const { tr } = useI18n();
  const [note, setNote] = useState('');
  const [isBusy, setBusy] = useState(false);
  const id = `${run.runId}-${step.id}`;
  async function answer(approve: boolean): Promise<void> {
    setBusy(true);
    await answerApproval(run.runId, step.id, approve, note);
    setBusy(false);
  }
  return (
    <Card className="workflow-approval" testId={`workflow-approval-${id}`}>
      {/* Focusable: a notification of the question opens the page here. */}
      <p className="workflow-approval__text" tabIndex={-1}>{text}</p>
      <Field label={tr('Komentarz (opcjonalny)')}>
        <Textarea value={note} rows={1} autoGrow testId={`workflow-note-${id}`} onChange={setNote} />
      </Field>
      <div className="workflow-approval__actions">
        <Button disabled={isBusy} testId={`workflow-reject-${id}`} onClick={() => void answer(false)}>{tr('Odrzuć krok')}</Button>
        <Button variant="primary" disabled={isBusy} testId={`workflow-approve-${id}`} onClick={() => void answer(true)}>{tr('Zatwierdź')}</Button>
      </div>
    </Card>
  );
}

function StepLine({ run, step, depth, record }: ShownStep & { run: WorkflowRunState }) {
  const { tr, errorText } = useI18n();
  const status = record?.status ?? (isOpenRun(run) ? 'pending' : 'skipped');
  const { icon, label } = STEP_KINDS[step.kind];
  const output = outputText(record?.output, tr);
  const isAsking = run.status === 'waitingApproval' && run.currentStep === step.id;
  const look = isAsking ? WORKFLOW_RUN_LOOK.waitingApproval : STEP_LOOK[status];
  const waits = isAsking && !run.readOnly;
  return (
    <li className="workflow-run-step" data-testid={`workflow-run-step-${run.runId}-${step.id}`} data-status={status} data-depth={depth || undefined}>
      <div className="workflow-run-step__head">
        <Icon name={icon} size={14} />
        <span className="workflow-run-step__title">{step.title.trim() || tr(label)}</span>
        <Badge tone={look.tone}>{tr(look.text)}</Badge>
        {record && <WorkerButton run={run} step={step} />}
      </div>
      {output && !waits && <div className="workflow-run-step__text">{output}</div>}
      {record?.folder && <div className="workflow-run-step__text" data-testid={`workflow-run-folder-${run.runId}-${step.id}`}>{tr('Skrypt działał w folderze {path}.', { path: record.folder })}</div>}
      {!run.readOnly && <CellNote run={run} step={step} />}
      {/* A message key, what the user wrote, or what the system said. */}
      {record?.note && <div className="workflow-run-step__text">{run.error === BAD_ANSWER && status === 'failed' ? answerProblems(record.note, tr) : errorText(record.note)}</div>}
      {waits && <Approval run={run} step={step} text={output || (step.kind === 'approval' ? step.text : '')} />}
    </li>
  );
}

/**
 * `isNewest`: its steps are shown at first. Those of a run that goes on are always shown at first. `isWanted`: the user came for
 * this run, so its question has the keyboard.
 */
export function RunView({ run, isNewest = true, isWanted = false }: { run: WorkflowRunState; isNewest?: boolean; isWanted?: boolean }) {
  const { tr, language, errorText } = useI18n();
  const [choice, setChoice] = useState<boolean | null>(null);
  const isOpen = isOpenRun(run);
  const isShown = choice ?? (isOpen || isNewest);
  const time = runTime(run.startedAt, language);
  const stepsId = `workflow-run-steps-${run.runId}`;
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => { if (isWanted) setChoice(true); }, [isWanted]);
  useBroughtUp(row, isWanted, run.status === 'waitingApproval' ? '.workflow-approval__text' : 'button', isShown);
  return (
    <li ref={row} className="workflow-run" data-testid={`workflow-run-row-${run.runId}`}>
      <div className="workflow-run__head">
        <IconButton
          icon={isShown ? 'chevron-down' : 'chevron-right'}
          size="sm"
          label={tr('Kroki uruchomienia: {time}', { time })}
          aria-expanded={isShown}
          aria-controls={isShown ? stepsId : undefined}
          testId={`workflow-run-toggle-${run.runId}`}
          onClick={() => setChoice(!isShown)}
        />
        <span className="workflow-run__time">{time}</span>
        <RunBadge run={run} testId={`workflow-run-status-${run.runId}`} />
        {run.waitsFor?.kind === 'limitReset' && run.waitsFor.at > Date.now() && <span className="workflow-run__note">{tr('Wznowienie: {time}', { time: runTime(run.waitsFor.at, language) })}</span>}
        <span className="workflow-run__note">{tr('Wersja {version}', { version: run.workflowVersion })}</span>
        {isOpen && !run.readOnly && <Button size="sm" testId={`workflow-cancel-${run.runId}`} onClick={() => void cancelRun(run.runId)}>{tr('Anuluj')}</Button>}
      </div>
      {isShown && (
        <div id={stepsId} className="workflow-run__body">
          {run.readOnly && <p className="schedule-note">{tr('To uruchomienie zapisała nowsza wersja unimux.')}</p>}
          {run.error && <Callout tone="danger" testId={`workflow-run-error-${run.runId}`}>{errorText(run.error)}</Callout>}
          <ol className="workflow-run__steps">
            {shownSteps(run.steps, run).map((shown) => <StepLine key={shown.step.id} run={run} {...shown} />)}
          </ol>
        </div>
      )}
    </li>
  );
}
