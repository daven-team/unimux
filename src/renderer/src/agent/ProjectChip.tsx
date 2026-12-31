/** Where a chat works: a quiet button over the composer of one that can still go elsewhere, words in the head of any other. */
import type { ChatThread } from '../../../shared/chat';
import { homeOf } from '../../../shared/agentGroups';
import { agentsOf, isGroupChat, type ConductorChannel } from '../../../shared/conductor';
import { addProjectFolder, switchProject } from '../actions';
import { useI18n } from '../i18n';
import { openChannel } from '../routines/conductorStore';
import { useChannel } from '../routines/memberNames';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { openMenuAt } from '../ui/ContextMenu';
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
  const next = listThreads({ projectId, agentRef: moved.leadAgentRef }).find((t) => isGroupChat(t, moved));
  if (next) moveContent(threadId, next.id);
}

/** Which project what is written in a composer goes to. */
export function ProjectChoice({ contentKey, projectId, name, onPick }: { contentKey: string; projectId: string; name: string; onPick: (projectId: string) => void }) {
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
  // An agent of a project works nowhere else.
  if (name === undefined || homeOf(draft.agentRef) !== undefined) return null;
  return <ProjectChoice contentKey={draftKey(draft)} projectId={draft.projectId} name={name} onPick={(id) => moveDraft(draft, id)} />;
}

const canMove = (thread: ChatThread, channel: ConductorChannel | null): channel is ConductorChannel =>
  isGroupChat(thread, channel) && !agentsOf(channel).some((ref) => homeOf(ref) !== undefined) && !isGroupBegun(channel);

/** The group of a chat that can still go to another project: it has begun once anything was said in one of its chats. */
function useMovable(thread: ChatThread | undefined): ConductorChannel | null {
  const channel = useChannel(thread?.channelId);
  useThreads();
  return thread && canMove(thread, channel) ? channel : null;
}

function ThreadProject({ threadId }: { threadId: string }) {
  const thread = useThread(threadId);
  const channel = useMovable(thread);
  const name = useProjectName(thread?.projectId);
  if (!thread || !channel || name === undefined) return null;
  return <ProjectChoice contentKey={threadId} projectId={thread.projectId} name={name} onPick={(id) => void moveGroupChat(threadId, channel, id)} />;
}

/** The project the head of a chat names: with one project there is nothing to tell, and where it can be chosen the button says it. */
export function useToldProject(thread?: ChatThread, draft?: DraftThread): string | null {
  const isMovable = useMovable(thread) !== null || (draft !== undefined && homeOf(draft.agentRef) === undefined);
  const name = useProjectName(thread?.projectId ?? draft?.projectId);
  const hasSeveral = useStore((st) => st.s.projects.length > 1);
  return hasSeveral && !isMovable ? name ?? null : null;
}

/** For the main window alone (`ChatHost.Project`): the small one has no projects to choose from. */
export function ProjectChip({ threadId, draft }: { threadId?: string; draft?: DraftThread }) {
  if (draft) return <DraftProject draft={draft} />;
  return threadId === undefined ? null : <ThreadProject threadId={threadId} />;
}
