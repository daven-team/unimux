/** What the small chat on the desktop has no room for opens here, with the text that was not sent there. */
import type { DeskHandover, DeskUnsent } from '../../../shared/desk';
import { switchProject } from '../actions';
import { openAgentEditor } from '../catalog/agentEditorHost';
import { showRunThread } from '../routines/routineActions';
import { leaveSettings } from '../settings/openSettings';
import { chooseAppMode } from '../shell/appModeActions';
import { getS } from '../store';
import { openDraft, useAgentUi } from './agentUi';
import { chatHost } from './chatHost';
import { changeContent, draftKey, isEmptyContent, returnToContent } from './composerContent';
import { composerField } from './composerField';
import './mainHost';
import { followLocalLink } from './markdownClick';
import { putDrafts } from './questionDraft';
import { askNewGroup } from './wantedNewChat';

/** An empty chat, in the project it was begun for. */
function showDraft(agentRef: string, projectId: string): void {
  if (projectId !== getS().activeProjectId) switchProject(projectId);
  chooseAppMode('agent');
  openDraft(agentRef, projectId);
}

/** What was not sent there, in the composer of its chat. */
function takeUnsent(key: string, { goes, answers, ...message }: DeskUnsent): void {
  // What the user began here was not sent: then both wait for them.
  const isFree = isEmptyContent(key);
  returnToContent(key, message);
  if (goes && isFree) changeContent(key, { goes: true });
  if (answers) putDrafts(answers);
}

export async function openOne(what: DeskHandover): Promise<void> {
  leaveSettings();
  const at = 'at' in what ? what.at : what.kind === 'draft' ? what : 'threadId' in what ? { threadId: what.threadId } : null;
  // First of all: it stands nowhere else any more.
  if (at && what.unsent) takeUnsent('threadId' in at ? at.threadId : draftKey(at), what.unsent);
  if (at && 'threadId' in at) await showRunThread(at.threadId);
  else if (at) showDraft(at.agentRef, at.projectId);
  switch (what.kind) {
    case 'file': return chatHost().openFile(what.path);
    case 'model': return chatHost().openModelPicker(what.threadId);
    case 'fix': return chatHost().fixProvider(composerField() ?? document.body, what.fix, what.provider, () => undefined);
    case 'link': return followLocalLink(what.threadId, what.address);
    // It unfolds in the list; the chat stays the one the user was in.
    case 'chats': return useAgentUi.setState({ selectedAgentRef: what.agentRef });
    case 'newGroup': return askNewGroup();
    case 'newAgent': {
      const { activeProjectId } = getS();
      chooseAppMode('agent');
      if (activeProjectId !== null) openAgentEditor({ projectId: activeProjectId });
    }
  }
}

/** Fetches everything that waits; the small chat closes once it is here. */
export async function openHandover(): Promise<void> {
  for (const what of await window.mc.desk.takeHandover()) await openOne(what);
}
