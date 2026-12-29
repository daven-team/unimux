/** Where a chat works: a quiet button over the composer of one that has not begun, a word over that of one that has. */
import type { ChatThread } from '../../../shared/chat';
import { homeOf } from '../../../shared/agentGroups';
import { agentsOf, type ConductorChannel } from '../../../shared/conductor';
import { addProjectFolder, switchProject } from '../actions';
import { useI18n } from '../i18n';
import { openChannel } from '../routines/conductorStore';
import { useChannel } from '../routines/memberNames';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { openMenuAt } from '../ui/ContextMenu';
import { Icon } from '../ui/Icon';
import { isGroupBegun, moveGroup } from './agentGroups';
import { listChannels } from './channelIndex';
import { useAgentUi } from './chatUi';
import { changeContent, contentOf, draftKey, isAdding, returnToContent, useComposerContent, type DraftThread } from './composerContent';
import { listThreads, useThread, useThreads } from './threadIndex';
import './projectChip.css';

/** What was written goes along to the other composer. */
function moveContent(from: string, to: string): void {
  returnToContent(to, contentOf(from));
  changeContent(from, { text: '', attachments: [], quotes: undefined, failure: undefined });
}

function moveDraft(draft: DraftThread, projectId: string): void {
  const now = useAgentUi.getState().draft;
  if (!now || draftKey(now) !== draftKey(draft) || now.projectId === projectId) return;
  const next: DraftThread = { ...now, projectId };
  moveContent(draftKey(draft), draftKey(next));
  // First the chat: the one of another project gives way to the project.
  useAgentUi.setState({ draft: next });
  switchProject(projectId);
}

/** The empty chat of a group begins anew there. */
async function moveGroupChat(threadId: string, channel: ConductorChannel, projectId: string): Promise<void> {
  if (channel.projectId === projectId || !await moveGroup(channel, projectId)) return;
  const moved = listChannels().find((c) => c.id === channel.id);
  if (!moved) return;
  await openChannel(moved);
  const next = listThreads({ projectId, agentRef: moved.leadAgentRef }).find((t) => t.channelId === moved.id);
  if (next) moveContent(threadId, next.id);
}

function Told({ name }: { name: string }) {
  const { tr } = useI18n();
  return <span className="chat-project chat-project--told" title={tr('Projekt: {name}', { name })} data-testid="chat-project-name"><Icon name="folder" size={14} /><span className="chat-project__name">{name}</span></span>;
}

function Choice({ contentKey, projectId, name, onPick }: { contentKey: string; projectId: string; name: string; onPick: (projectId: string) => void }) {
  const { tr } = useI18n();
  const projects = useStore((st) => st.s.projects);
  const content = useComposerContent(contentKey);
  async function openFolder(): Promise<void> {
    const path = await window.mc.pickFolder();
    if (path) onPick(addProjectFolder(path));
  }
  return (
    <Button
      variant="ghost"
      size="sm"
      icon="folder"
      iconRight="chevron-down"
      className="chat-project"
      testId="chat-project"
      aria-haspopup="menu"
      aria-label={`${tr('Projekt: {name}', { name })}. ${tr('Wybierz projekt')}`}
      // The message is on its way, or something of it: it goes where it was written.
      disabled={content.starting === true || content.sending !== undefined || content.due === true || isAdding(content)}
      onClick={(e) => openMenuAt(e.currentTarget, [
        ...projects.map((p) => ({ id: p.id, label: p.name, checked: p.id === projectId, testId: `chat-project-${p.id}`, onSelect: () => onPick(p.id) })),
        { separator: true },
        { id: 'open', label: tr('Nowy projekt'), icon: 'folder', testId: 'chat-project-open', onSelect: () => void openFolder() },
      ])}
    >
      {name}
    </Button>
  );
}

const useProjectName = (id: string | undefined): string | undefined => useStore((st) => st.s.projects.find((p) => p.id === id)?.name);

function DraftProject({ draft }: { draft: DraftThread }) {
  const name = useProjectName(draft.projectId);
  if (name === undefined) return null;
  // An agent of a project works nowhere else.
  if (homeOf(draft.agentRef) !== undefined) return <Told name={name} />;
  return <Choice contentKey={draftKey(draft)} projectId={draft.projectId} name={name} onPick={(id) => moveDraft(draft, id)} />;
}

const canMove = (thread: ChatThread, channel: ConductorChannel | null): channel is ConductorChannel =>
  channel !== null && channel.leadAgentRef === thread.agentRef && !agentsOf(channel).some((ref) => homeOf(ref) !== undefined) && !isGroupBegun(channel);

function ThreadProject({ threadId }: { threadId: string }) {
  const thread = useThread(threadId);
  const channel = useChannel(thread?.channelId);
  // A group has begun once anything was said in one of its chats.
  useThreads();
  const name = useProjectName(thread?.projectId);
  const hasSeveral = useStore((st) => st.s.projects.length > 1);
  if (!thread || name === undefined) return null;
  if (canMove(thread, channel)) return <Choice contentKey={threadId} projectId={thread.projectId} name={name} onPick={(id) => void moveGroupChat(threadId, channel, id)} />;
  return hasSeveral ? <Told name={name} /> : null;
}

/** For the main window alone (`ChatHost.Project`): the small one has no projects to choose from. */
export function ProjectChip({ threadId, draft }: { threadId?: string; draft?: DraftThread }) {
  if (draft) return <DraftProject draft={draft} />;
  return threadId === undefined ? null : <ThreadProject threadId={threadId} />;
}
