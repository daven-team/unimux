/** Opens one automation, or one run of it, on the page of the automations; the page brings it up and then forgets that it was asked for. */
import { useEffect, type RefObject } from 'react';
import { create } from 'zustand';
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
  /** The field for a new one. */
  isNew: boolean;
  /** The dialog of a new one that this agent does. */
  newFor: string | null;
}

const NOTHING: Wanted = { routineId: null, run: null, isNew: false, newFor: null };
const useWanted = create<Wanted>(() => NOTHING);

export const useWantedRoutine = (): string | null => useWanted((s) => s.routineId);
export const useWantedRun = (): WantedRun | null => useWanted((s) => s.run);
export const useWantsNew = (): boolean => useWanted((s) => s.isNew);
export const useWantedNewFor = (): string | null => useWanted((s) => s.newFor);
export const forgetWanted = (): void => useWanted.setState(NOTHING);

const open = (wanted: Partial<Wanted>): void => { if (openRailPage('workflows')) useWanted.setState({ ...NOTHING, ...wanted }); };

export const openRoutine = (routineId: string): void => open({ routineId });

/** The page with the field for a new automation. */
export const openNewAutomation = (): void => open({ isNew: true });

/** The page with the dialog of a new automation, the agent chosen already. */
export const openRoutineEditor = ({ agentRef }: { agentRef: string }): void => open({ newFor: agentRef });

export function openWorkflowRun(run: WantedRun): void {
  if (getS().projects.some((project) => project.id === run.projectId)) open({ run });
  else toast(tr('Projekt tej automatyzacji już nie istnieje.'), 'error');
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
