/** Tells the window which chats are open (shell/openChats.ts): Ctrl+Tab walks them together with the open files. */
import { useEffect, useMemo } from 'react';
import { agentModeSettingsOf, shownThreadsOf } from '../../../shared/chat';
import { isUnseen, letters } from '../../../shared/chatList';
import { useAgentLooks } from '../catalog/agentLooks';
import { showTerminalTabs } from '../files';
import { useI18n } from '../i18n';
import { isChatKey, useOpenChats, type OpenChat } from '../shell/openChats';
import { useStore } from '../store';
import { AgentAvatar } from './AgentAvatar';
import { agentStatus, moodOf } from './agentDirectory';
import { openThread, useAgent, useAgentUi } from './agentUi';
import { UnseenDot } from './ListRow';
import { shownTitle } from './machineLine';
import { useThread, useThreads } from './threadIndex';
import { StatusMark, UnreadBadge } from './threadMarks';

/** The chat that starts with its first message. */
const DRAFT = 'chat:draft';
const keyOf = (threadId: string): string => `chat:${threadId}`;
const threadIdOf = (key: string): string | null => (isChatKey(key) && key !== DRAFT ? key.slice(5) : null);

const frontOf = ({ visibleThreadId, draft }: { visibleThreadId: string | null; draft: unknown }): string | null => (visibleThreadId !== null ? keyOf(visibleThreadId) : draft ? DRAFT : null);

function useChat(chatKey: string) {
  const thread = useThread(threadIdOf(chatKey));
  const draft = useAgentUi((ui) => ui.draft);
  const agent = useAgent(thread?.agentRef ?? draft?.agentRef ?? '', thread?.provider ?? draft?.provider);
  return { thread, agent };
}

interface PartProps {
  chatKey: string;
}

function Face({ chatKey }: PartProps) {
  const { thread, agent } = useChat(chatKey);
  useAgentLooks(thread ? [thread] : []);
  return <AgentAvatar agent={agent} mood={moodOf(thread ? [thread] : [], agent)} size="xs" />;
}

function Title({ chatKey }: PartProps) {
  const { thread, agent } = useChat(chatKey);
  return shownTitle(thread ?? '') || agent.name;
}

function Mark({ chatKey }: PartProps) {
  const { tr } = useI18n();
  const thread = useThread(threadIdOf(chatKey));
  if (!thread) return null;
  const status = agentStatus([thread]);
  if (status !== 'idle') return <StatusMark status={status} threads={[thread]} />;
  return isUnseen(thread) ? <UnseenDot label={tr('Nowa odpowiedź')} /> : <UnreadBadge count={letters(thread)} />;
}

const parts = { Face, Title, Mark };

function open(key: string): void {
  const threadId = threadIdOf(key);
  if (threadId === null) showTerminalTabs();
  else openThread(threadId);
}

/** Draws nothing; it lives as long as the chat. */
export function ChatTabs(): null {
  const settings = useStore((st) => st.s.settings);
  const projects = useStore((st) => st.s.projects);
  const activeProjectId = useStore((st) => st.s.activeProjectId);
  const threads = useThreads();
  const front = useAgentUi(frontOf);
  const { thread, agent } = useChat(front ?? DRAFT);
  const frontName = front === null ? null : [shownTitle(thread ?? ''), agent.name].filter(Boolean).join(', ');

  const chats = useMemo((): OpenChat[] => {
    const agentMode = agentModeSettingsOf(settings);
    // The ones the user left last come first: after a start nothing was used yet.
    const ids = [...new Set([...shownThreadsOf(agentMode), ...agentMode.openThreads])].filter((id) => agentMode.openThreads.includes(id));
    const open = ids.flatMap((id) => threads.find((t) => t.id === id) ?? [])
      .filter((t) => settings.stripScope !== 'project' || t.projectId === activeProjectId);
    return [
      ...(front === DRAFT ? [{ key: DRAFT }] : []),
      ...open.map((t) => ({ key: keyOf(t.id), place: t.projectId === activeProjectId ? undefined : projects.find((p) => p.id === t.projectId)?.name })),
    ];
  }, [settings, projects, activeProjectId, threads, front]);

  useEffect(() => { useOpenChats.setState({ chats, parts, open }); }, [chats]);
  useEffect(() => { useOpenChats.setState({ frontName }); }, [frontName]);
  // At once: the order of use must not see the chat before while another one opens over a file.
  useEffect(() => {
    const follow = () => { if (useOpenChats.getState().front !== frontOf(useAgentUi.getState())) useOpenChats.setState({ front: frontOf(useAgentUi.getState()) }); };
    follow();
    return useAgentUi.subscribe(follow);
  }, []);
  return null;
}
