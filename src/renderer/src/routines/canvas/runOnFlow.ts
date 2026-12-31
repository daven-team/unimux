/** What a run says about each step of a flow, for its nodes and lines. */
import type { Step, WorkflowRunState, WorkflowStepRecord } from '../../../../shared/workflows';
import { isOpenRun } from '../runText';
import { allSteps } from '../workflowForm';

export interface StepState {
  /** `pending`: the run may still come to it. `skipped`: it did not and will not. */
  status: WorkflowStepRecord['status'] | 'pending' | 'skipped';
  record?: WorkflowStepRecord;
  /** The user has to answer. */
  isAsking: boolean;
}

const lastOf = (log: readonly WorkflowStepRecord[], isIt: (record: WorkflowStepRecord) => boolean): WorkflowStepRecord | undefined => [...log].reverse().find(isIt);

/** The last thing that a run did with a step: a run that went on after a failure has two records of one. */
export const recordOf = (run: Pick<WorkflowRunState, 'log'>, stepId: string): WorkflowStepRecord | undefined => lastOf(run.log, (record) => record.stepId === stepId);

/** The steps of one that the run does not come to any more: of a branch the block it did not take. */
function passedOver(run: WorkflowRunState): Set<string> {
  const gone = new Set<string>();
  for (const { step } of allSteps(run.steps)) {
    if (step.kind !== 'branch') continue;
    const taken = recordOf(run, step.id)?.output;
    if (typeof taken === 'boolean') for (const { step: inside } of allSteps(taken ? step.elseSteps : step.thenSteps)) gone.add(inside.id);
  }
  return gone;
}

/** Of a try of one step only that one has a state. Steps that came after the run began have none. */
export function stepStates(run: WorkflowRunState | null): ReadonlyMap<string, StepState> {
  if (!run) return new Map();
  const isOpen = isOpenRun(run);
  const gone = passedOver(run);
  const steps = allSteps(run.steps).filter(({ step }) => run.onlyStep === undefined || step.id === run.onlyStep);
  return new Map(steps.map(({ step }) => {
    const record = recordOf(run, step.id);
    const isAsking = run.status === 'waitingApproval' && run.currentStep === step.id && !run.readOnly;
    return [step.id, { status: record?.status ?? (isOpen && !gone.has(step.id) ? 'pending' : 'skipped'), record, isAsking }];
  }));
}

/** The step from which a failed run can go on. */
export const failedStep = (run: WorkflowRunState | null): string | null =>
  (run?.status === 'failed' && !run.readOnly ? lastOf(run.log, (record) => record.status === 'failed')?.stepId ?? null : null);

/** The run whose states a flow shows when the user chose none: the one that goes on, else the last one when it failed. `runs`: the newest first. */
export const usualRun = (runs: readonly WorkflowRunState[]): WorkflowRunState | null =>
  runs.find((run) => isOpenRun(run)) ?? (runs[0]?.status === 'failed' ? runs[0] : null);

/** Whether the run went from one step to the other. */
export const hasPassed = (states: ReadonlyMap<string, StepState>, from: string, to: string | null): boolean =>
  to !== null && states.get(to)?.record !== undefined && (from === 'trigger' || states.get(from)?.record !== undefined);

/** Every step of a kind that can be tried alone: the others have nothing to try out. */
export const canTry = ({ kind }: Step): boolean => kind !== 'approval' && kind !== 'notify';
