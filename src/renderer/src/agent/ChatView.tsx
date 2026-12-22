/** One thread, or the draft of one: its head, its messages, what waits for the user and the composer. */
import { useCallback, useEffect } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { ProviderIcon } from '../components/ProviderIcons';
import { useI18n } from '../i18n';
import { IconButton } from '../ui/IconButton';
import { startFromDraft, useAgent, useAgentUi, type DraftThread } from './agentUi';
import { ChatRowView } from './cards/ChatRowView';
import { Composer } from './Composer';
import { draftKey } from './composerContent';
import { composerField } from './composerField';
import { MessageList } from './MessageList';
import { PendingApprovals } from './PendingApprovals';
import type { ChatRow } from './threadModel';
import { useThreadTitle } from './threadMarks';

function ChatHead({ thread, agentRef }: { thread: ChatThread | null; agentRef: string }) {
  const { tr } = useI18n();
  const titleOf = useThreadTitle();
  const agent = useAgent(agentRef, thread?.provider);
  const isPanelOpen = useAgentUi((ui) => ui.rightPanel !== null);
  return (
    <header className="chat-head">
      <ProviderIcon provider={agent.provider} />
      <span className="chat-head__agent">{agent.name}</span>
      <h2 className="chat-head__title">{thread ? titleOf(thread) : tr('Nowy wątek')}</h2>
      <IconButton
        icon="panel-right"
        label={tr('Szczegóły')}
        pressed={isPanelOpen}
        testId="chat-panel-toggle"
        onClick={() => useAgentUi.setState({ rightPanel: isPanelOpen ? null : 'details' })}
      />
    </header>
  );
}

function ThreadMessages({ threadId }: { threadId: string }) {
  const renderRow = useCallback((row: ChatRow) => <ChatRowView threadId={threadId} row={row} />, [threadId]);
  return (
    <>
      <MessageList threadId={threadId} renderRow={renderRow} />
      <PendingApprovals threadId={threadId} />
    </>
  );
}

/** One of the two is set. */
export function ChatView({ thread, draft }: { thread: ChatThread | null; draft: DraftThread | null }) {
  const threadId = thread?.id ?? null;
  const shown = threadId ?? (draft && draftKey(draft));

  // Whoever opened a chat writes next, unless a request in it took the focus or the user is typing somewhere else.
  useEffect(() => {
    if (!document.activeElement?.closest('.chat-request, input, textarea')) composerField()?.focus();
  }, [shown]);

  return (
    <section className="chat-view" data-testid="chat-view">
      <ChatHead thread={thread} agentRef={thread?.agentRef ?? draft?.agentRef ?? ''} />
      {threadId === null ? <div className="chat-view__blank" /> : <ThreadMessages threadId={threadId} />}
      <Composer threadId={threadId} draft={draft} onFirstSend={(input) => startFromDraft(draft!, input)} />
    </section>
  );
}
