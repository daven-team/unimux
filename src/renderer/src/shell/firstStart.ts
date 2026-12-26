// The first start: once, right after the first folder, the user chooses between a chat and a terminal. The choice is the mode of
// the window, so it never comes back; data that already has a project never sees it.
import { create } from 'zustand';
import { updateSettings } from '../../../shared/state';
import { useFeature } from '../features';
import { getS, update, useStore } from '../store';
import { chooseAppMode } from './appModeActions';

const useFirstStart = create(() => ({ isNew: false, hadData: false }));

/** The state of the user arrived. */
export function noteStart(): void {
  const { projects, settings } = getS();
  // The language is the first thing a new installation asks for.
  useFirstStart.setState({ isNew: projects.length === 0 && settings.agentModeIntroDismissed !== true, hadData: projects.length > 0 || settings.language !== null });
}

/** Whether the app was used on this data before this start. */
export const hadData = (): boolean => useFirstStart.getState().hadData;

/** They began on their own, the same window does not ask later. */
export function skipFirstChoice(): void {
  if (useFirstStart.getState().isNew && getS().projects.length > 0) useFirstStart.setState({ isNew: false });
}

/** Whether the first project waits for the choice, or there is none yet. */
export function useIsFirstStart(): boolean {
  const isNew = useFirstStart((st) => st.isNew);
  const isChosen = useStore((st) => st.s.settings.agentModeIntroDismissed === true);
  return useFeature('agentMode') && isNew && !isChosen;
}

export function chooseTerminal(): void {
  update((st) => updateSettings(st, { appMode: 'cli', agentModeIntroDismissed: true }));
}

export function chooseChat(projectId: string): void {
  chooseAppMode('agent');
  void import('../agent/firstChat').then(({ openFirstChat }) => openFirstChat(projectId)).catch(() => undefined); // the middle of Agent mode offers the agents
}
