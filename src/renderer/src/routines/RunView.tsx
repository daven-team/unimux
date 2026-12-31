/** One run of a workflow: how it goes, step by step, and the question of the approval it waits for. */
import { useEffect, useRef, useState } from 'react';
import type { Step, WorkflowRunState, WorkflowStepRecord } from '../../../shared/workflows';
import { findCell } from '../../../shared/state';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Button, Callout, Field, Icon, IconButton, Item, Textarea } from '../ui';
import { showCellAnywhere } from '../waiting';
import { useBroughtUp } from './openRuns';
import { pageWords } from './pageWords';
import { recordOf, type StepState } from './canvas/runOnFlow';
import { showRunThread } from './routineActions';
import { RunState } from './RunState';
import { answerProblems, cellWaitText, isOpenRun, outputText, runTime, stepLook, workflowRunLook } from './runText';
import { answerApproval } from './workflowActions';
import { allSteps, STEP_KINDS } from './workflowForm';

const CELL = 'cell:';
/** The error of a run whose agent did not answer as the step asked (`BAD_ANSWER` in `unimux-routines/src/runner.rs`). */
const BAD_ANSWER = 'Agent nie podał odpowiedzi w oczekiwanym formacie.';

interface ShownStep { step: Step; depth: number; record: WorkflowStepRecord | undefined }

