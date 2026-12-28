/** A new chat that was asked for outside the window: with an agent it is there at once, else the list of agents opens its menu. */
import { create } from 'zustand';
import { switchProject } from '../actions';
import { chooseAppMode, getAppMode } from '../shell/appModeActions';
import { tr } from '../i18n';
import { showTool } from '../shell/homes';
import { getS, toast } from '../store';

/** A new chat with an agent to choose, or a new group. */
export type WantedNew = 'chat' | 'group';

const useWanted = create<{ wanted: WantedNew | null }>(() => ({ wanted: null }));

/** Which menu of the button over the list is to open now; the head of the list takes it once. */
export const useNewChatWanted = (): WantedNew | null => useWanted((s) => s.wanted);
export const forgetNewChat = (): void => useWanted.setState({ wanted: null });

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
  if (agentRef) {
    void import('./agentUi').then(({ openDraft }) => openDraft(agentRef, wanted));
    return;
  }
  if (wanted && wanted !== activeProjectId && isThere) switchProject(wanted);
  askInList('chat');
}

/** The page for a new agent, in the project that is open. */
export function askNewAgent(): void {
  const { activeProjectId } = getS();
  chooseAppMode('agent');
  // Without a project the middle asks for a folder.
  if (activeProjectId === null || getAppMode() !== 'agent') return;
  void import('../catalog/newAgentStore').then(({ openNewAgent }) => openNewAgent(activeProjectId), () => toast(tr('Coś poszło nie tak'), 'error'));
}

/** Asks with whom a new group begins. */
export function askNewGroup(): void {
  chooseAppMode('agent');
  if (getAppMode() === 'agent') askInList('group');
}

function askInList(wanted: WantedNew): void {
  showTool('agents');
  // Without a project the list says how to open one.
  if (getS().activeProjectId === null) return;
  useWanted.setState({ wanted });
  window.clearTimeout(ends);
  ends = window.setTimeout(forgetNewChat, WANTED_MS);
}
