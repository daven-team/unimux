/** The page of a new agent: whether it is open, and what was typed there. That stays until an agent is made of it or unimux ends. */
import { create } from 'zustand';
import { FACE_LABELS } from './faceLabels';
import { useAgentUi, followProject } from '../agent/agentUi';
import { listAgents, useAgentDirectory } from '../agent/agentDirectory';
import { showTerminalTabs } from '../files';
import { useI18n } from '../i18n';
import { chooseAppMode } from '../shell/appModeActions';
import { getS } from '../store';
import { displayNameOf, emptyAgent, freeLook, type NewAgent } from './newAgent';

export const useNewAgent = create<{ form: NewAgent | null }>(() => ({ form: null }));

export const changeNewAgent = (part: Partial<NewAgent>): void => useNewAgent.setState(({ form }) => (form ? { form: { ...form, ...part } } : {}));
export const clearNewAgent = (): void => useNewAgent.setState({ form: null });

/** The empty chat the page was opened over. */
let before: ReturnType<typeof useAgentUi.getState>['draft'] = null;

/** Opens the page in the middle of Agent mode, from wherever the user is. */
export function openNewAgent(projectId: string): void {
  chooseAppMode('agent');
  showTerminalTabs();
  if (!useNewAgent.getState().form) useNewAgent.setState({ form: emptyAgent(freeLook(listAgents())) });
  const { draft, newAgentIn } = useAgentUi.getState();
  if (newAgentIn === projectId) return;
  before = draft;
  useAgentUi.setState({ newAgentIn: projectId, visibleThreadId: null, draft: null, selectedAgentRef: null, isChatWanted: false });
}

/** Back to the chat that was there before. */
export function leaveNewAgent(): void {
  const { newAgentIn } = useAgentUi.getState();
  if (newAgentIn === null) return;
  if (before?.projectId === newAgentIn) useAgentUi.setState({ newAgentIn: null, draft: before, selectedAgentRef: before.agentRef });
  else {
    useAgentUi.setState({ newAgentIn: null });
    followProject(getS().activeProjectId);
  }
}

/** The name an empty field stands for: that of the chosen face in the language of the app, `Sowa 2` when an agent has it. */
export function useFreeName(face: NewAgent['face']): string {
  const { tr } = useI18n();
  return displayNameOf('', tr(FACE_LABELS[face]), useAgentDirectory().map((agent) => agent.name));
}
