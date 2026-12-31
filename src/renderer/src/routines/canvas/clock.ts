/** A flow that starts by the clock is a routine with the flow as its target. */
import { LOCAL_ZONE } from '../../../../shared/scheduleText';
import type { Routine, RoutineTarget, Schedule } from '../../../../shared/routines';
import { ROUTINE_LIMITS } from '../../../../shared/routines';
import type { Workflow } from '../../../../shared/workflows';

/** Off until the app can start a flow from a routine; then "O porze" stands among what starts a flow. */
export const HAS_CLOCK: boolean = false;

const isOf = (target: RoutineTarget, workflowId: string): boolean => target.kind === 'workflow' && target.workflowId === workflowId;

/** The routine that starts a flow. */
export const clockOf = <T extends Routine>(routines: readonly T[], workflowId: string): T | undefined =>
  (workflowId ? routines.find(({ target }) => isOf(target, workflowId)) : undefined);

/** The routines without those that are the clock of a flow of the list: such a flow has one row, not two. */
export const withoutClocks = <T extends Routine>(routines: readonly T[], workflows: readonly Pick<Workflow, 'id'>[], hasClock = HAS_CLOCK): T[] =>
  (hasClock ? routines.filter(({ target }) => !workflows.some(({ id }) => isOf(target, id))) : [...routines]);

/** The clock of a flow as it is saved; a new one is off until the user turns it on. */
export const clockRoutine = ({ id: workflowId, projectId, name }: Workflow, schedule: Schedule, old: Routine | undefined): Routine => ({
  id: '', enabled: false, prompt: '', timezone: LOCAL_ZONE, missedPolicy: 'runOnce', limitPolicy: 'waitForReset', quiet: false,
  maxRunsPerDay: ROUTINE_LIMITS.runsPerDay, createdAt: 0, updatedAt: 0, ...old, name, schedule, target: { kind: 'workflow', workflowId, projectId },
});
