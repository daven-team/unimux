/**
 * What starts a flow at a set time or by a webhook: a routine with the flow as its target. The one with the name of the flow is its
 * clock, set in the first node and shown in the row of the flow. Any other has a name the user gave it, and a row and a form of its own.
 */
import { LOCAL_ZONE } from '../../../../shared/scheduleText';
import type { Routine, RoutineTarget, Schedule } from '../../../../shared/routines';
import { ROUTINE_LIMITS } from '../../../../shared/routines';
import type { Workflow } from '../../../../shared/workflows';

const isOf = (target: RoutineTarget, workflowId: string): boolean => target.kind === 'workflow' && target.workflowId === workflowId;

type Named = Pick<Workflow, 'id' | 'name'>;

export const clockOf = <T extends Routine>(routines: readonly T[], { id, name }: Named): T | undefined =>
  (id ? routines.find((routine) => isOf(routine.target, id) && routine.name === name) : undefined);

/** The routines that start a flow besides its clock. */
export const othersOf = <T extends Routine>(routines: readonly T[], flow: Named): T[] => {
  const clock = clockOf(routines, flow);
  return flow.id ? routines.filter((routine) => routine !== clock && isOf(routine.target, flow.id)) : [];
};

/** The flow whose clock the routine is. */
export const flowOfClock = <T extends Named>(routine: Routine, routines: readonly Routine[], workflows: readonly T[]): T | undefined => {
  const { target } = routine;
  const flow = target.kind === 'workflow' ? workflows.find(({ id }) => id === target.workflowId) : undefined;
  return flow && clockOf(routines, flow)?.id === routine.id ? flow : undefined;
};

/** The routines without the clocks of the flows of the list: such a flow has one row, not two. */
export const withoutClocks = <T extends Routine>(routines: readonly T[], workflows: readonly Named[]): T[] =>
  routines.filter((routine) => !flowOfClock(routine, routines, workflows));

/** What the list has for a routine: for a clock its flow, else the routine itself. */
export const rowOf = (routineId: string, routines: readonly Routine[], workflows: readonly Named[]): string => {
  const routine = routines.find(({ id }) => id === routineId);
  return (routine && flowOfClock(routine, routines, workflows)?.id) ?? routineId;
};

/** The clock of a flow as it is saved; a new one is off until the user turns it on. */
export const clockRoutine = ({ id: workflowId, projectId, name }: Workflow, schedule: Schedule, old: Routine | undefined): Routine => ({
  id: '', enabled: false, prompt: '', timezone: LOCAL_ZONE, missedPolicy: 'runOnce', limitPolicy: 'waitForReset', quiet: false,
  maxRunsPerDay: ROUTINE_LIMITS.runsPerDay, createdAt: 0, updatedAt: 0, ...old, name, schedule, target: { kind: 'workflow', workflowId, projectId },
});
