/** The workflow runs that wait for a decision of the user, for the group of those who need the user and the tile of the Workflows page. */
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import type { WaitingRun } from '../../../shared/chatList';
import type { WorkflowRunState } from '../../../shared/workflows';
import { useStore } from '../store';

const useWaiting = create<{ runs: readonly WaitingRun[] }>(() => ({ runs: [] }));

const isWaiting = ({ status, readOnly }: WorkflowRunState): boolean => status === 'waitingApproval' && !readOnly;

/** Counts the reads: the answer of an older one is dropped. */
let lastRead = 0;

async function load(): Promise<void> {
  const mine = ++lastRead;
  const runs = (await window.mc.workflows.runs()).filter(isWaiting);
  const workflows = runs.length > 0 ? await window.mc.workflows.list() : [];
  if (mine !== lastRead) return;
  useWaiting.setState({
    runs: runs.map(({ runId, workflowId, projectId, log, currentStep, startedAt }) => {
      const step = log.find((entry) => entry.stepId === currentStep);
      return {
        runId, workflowId, projectId,
        title: workflows.find((workflow) => workflow.id === workflowId)?.name ?? '',
        question: typeof step?.output === 'string' ? step.output : '',
        at: step?.startedAt ?? startedAt,
      };
    }),
  });
}

const read = (): void => { load().catch(() => undefined); };

let isFollowing = false;

/** Reads the runs once somebody shows them, then whenever one starts or stops to wait. */
function follow(): void {
  if (isFollowing) return;
  isFollowing = true;
  window.mc.on('workflows:run', (run) => {
    if (isWaiting(run) || useWaiting.getState().runs.some(({ runId }) => runId === run.runId)) read();
  });
  // A workflow may have another name.
  window.mc.on('routines:changed', () => { if (useWaiting.getState().runs.length > 0) read(); });
  read();
}

/** Those of a removed project are left out: they cannot be opened. */
export function useWaitingRuns(): readonly WaitingRun[] {
  useEffect(follow, []);
  const runs = useWaiting((s) => s.runs);
  const projects = useStore((st) => st.s.projects);
  return useMemo(() => runs.filter((run) => projects.some((project) => project.id === run.projectId)), [runs, projects]);
}
