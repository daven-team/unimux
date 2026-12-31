/** What the page of the automations does with the flows of steps and their runs. */
import type { Workflow } from '../../../shared/workflows';
import { errorOf, nameOfCopy, told } from './routineActions';

export type SaveAnswer = { ok: boolean; error?: string; workflow?: Workflow };

export const newWorkflow = (projectId: string): Workflow =>
  ({ id: '', name: '', projectId, version: 0, steps: [], trigger: 'manual', inputs: [], updatedAt: 0 });

/** `goesOn`: the version that this save takes the place of, for one that saves by itself (`WorkflowsApi.save`). */
export const saveWorkflow = (workflow: Workflow, goesOn?: number): Promise<SaveAnswer> =>
  (goesOn === undefined ? window.mc.workflows.save(workflow) : window.mc.workflows.save(workflow, goesOn)).catch(() => ({ ok: false, error: 'Nie udało się zapisać automatyzacji.' }));

const saved = (workflow: Workflow): Promise<boolean> => told(errorOf(() => saveWorkflow(workflow), 'Nie udało się zapisać automatyzacji.'));

/** A copy that the user starts, so that one trigger does not do the same work twice. */
export const duplicateWorkflow = async (workflow: Workflow): Promise<boolean> =>
  saved({ ...workflow, id: '', name: await nameOfCopy(workflow.name, window.mc.workflows.list()), trigger: 'manual' });

/** Saves an older version again: it becomes the newest one. */
export const restoreWorkflow = (older: Workflow): Promise<boolean> => saved(older);

export const removeWorkflow = (id: string): Promise<boolean> => told(errorOf(() => window.mc.workflows.remove(id), 'Nie udało się usunąć automatyzacji.'));

export const startWorkflow = (id: string, vars: Record<string, string>): Promise<boolean> =>
  told(errorOf(() => window.mc.workflows.run(id, vars), 'Nie udało się uruchomić automatyzacji.'));

/** Tries one step. The names of the variables that nobody gave, or null when it was started or could not be, which is said. */
export async function tryStep(id: string, stepId: string, vars?: Record<string, string>): Promise<{ hasStarted: boolean; missing: string[] | null }> {
  let missing: string[] | null = null;
  const hasStarted = await told(errorOf(async () => {
    const answer = await window.mc.workflows.runStep(id, stepId, vars);
    if (!answer.ok && answer.missing?.length) { missing = answer.missing; return { ok: true }; }
    return answer;
  }, 'Nie udało się uruchomić automatyzacji.'));
  return { hasStarted: hasStarted && missing === null, missing };
}

/** Goes on with a failed run from the step that failed. */
export const retryRun = (runId: string): Promise<boolean> => told(errorOf(() => window.mc.workflows.retry(runId), 'Nie udało się uruchomić automatyzacji.'));

export const cancelRun = (runId: string): Promise<boolean> => told(errorOf(() => window.mc.workflows.cancel(runId), 'To uruchomienie już się zakończyło.'));

/** The decision of the user about an approval. */
export const answerApproval = (runId: string, stepId: string, approve: boolean, note: string): Promise<boolean> =>
  told(errorOf(() => window.mc.workflows.answerApproval(runId, stepId, approve, note.trim() || undefined), 'Ten krok nie czeka już na decyzję.'));
