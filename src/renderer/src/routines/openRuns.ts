/** Opens one routine, or one run of a workflow, on its page; the page brings it up and then forgets that it was asked for. */
import { useEffect, type RefObject } from 'react';
import { create } from 'zustand';
import { switchProject } from '../actions';
import { tr } from '../i18n';
import { openRailPage } from '../shell/railPins';
import { getS, toast } from '../store';
import { hasModalLayer } from '../ui/layers';

export interface WantedRun {
  projectId: string;
  workflowId: string;
  /** Without it the workflow alone is shown. */
  runId?: string;
}

interface Wanted {
  routineId: string | null;
  run: WantedRun | null;
}

const NOTHING: Wanted = { routineId: null, run: null };
const useWanted = create<Wanted>(() => NOTHING);

export const useWantedRoutine = (): string | null => useWanted((s) => s.routineId);
export const useWantedRun = (): WantedRun | null => useWanted((s) => s.run);
export const forgetWanted = (): void => useWanted.setState(NOTHING);

export function openRoutine(routineId: string): void {
  if (openRailPage('schedule')) useWanted.setState({ ...NOTHING, routineId });
}

/** The page shows the workflows of the active project, so the project of the run becomes the active one. */
export function openWorkflowRun(run: WantedRun): void {
  const { projects, activeProjectId } = getS();
  if (!projects.some((project) => project.id === run.projectId)) {
    toast(tr('Projekt tego przepływu pracy już nie istnieje.'), 'error');
    return;
  }
  if (run.projectId !== activeProjectId) switchProject(run.projectId);
  if (openRailPage('workflows')) useWanted.setState({ ...NOTHING, run });
}

/**
 * Brings the element of a wanted row into view, with the keyboard on the first match of `focus`. `isReady` says that the row
 * shows all of it already. Behind an open dialog the keyboard stays in the dialog.
 */
export function useBroughtUp(ref: RefObject<HTMLElement | null>, isWanted: boolean, focus: string, isReady = true): void {
  useEffect(() => {
    const row = ref.current;
    if (!isWanted || !isReady || !row) return;
    const target = row.querySelector<HTMLElement>(focus) ?? row;
    target.scrollIntoView({ block: 'nearest' });
    if (!hasModalLayer()) target.focus({ preventScroll: true });
    forgetWanted();
  }, [ref, isWanted, focus, isReady]);
}
