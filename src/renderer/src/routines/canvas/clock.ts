/** What starts a flow at a set time or by a webhook: a routine with the flow as its target. One flow has at most one. */
import { LOCAL_ZONE } from '../../../../shared/scheduleText';
import type { Routine, RoutineTarget, Schedule } from '../../../../shared/routines';
import { ROUTINE_LIMITS } from '../../../../shared/routines';
import type { Workflow } from '../../../../shared/workflows';

const isOf = (target: RoutineTarget, workflowId: string): boolean => target.kind === 'workflow' && target.workflowId === workflowId;

/** The routine that starts a flow. */
export const clockOf = <T extends Routine>(routines: readonly T[], workflowId: string): T | undefined =>
  (workflowId ? routines.find(({ target }) => isOf(target, workflowId)) : undefined);

/** The routines without those that are the clock of a flow of the list: such a flow has one row, not two. */
export const withoutClocks = <T extends Routine>(routines: readonly T[], workflows: readonly Pick<Workflow, 'id'>[]): T[] =>
  routines.filter(({ target }) => !workflows.some(({ id }) => isOf(target, id)));

/** What the list has for a routine: for the clock of one of `workflows` that flow, else the routine itself. */
export const rowOf = (routineId: string, routines: readonly Routine[], workflows: readonly Pick<Workflow, 'id'>[]): string => {
  const target = routines.find(({ id }) => id === routineId)?.target;
  return target?.kind === 'workflow' && workflows.some(({ id }) => id === target.workflowId) ? target.workflowId : routineId;
};

/** The clock of a flow as it is saved; a new one is off until the user turns it on. */
export const clockRoutine = ({ id: workflowId, projectId, name }: Workflow, schedule: Schedule, old: Routine | undefined): Routine => ({
  id: '', enabled: false, prompt: '', timezone: LOCAL_ZONE, missedPolicy: 'runOnce', limitPolicy: 'waitForReset', quiet: false,
  maxRunsPerDay: ROUTINE_LIMITS.runsPerDay, createdAt: 0, updatedAt: 0, ...old, name, schedule, target: { kind: 'workflow', workflowId, projectId },
});