/** The steps in their order. Of a branch only the block it took: before it decides nobody knows which one. A try of one step has that one. */
function shownSteps(steps: readonly Step[], run: WorkflowRunState, depth = 0): ShownStep[] {
  if (run.onlyStep !== undefined) return allSteps(steps).filter(({ step }) => step.id === run.onlyStep).map(({ step }) => ({ step, depth: 0, record: recordOf(run, step.id) }));
  return steps.flatMap((step) => {
    const record = recordOf(run, step.id);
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
  if (!worker.startsWith(CELL)) return <Button size="sm" variant="ghost" testId={testId} onClick={() => void showRunThread(worker)}>{tr('Otwórz czat')}</Button>;
  const cellId = worker.slice(CELL.length);
  return findCell(state, cellId) && <Button size="sm" variant="ghost" testId={testId} onClick={() => showCellAnywhere(cellId)}>{tr('Pokaż komórkę')}</Button>;
}

/** The step whose question the run waits for, and its words. */
export function askingStep(run: WorkflowRunState): { step: Step; output: unknown } | undefined {
  if (run.status !== 'waitingApproval' || run.readOnly) return undefined;
  const asking = shownSteps(run.steps, run).find(({ step }) => step.id === run.currentStep);
  return asking && { step: asking.step, output: asking.record?.output };
}

/** The question of a run, first in the open row of its automation: what it asks, a comment and the two answers. */
export function Approval({ run, step, output }: { run: WorkflowRunState; step: Step; output: unknown }) {
  const { tr } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  // The answer takes the question away with its button: the keyboard then goes to the row.
  useEffect(() => {
    const asked = box.current;
    const row = asked?.closest('.automation');
    return () => queueMicrotask(() => {
      if (asked && !asked.isConnected && row?.isConnected && document.activeElement === document.body) row.querySelector<HTMLElement>('.automation__main')?.focus({ preventScroll: true });
    });
  }, []);
  const [note, setNote] = useState('');
  const [isBusy, setBusy] = useState(false);
  const id = `${run.runId}-${step.id}`;
  async function answer(approve: boolean): Promise<void> {
    setBusy(true);
    await answerApproval(run.runId, step.id, approve, note);
    setBusy(false);
  }
  return (
    <div ref={box} role="group" aria-label={step.title.trim() || tr(STEP_KINDS[step.kind].label)} className="workflow-approval" data-testid={`workflow-approval-${id}`}>
      {/* Focusable: a notification of the question opens the page here. */}
      <p className="workflow-approval__text" tabIndex={-1}>{outputText(output, tr) || (step.kind === 'approval' ? step.text : '')}</p>
      <Field label={tr('Komentarz (opcjonalny)')}>
        <Textarea value={note} rows={1} autoGrow testId={`workflow-note-${id}`} onChange={setNote} />
      </Field>
      <div className="workflow-approval__actions">
        <Button disabled={isBusy} testId={`workflow-reject-${id}`} onClick={() => void answer(false)}>{tr('Odmów')}</Button>
        <Button variant="primary" disabled={isBusy} testId={`workflow-approve-${id}`} onClick={() => void answer(true)}>{tr('Zezwól')}</Button>
      </div>
    </div>
  );
}

function StepLine({ run, step, depth, record }: ShownStep & { run: WorkflowRunState }) {
  const { tr, errorText } = useI18n();
  const status = record?.status ?? (isOpenRun(run) ? 'pending' : 'skipped');
  const { icon, label } = STEP_KINDS[step.kind];
  const output = outputText(record?.output, tr);
  const isAsking = run.status === 'waitingApproval' && run.currentStep === step.id;
  const waits = isAsking && !run.readOnly;
  return (
    <li className="workflow-run-step" data-testid={`workflow-run-step-${run.runId}-${step.id}`} data-status={status} data-depth={depth || undefined}>
      {/* That it waits for the user is said on the row, whose question stands above. */}
      <Item
        media={<Icon name={icon} size={16} />}
        title={step.title.trim() || tr(label)}
        meta={<>
          {record && <WorkerButton run={run} step={step} />}
          {!waits && <RunState look={isAsking ? { state: 'permission' } : stepLook(status)} status={status} />}
        </>}
      />
      {output && !waits && <div className="workflow-run-step__text">{output}</div>}
      {record?.folder && <div className="workflow-run-step__text" data-testid={`workflow-run-folder-${run.runId}-${step.id}`}>{tr('Skrypt działał w folderze {path}.', { path: record.folder })}</div>}
      {!run.readOnly && <CellNote run={run} step={step} />}
      {record?.note && <div className="workflow-run-step__text">{noteText(run, record, tr, errorText)}</div>}
    </li>
  );
}

type Words = ReturnType<typeof useI18n>;
/** A message key, what the user wrote, what the system said, or why the answers of the agent were not taken. */
const noteText = (run: WorkflowRunState, { note = '', status }: WorkflowStepRecord, tr: Words['tr'], errorText: Words['errorText']): string =>
  (run.error === BAD_ANSWER && status === 'failed' ? answerProblems(note, tr) : errorText(pageWords(note)));

/** Why a step of a run failed, in one text; the run itself says it when the step does not. */
export function useFailure(run: WorkflowRunState | null, record: WorkflowStepRecord | undefined): string | null {
  const { tr, errorText } = useI18n();
  if (!run || record?.status !== 'failed') return null;
  return record.note ? noteText(run, record, tr, errorText) : errorText(pageWords(run.error ?? ''));
}

/** What a run did at one step, above the form of the step: the question it asks, what it brought or why it failed, and what can be done now. */
export function StepResult({ run, step, state: { record, isAsking }, onRetry, isRetrying }: { run: WorkflowRunState; step: Step; state: StepState; onRetry?: () => void; isRetrying?: boolean }) {
  const { tr } = useI18n();
  const failure = useFailure(run, record);
  if (!record) return null;
  if (isAsking) return <Approval key={run.runId} run={run} step={step} output={record.output} />;
  const output = outputText(record.output, tr);
  return (
    <div className="workflow-result" data-testid={`workflow-result-${step.id}`}>
      {failure !== null && <Callout tone="danger">{failure}</Callout>}
      {output && <div className="workflow-result__text">{output}</div>}
      {record.status === 'rejected' && record.note && <div className="workflow-result__text">{record.note}</div>}
      {record.folder && <div className="workflow-result__text">{tr('Skrypt działał w folderze {path}.', { path: record.folder })}</div>}
      {!run.readOnly && <CellNote run={run} step={step} />}
      <div className="workflow-result__actions">
        <WorkerButton run={run} step={step} />
        {onRetry && <Button size="sm" icon="refresh" loading={isRetrying} testId={`workflow-retry-${step.id}`} onClick={onRetry}>{tr('Ponów od tego kroku')}</Button>}
      </div>
    </div>
  );
}

/** What a run did, step by step. */
export function RunSteps({ run }: { run: WorkflowRunState }) {
  const { tr, errorText } = useI18n();
  return (
    <>
      {run.readOnly && <p className="automation-quiet">{tr('To uruchomienie zapisała nowsza wersja unimux.')}</p>}
      {run.error && <Callout tone="danger" testId={`workflow-run-error-${run.runId}`}>{errorText(pageWords(run.error))}</Callout>}
      <ol className="workflow-run__steps">
        {shownSteps(run.steps, run).map((shown) => <StepLine key={shown.step.id} run={run} {...shown} />)}
      </ol>
    </>
  );
}

const noteOf = ({ onlyStep, waitsFor }: WorkflowRunState, tr: Words['tr']): string =>
  [onlyStep !== undefined && tr('Tylko ten krok'), waitsFor?.kind === 'pauseEnd' && tr('Czeka na koniec pauzy automatyzacji')].filter(Boolean).join(' \u00b7 ');

/** What else a run is, beside its state. */
export function RunNote({ run }: { run: WorkflowRunState }) {
  const { tr } = useI18n();
  const note = noteOf(run, tr);
  return note && <p className="automation-quiet" data-testid={`workflow-run-note-${run.runId}`}>{note}</p>;
}

/**
 * `isNewest`: its steps are shown at first. Those of a run that goes on are always shown at first. `isWanted`: the user came for
 * this run, so it has the keyboard.
 */
export function RunView({ run, isNewest = true, isWanted = false }: { run: WorkflowRunState; isNewest?: boolean; isWanted?: boolean }) {
  const { tr, language } = useI18n();
  const [choice, setChoice] = useState<boolean | null>(null);
  const isOpen = isOpenRun(run);
  const isShown = choice ?? (isOpen || isNewest);
  const time = runTime(run.startedAt, language);
  const stepsId = `workflow-run-steps-${run.runId}`;
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => { if (isWanted) setChoice(true); }, [isWanted]);
  useBroughtUp(row, isWanted, 'button', isShown);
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
        {/* What an open one does is said on the row. */}
        <RunState look={isOpen ? { state: 'rest' } : workflowRunLook(run)} status={run.status} at={run.startedAt} testId={`workflow-run-status-${run.runId}`} />
        <span className="workflow-run__note">{noteOf(run, tr)}</span>
      </div>
      {isShown && (
        <div id={stepsId} className="workflow-run__body">
          <RunSteps run={run} />
        </div>
      )}
    </li>
  );
}
