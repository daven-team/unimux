/** A new chat that was asked for outside the window: with an agent it is there at once, else the list of agents opens its menu. */
import { create } from 'zustand';
import { switchProject } from '../actions';
import { chooseAppMode, getAppMode } from '../shell/appModeActions';
import { showSidePanel } from '../shell/railView';
import { getS } from '../store';

const useWanted = create<{ isWanted: boolean }>(() => ({ isWanted: false }));

/** Whether the menu of the plus is to open now; the head of the list takes it once. */
export const useNewChatWanted = (): boolean => useWanted((s) => s.isWanted);
export const forgetNewChat = (): void => useWanted.setState({ isWanted: false });

export function askNewChat(agentRef?: string, projectId?: string): void {
  chooseAppMode('agent');
  if (getAppMode() !== 'agent') return;
  const { activeProjectId, projects } = getS();
  if (projectId && projectId !== activeProjectId && projects.some((p) => p.id === projectId)) switchProject(projectId);
  if (agentRef) {
    void import('./agentUi').then(({ openDraft }) => openDraft(agentRef));
    return;
  }
  if (getS().activeProjectId === null) return;
  showSidePanel();
  useWanted.setState({ isWanted: true });
}
