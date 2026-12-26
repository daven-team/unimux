/** What the small chat on the desktop has no room for opens here, with the text that was not sent there. */
import type { DeskHandover } from '../../../shared/desk';
import { chatToOpen } from '../../../shared/chatList';
import { switchProject } from '../actions';
import { openAgentEditor } from '../catalog/agentEditorHost';
import { showRunThread } from '../routines/routineActions';
import { chooseAppMode } from '../shell/appModeActions';
import { getS } from '../store';
import { editGroup } from './agentListUi';
import { openDraft, openThread, useAgentUi } from './agentUi';
import { chatHost } from './chatHost';
import { draftKey, returnToContent } from './composerContent';
import { composerField } from './composerField';
import './mainHost';
import { initThreadIndex, listThreads } from './threadIndex';

/** An empty chat, in the project it was begun for. */
function showDraft(agentRef: string, projectId: string): void {
  if (projectId !== getS().activeProjectId) switchProject(projectId);
  chooseAppMode('agent');
  openDraft(agentRef, projectId);
}

/** The agent unfolds in the list with the chat a click on it opens. */
async function showChats(agentRef: string): Promise<void> {
  await initThreadIndex().catch(() => undefined);
  const { activeProjectId, projects } = getS();
  const chats = listThreads({ agentRef }).filter((t) => projects.some((p) => p.id === t.projectId));
  const chat = chatToOpen(chats.filter((t) => t.projectId === activeProjectId)) ?? chatToOpen(chats);
  chooseAppMode('agent');
  if (chat) openThread(chat.id);
  else openDraft(agentRef);
  useAgentUi.setState({ selectedAgentRef: agentRef });
}

export async function openOne(what: DeskHandover): Promise<void> {
  const at = what.kind === 'fix' ? what.at : what.kind === 'draft' ? what : 'threadId' in what ? { threadId: what.threadId } : null;
  // First of all: it stands nowhere else any more.
  if (at && what.unsent) returnToContent('threadId' in at ? at.threadId : draftKey(at), what.unsent);
  if (at && 'threadId' in at) await showRunThread(at.threadId);
  else if (at) showDraft(at.agentRef, at.projectId);
  switch (what.kind) {
    case 'file': return chatHost().openFile(what.path);
    case 'model': return chatHost().openModelPicker(what.threadId);
    case 'fix': return chatHost().fixProvider(composerField() ?? document.body, what.fix, what.provider, () => undefined);
    case 'chats': return showChats(what.agentRef);
    case 'newAgent': case 'newGroup': {
      const { activeProjectId } = getS();
      chooseAppMode('agent');
      if (activeProjectId === null) return;
      if (what.kind === 'newAgent') openAgentEditor({ projectId: activeProjectId });
      else editGroup(activeProjectId);
    }
  }
}

/** Fetches everything that waits; the small chat closes once it is here. */
export async function openHandover(): Promise<void> {
  for (const what of await window.mc.desk.takeHandover()) await openOne(what);
}
