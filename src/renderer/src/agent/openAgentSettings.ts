/** Opens the settings of an agent from its row in the list: the tab of its settings beside a chat with it. */
import { openAgentEditor } from '../catalog/agentEditorHost';
import { openRight } from '../shell/rightPanelStore';
import { showTerminalTabs } from '../files';
import { findAgent } from './agentDirectory';
import { openDraft, openThread, useAgentUi } from './agentUi';
import { getThread, listThreads } from './threadIndex';

/** Its chat in front stays there, else its last one in the project comes, else an empty one. */
function showChatWith(agentRef: string, projectId: string): void {
  const isIts = (chat: { agentRef: string; projectId: string } | null | undefined): boolean => chat?.agentRef === agentRef && chat.projectId === projectId;
  const { visibleThreadId, draft } = useAgentUi.getState();
  const front = visibleThreadId ? getThread(visibleThreadId) : undefined;
  // A page may cover it. In an archived one the model cannot be changed.
  if (front && isIts(front) && !front.archived) return openThread(front.id);
  if (isIts(draft)) return showTerminalTabs();
  const [last] = listThreads({ agentRef, projectId });
  if (last) openThread(last.id);
  else openDraft(agentRef, projectId);
}

export function openAgentSettings(agentRef: string, projectId: string): void {
  // No chat starts from a broken file.
  if (findAgent(agentRef)?.broken) return openAgentEditor({ agentRef, projectId });
  showChatWith(agentRef, projectId);
  // The panel is what was asked for, also where it lies over the chat: it gets the focus, not the composer.
  useAgentUi.setState({ isChatWanted: false });
  openRight('agent', true);
}
