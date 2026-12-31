/** The main area of Agent mode: the chat. Reached only through `import()` (shell/AgentWorkspace.tsx). */
import { useEffect } from 'react';
import { isListEmpty } from '../../../shared/chatList';
import type { ProviderView } from '../../../shared/providers';
import { createProject } from '../actions';
import { useBrowserFeed } from '../browser/browserStore';
import { useCatalogFeed } from '../catalog/agentFeed';
import { LazyScreen } from '../components/LazyScreen';
import { setChatWorktree } from '../git/worktreeInView';
import { tr as say, useI18n } from '../i18n';
import { useProviders } from '../providers/useProviders';
import { toast, useStore } from '../store';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { loadNewAgent } from '../shell/AgentWorkspace';
import { useFolderDrop } from '../shell/folderDrop';
import { setProviderViews, useAllAgents, useIsListComplete } from './agentDirectory';
import { followProject, useAgentUi, useIsChatSeen, useSeenThreadId } from './agentUi';
import { useAllChannels } from './channelIndex';
import { ChatTabs } from './chatTabs';
import { ChatView } from './ChatView';
import { NoAgentReady, useNoAgent } from './NoAgentReady';
import { useFactsAhead } from './projectFacts';
import { noteProviders } from './providerNews';
import { noteProviderViews } from './providerReady';
import './mainHost';
import { useChatInFrame } from './rightPanelActions';
import { initThreadIndex, useIndexState, useThread, useThreads } from './threadIndex';
import { chatWire, startChatWire } from './wire';
import './chatView.css';
import './chatHeader.css';

/** Connects this window to the threads and tells the service which one the user sees. */
function useThreadFeed(): void {
  const isSeen = useIsChatSeen();
  const seenThreadId = useSeenThreadId();
  const projectId = useStore((st) => st.s.activeProjectId);
  const isIndexRead = useIndexState() === 'read';

  useEffect(() => { void startChatWire(); }, []);
  // One that failed is tried again when the user comes back to the chat.
  useEffect(() => {
    if (!isSeen || isIndexRead) return;
    initThreadIndex().catch(() => toast(say('Nie udało się wczytać czatów'), 'error'));
  }, [isSeen, isIndexRead]);
  useEffect(() => { if (isIndexRead) followProject(projectId); }, [isIndexRead, projectId]);
  useEffect(() => { void chatWire().setVisible(seenThreadId); }, [seenThreadId]);
}

function useProviderFeed(): readonly ProviderView[] {
  const { views, loading, failed } = useProviders();
  useEffect(() => {
    if (loading || failed && views.length === 0) return;
    setProviderViews(views);
    noteProviders(views);
    noteProviderViews(views);
  }, [views, loading, failed]);
  return views;
}

const loadNoAgentsYet = () => import('./NoAgentsYet').then((m) => ({ default: m.NoAgentsYet }));

/** No chat is open: an app without agents offers to add one. Until everything is read nobody knows whether there are any. */
function NothingOpen() {
  const { tr } = useI18n();
  const agents = useAllAgents();
  const threads = useThreads();
  const channels = useAllChannels();
  const isRead = useIsListComplete();
  const indexState = useIndexState();
  if (indexState !== 'failed' && (!isRead || indexState !== 'read')) return null;
  if (indexState === 'read' && isListEmpty({ agents, threads, channels })) return <LazyScreen load={loadNoAgentsYet} />;
  return <EmptyState icon="chat" title={tr('Wybierz agenta albo zacznij nowy czat')} />;
}

export function AgentMain() {
  const { tr } = useI18n();
  useThreadFeed();
  useCatalogFeed(useProviderFeed());
  useFactsAhead();
  useBrowserFeed();
  const thread = useThread(useAgentUi((ui) => ui.visibleThreadId)) ?? null;
  const draft = useAgentUi((ui) => ui.draft);
  const isMaking = useAgentUi((ui) => ui.newAgentIn !== null);
  useChatInFrame(thread !== null || draft !== null);
  const hasProject = useStore((st) => st.s.activeProjectId !== null);
  const { isNone, onPick } = useNoAgent();
  const folderDrop = useFolderDrop();
  const worktree = thread?.worktree?.path;
  useEffect(() => setChatWorktree(worktree), [worktree]);
  return (
    <div className="agent-main" data-testid="agent-main" {...folderDrop}>
      <ChatTabs />
      {hasProject && isMaking ? (
        <LazyScreen load={loadNewAgent} />
      ) : hasProject && isNone ? (
        <NoAgentReady onPick={onPick} />
      ) : thread || draft ? (
        <ChatView thread={thread} draft={draft} />
      ) : hasProject
        ? <NothingOpen />
        : (
          <EmptyState icon="chat" title={tr('Wybierz folder, w którym mają pracować agenci')} testId="agent-no-project"
            actions={<Button variant="primary" testId="agent-add-project" onClick={() => void createProject()}>{tr('Otwórz folder')}</Button>} />
        )}
    </div>
  );
}
