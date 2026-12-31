/** Opens the settings of an agent from its row in the list: the tab of its settings beside a chat with it. */
import type { ChatThread } from '../../../shared/chat';
import { isGroupChat } from '../../../shared/conductor';
import { openAgentEditor } from '../catalog/agentEditorHost';
import { openRight } from '../shell/rightPanelStore';
import { showTerminalTabs } from '../files';
import { findAgent } from './agentDirectory';
import { openDraft, openThread, useAgentUi } from './agentUi';
import { listChannels } from './channelIndex';
import { mainOf } from './mainChat';
import { getThread } from './threadIndex';

/** Its chat in front stays there, else its main chat comes, begun or empty. Beside the conversation of a group stand the settings of the group. */
function showChatWith(agentRef: string): void {
  const isIts = (chat: ChatThread): boolean => chat.agentRef === agentRef && !listChannels().some((channel) => isGroupChat(chat, channel));
  const { visibleThreadId, draft } = useAgentUi.getState();
  const front = visibleThreadId ? getThread(visibleThreadId) : undefined;
  // A page may cover it. In an archived one the model cannot be changed.
  if (front && isIts(front) && !front.archived) return openThread(front.id);
  if (draft?.agentRef === agentRef) return showTerminalTabs();
  const main = mainOf(agentRef);
  if (main) openThread(main.id);
  else openDraft(agentRef);
}

export function openAgentSettings(agentRef: string, projectId: string): void {
  // No chat starts from a broken file.
  if (findAgent(agentRef)?.broken) return openAgentEditor({ agentRef, projectId });
  showChatWith(agentRef);
  // The panel is what was asked for, also where it lies over the chat: it gets the focus, not the composer.
  useAgentUi.setState({ isChatWanted: false });
  openRight('agent', true);
}
