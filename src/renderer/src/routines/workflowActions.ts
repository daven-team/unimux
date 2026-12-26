/** What the page of the automations does with the flows of steps and their runs. */
import type { Workflow } from '../../../shared/workflows';
import { tr } from '../i18n';
import { errorOf, told } from './routineActions';

export type SaveAnswer = { ok: boolean; error?: string; workflow?: Workflow };

export const newWorkflow = (projectId: string): Workflow =>
  ({ id: '', name: '', projectId, version: 0, steps: [], trigger: 'manual', inputs: [], updatedAt: 0 });

export const saveWorkflow = (workflow: Workflow): Promise<SaveAnswer> =>
  window.mc.workflows.save(workflow).catch(() => ({ ok: false, error: 'Nie udało się zapisać przepływu pracy.' }));

const saved = (workflow: Workflow): Promise<boolean> => told(errorOf(() => saveWorkflow(workflow), 'Nie udało się zapisać przepływu pracy.'));

/** A copy that the user starts, so that one trigger does not do the same work twice. */
export const duplicateWorkflow = (workflow: Workflow): Promise<boolean> =>
  saved({ ...workflow, id: '', name: tr('{name} (kopia)', { name: workflow.name }), trigger: 'manual' });

/** Saves an older version again: it becomes the newest one. */
export const restoreWorkflow = (older: Workflow): Promise<boolean> => saved(older);

export const removeWorkflow = (id: string): Promise<boolean> => told(errorOf(() => window.mc.workflows.remove(id), 'Nie udało się usunąć przepływu pracy.'));

export const startWorkflow = (id: string, vars: Record<string, string>): Promise<boolean> =>
  told(errorOf(() => window.mc.workflows.run(id, vars), 'Nie udało się uruchomić przepływu pracy.'));

export const cancelRun = (runId: string): Promise<boolean> => told(errorOf(() => window.mc.workflows.cancel(runId), 'To uruchomienie już się zakończyło.'));

/** The decision of the user about an approval. */
export const answerApproval = (runId: string, stepId: string, approve: boolean, note: string): Promise<boolean> =>
  told(errorOf(() => window.mc.workflows.answerApproval(runId, stepId, approve, note.trim() || undefined), 'Ten krok nie czeka już na decyzję.'));
