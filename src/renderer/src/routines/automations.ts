/** What runs by itself: the tasks with a clock and the flows with steps as one list, and when the first of them turns them all on. */
import { useMemo } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import type { Routine, RoutineView } from '../../../shared/routines';
import type { Workflow, WorkflowRunState } from '../../../shared/workflows';
import { withoutClocks } from './canvas/clock';
import { useRoutineData, useRoutinesOn } from './routineActions';

/** Above the button that lets unimux start agents by itself; the question about an agent's proposal says the same (`WAKES` in `mcp_app/routines.rs`). */
export const WAKES: MessageKey = 'unimux uruchomi agenta sam, gdy jest włączony. Zużywa to Twoją subskrypcję.';

export interface Automations {
  routines: readonly Pick<Routine, 'id' | 'enabled'>[];
  workflows: readonly Pick<Workflow, 'id' | 'trigger'>[];
}

/** Whether one of them, other than `exceptId`, starts without the user. */
export const someStart = ({ routines, workflows }: Automations, exceptId?: string): boolean =>
  routines.some(({ id, enabled }) => enabled && id !== exceptId) || workflows.some(({ id, trigger }) => trigger !== 'manual' && id !== exceptId);

/**
 * Whether saving `next` lets the automations run: they are off, `next` starts by itself, which it did not before, and no other
 * one would wake with it. What the user paused, or never turned on, stays as it is.
 */
export function wakesWith(isOn: boolean, all: Automations, next: { id: string; startsItself: boolean }): boolean {
  if (isOn || !next.startsItself) return false;
  const didBefore = someStart({ routines: all.routines.filter(({ id }) => id === next.id), workflows: all.workflows.filter(({ id }) => id === next.id) });
  return !didBefore && !someStart(all, next.id);
}

/** The same for a form that is open; false until everything was read, so nothing wakes without the sentence that says so. */
export function useWakes(next: { id: string; startsItself: boolean }): boolean {
  const isOn = useRoutinesOn();
  const { data: routines } = useRoutineData(() => window.mc.routines.list(), '');
  const { data: workflows } = useRoutineData(() => window.mc.workflows.list(), '');
  return routines !== null && workflows !== null && wakesWith(isOn, { routines, workflows }, next);
}

export type Automation =
  | { kind: 'task'; id: string; projectId: string; routine: RoutineView }
  | { kind: 'steps'; id: string; projectId: string; workflow: Workflow };

export const waitsForUser = ({ status, readOnly }: WorkflowRunState): boolean => status === 'waitingApproval' && !readOnly;

/** `title` is the name of a project; the first group has none. */
export interface AutomationGroup { projectId: string | null; items: Automation[] }

/** What waits for the user, then what belongs to the project they are in, then the other projects in their order; a removed one last. */
export function groupAutomations(items: readonly Automation[], first: ReadonlySet<string>, activeId: string | null, projectIds: readonly string[]): AutomationGroup[] {
  const others = [...projectIds.filter((id) => id !== activeId), ...new Set(items.map(({ projectId }) => projectId).filter((id) => !projectIds.includes(id)))];
  const rest = items.filter(({ id }) => !first.has(id));
  return [
    { projectId: null, items: [...items.filter(({ id }) => first.has(id)), ...rest.filter(({ projectId }) => projectId === activeId)] },
    ...others.map((projectId): AutomationGroup => ({ projectId, items: rest.filter((item) => item.projectId === projectId) })),
  ].filter((group) => group.items.length > 0);
}

/**
 * Everything the page shows; `null` until it was read. The list waits for the runs too: they say which row stands first. When
 * only they cannot be read (`runsFailed`), it comes without them.
 */
export function useAutomations(day: string): { items: readonly Automation[] | null; routines: readonly RoutineView[]; workflows: readonly Workflow[]; runs: readonly WorkflowRunState[] | null; failed: boolean; runsFailed: boolean; reload: () => void } {
  const tasks = useRoutineData(() => window.mc.routines.list(), day);
  const flows = useRoutineData(() => window.mc.workflows.list(), '');
  const runs = useRoutineData(() => window.mc.workflows.runs(), '', 'workflows:run');
  const runsFailed = runs.data === null && runs.failed;
  const isRead = runs.data !== null || runsFailed;
  const items = useMemo((): readonly Automation[] | null => (!isRead || !tasks.data || !flows.data ? null : [
    ...withoutClocks(tasks.data, flows.data).map((routine): Automation => ({ kind: 'task', id: routine.id, projectId: routine.target.projectId, routine })),
    ...flows.data.map((workflow): Automation => ({ kind: 'steps', id: workflow.id, projectId: workflow.projectId, workflow })),
  ]), [isRead, tasks.data, flows.data]);
  return {
    items, routines: tasks.data ?? [], workflows: flows.data ?? [], runs: runs.data,
    failed: (tasks.data === null && tasks.failed) || (flows.data === null && flows.failed),
    runsFailed,
    reload: () => { tasks.reload(); flows.reload(); runs.reload(); },
  };
}
