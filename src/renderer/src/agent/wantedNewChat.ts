/** A new chat that was asked for outside the window: with an agent it is there at once, else the list of agents opens its menu. */
import { create } from 'zustand';
import { switchProject } from '../actions';
import { chooseAppMode, getAppMode } from '../shell/appModeActions';
import { tr } from '../i18n';
import { showTool } from '../shell/homes';
import { getS, toast } from '../store';

const useWanted = create<{ isWanted: boolean }>(() => ({ isWanted: false }));

/** Whether the menu of the plus is to open now; the head of the list takes it once. */
export const useNewChatWanted = (): boolean => useWanted((s) => s.isWanted);
export const forgetNewChat = (): void => useWanted.setState({ isWanted: false });

/** A wish nobody took by then is over: a menu that opens by itself later would come out of nowhere. */
const WANTED_MS = 2000;
let ends = 0;

/** The project an agent belongs to, by its ref `project:<id>:<name>`; it works nowhere else. */
const homeOfAgent = (agentRef = ''): string | undefined => /^project:(.+):[^:]+$/.exec(agentRef)?.[1];

export function askNewChat(agentRef?: string, projectId?: string): void {
  chooseAppMode('agent');
  if (getAppMode() !== 'agent') return;
  const { activeProjectId, projects } = getS();
  const home = homeOfAgent(agentRef);
  const wanted = home ?? projectId;
  const isThere = projects.some((p) => p.id === wanted);
  if (home && !isThere) {
    toast(tr('Projektu tego agenta nie ma już w unimuxie'), 'error');
    return;
  }
  if (wanted && wanted !== activeProjectId && isThere) switchProject(wanted);
  if (agentRef) {
    void import('./agentUi').then(({ openDraft }) => openDraft(agentRef));
    return;
  }
  showTool('agents');
  // Without a project the list says how to open one.
  if (getS().activeProjectId === null) return;
  useWanted.setState({ isWanted: true });
  window.clearTimeout(ends);
  ends = window.setTimeout(forgetNewChat, WANTED_MS);
}
