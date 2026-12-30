/** The page of a new agent: whether it is open, what was typed there and whether it is being written. What was typed stays until an agent is made of it or unimux ends. */
import { create } from 'zustand';
import { FACE_LABELS } from './faceLabels';
import { followProject, openDraft, useAgentUi } from '../agent/agentUi';
import { listAgents, useAgentDirectory } from '../agent/agentDirectory';
import { showTerminalTabs } from '../files';
import { chosenLanguage, loadLanguage, useI18n } from '../i18n';
import { chooseAppMode } from '../shell/appModeActions';
import { getS, useStore } from '../store';
import type { AddedAgent } from '../starterGallery/galleryActions';
import { displayNameOf, emptyAgent, freeLook, inLanguage, withoutFullAccess, type NewAgent } from './newAgent';

export interface NewAgentState {
  form: NewAgent | null;
  /** The agent of the form is being written, also while the page is closed: until that ends nothing changes the form. */
  isMaking: boolean;
  /** Why the last try made none. */
  failure: AddedAgent['failure'] | null;
  /** The page was asked for: once it is in front, the user types there. */
  isAsked: boolean;
}

export const useNewAgent = create<NewAgentState>(() => ({ form: null, isMaking: false, failure: null, isAsked: false }));

export const changeNewAgent = (part: Partial<NewAgent>): void => useNewAgent.setState(({ form, isMaking }) => (form && !isMaking ? { form: { ...form, ...part } } : {}));
export const clearNewAgent = (): void => useNewAgent.setState({ form: null, isMaking: false, failure: null });
const beginNewAgent = (): void => useNewAgent.setState({ form: emptyAgent(freeLook(listAgents())), failure: null });

/** The app speaks another language: what a ready agent filled in is said in it from now on, also while the page is closed. */
async function followLanguage(): Promise<void> {
  const language = chosenLanguage();
  await loadLanguage(language).catch(() => undefined);
  if (chosenLanguage() !== language) return;
  useNewAgent.setState(({ form, isMaking }) => (form?.base && !isMaking ? { form: inLanguage(form, form.base, language) } : {}));
}
useStore.subscribe((now, last) => {
  if (now.s.settings.language !== last.s.settings.language && useNewAgent.getState().form?.base) void followLanguage();
});

/** After an agent was made: its empty chat opens, and a page that is open in another project begins anew. Whoever went on to another chat stays there. */
export function finishNewAgent(agentRef: string, projectId: string): void {
  const { newAgentIn } = useAgentUi.getState();
  if (newAgentIn === projectId) openDraft(agentRef, projectId);
  clearNewAgent();
  if (newAgentIn !== null && newAgentIn !== projectId) beginNewAgent();
}

/** The empty chat the page was opened over. */
let before: ReturnType<typeof useAgentUi.getState>['draft'] = null;

/** Opens the page in the middle of Agent mode, from wherever the user is, also when it is open already. */
export function openNewAgent(projectId: string): void {
  chooseAppMode('agent');
  showTerminalTabs();
  if (!useNewAgent.getState().form) beginNewAgent();
  useNewAgent.setState({ isAsked: true });
  const { draft, newAgentIn } = useAgentUi.getState();
  if (newAgentIn === projectId) return;
  // Who left the page gives the full access again.
  useNewAgent.setState(({ form, isMaking }) => (form && !isMaking ? { form: withoutFullAccess(form) } : {}));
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
