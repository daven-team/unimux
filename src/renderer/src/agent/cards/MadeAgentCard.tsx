/** The agent that was made in the chat, with the way to it. */
import { agentModeSettingsOf, shownThreadsOf } from '../../../../shared/chat';
import { chatToOpen } from '../../../../shared/chatList';
import { useI18n } from '../../i18n';
import { getS } from '../../store';
import { Button } from '../../ui/Button';
import { AgentAvatar } from '../AgentAvatar';
import { useAgent } from '../agentUi';
import { goToThread } from '../ChatRows';
import { newChat } from '../newChatMenu';
import { getThread, listThreads } from '../threadIndex';

export function MadeAgentCard({ agentRef, threadId }: { agentRef: string; threadId: string }) {
  const { tr } = useI18n();
  const agent = useAgent(agentRef);

  function open(): void {
    const projectId = getThread(threadId)?.projectId ?? getS().activeProjectId;
    if (projectId === null) return;
    const chat = chatToOpen(listThreads({ agentRef, projectId }), shownThreadsOf(agentModeSettingsOf(getS().settings)));
    if (chat) goToThread(chat.id);
    else newChat(agentRef, projectId);
  }

  return (
    <div className="chat-made-agent" data-testid="chat-made-agent">
      <AgentAvatar agent={agent} size="md" />
      <span className="chat-made-agent__name" title={agent.job}>{agent.name}</span>
      {!agent.gone && !agent.broken && <Button size="sm" aria-label={`${tr('Otwórz')}: ${agent.name}`} testId="chat-made-agent-open" onClick={open}>{tr('Otwórz')}</Button>}
    </div>
  );
}
