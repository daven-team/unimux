/** One chat on the desktop: its head, the messages, one card and one field. */
import { useEffect, useRef, type ReactNode } from 'react';
import type { ChatThread, ThreadStatus } from '../../../shared/chat';
import { agentLabel } from '../../../shared/agentNames';
import { providerDisplayName, type ProviderId } from '../../../shared/providers';
import { AgentAvatar } from '../agent/AgentAvatar';
import { BUILTIN, useAgentDirectory, type AgentSummary } from '../agent/agentDirectory';
import { ChatConversation } from '../agent/ChatConversation';
import { chatHost } from '../agent/chatHost';
import { useAgentUi } from '../agent/chatUi';
import { draftKey, useComposerContent } from '../agent/composerContent';
import { focusComposer } from '../agent/focusComposer';
import { candidateNeeds } from '../agent/newChatWith';
import { toldRefusal } from '../agent/nextStep';
import { fixOf } from '../agent/providerFix';
import { useProviderView, whyNotReady } from '../agent/providerReady';
import { initThreadIndex, useIndexState, useThread } from '../agent/threadIndex';
import { useThreadValue } from '../agent/threadStore';
import { useAgent } from '../agent/useAgent';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { ActionButton } from '../ui/ActionButton';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { Icon } from '../ui/Icon';
import { cx } from '../ui/cx';
import type { Action } from '../ui/types';
import { QuickHead, useIsAsking, useTall } from './QuickAsk';
import { agentRows, startSmall, show, toMain, useSmallChat } from './smallChat';
import { EmptyHead, SmallChatHead } from './SmallChatHead';

/** One sentence and the one thing that helps, in the place of the field or over it. */
function Note({ children, action, testId }: { children: ReactNode; action?: Action; testId: string }) {
  return (
    <div className="small-chat__note" role="status" data-testid={testId}>
      <span>{children}</span>
      {action && <ActionButton action={action} size="sm" />}
    </div>
  );
}

const isGone = ({ agentRef }: AgentSummary, known: readonly AgentSummary[]): boolean => !agentRef.startsWith(BUILTIN) && !known.some((a) => a.agentRef === agentRef);

/** Why nobody can write to the agent; null when one can. */
function useClosed(agent: AgentSummary, provider: ProviderId, isLeaving: boolean): ReactNode {
  const { tr } = useI18n();
  const known = useAgentDirectory();
  const settings = useStore((st) => st.s.settings);
  const view = useProviderView(provider);
  if (isGone(agent, known)) return <Note testId="small-chat-gone">{tr('Tego agenta już nie ma.')}</Note>;
  if (view && whyNotReady(view) === 'notInstalled') {
    const install: Action = { label: tr('Zainstaluj'), testId: 'small-chat-install', loading: isLeaving, onClick: (e) => chatHost().fixProvider(e.currentTarget, 'install', provider, () => undefined) };
    return <Note testId="small-chat-not-installed" action={install}>{tr('{name} nie jest zainstalowany.', { name: providerDisplayName(provider, settings) })}</Note>;
  }
  return null;
}

const RESTS: readonly ThreadStatus[] = ['idle', 'error', 'stopped'];

interface ShownChatProps {
  agent: AgentSummary;
  thread: ChatThread | null;
  /** Only its field. */
  isBare: boolean;
}

function ShownChat({ agent, thread, isBare }: ShownChatProps) {
  const { tr } = useI18n();
  const draft = useAgentUi((ui) => ui.draft);
  const provider = thread?.provider ?? draft?.provider ?? agent.provider;
  const shown = thread?.id ?? (draft ? draftKey(draft) : '');
  const { failure, leaving } = useComposerContent(shown);
  const isLeaving = leaving !== undefined;
  const closed = useClosed(agent, provider, isLeaving);
  const view = useProviderView(provider);
  const settings = useStore((st) => st.s.settings);
  // A refusal in the chat or over the field has the same button.
  const isSaid = useThreadValue(shown, (m) => fixOf(toldRefusal(m) ?? undefined) === 'signIn') || fixOf(failure?.code) === 'signIn';
  // Whoever chose an agent or another chat writes next, and what had the focus is gone with the list.
  useEffect(focusComposer, [shown]);
  // Who works or asks is signed in, whatever was read of it before.
  const isSignedOut = view?.signedIn === false && (!thread || RESTS.includes(thread.status));
  const signIn: Action = { label: tr('Zaloguj się'), testId: 'small-chat-sign-in', loading: isLeaving, onClick: (e) => chatHost().fixProvider(e.currentTarget, 'signIn', provider, () => undefined) };
  return (
    <section className="chat-view small-chat__chat" aria-label={agent.name}>
      <ChatConversation thread={thread} draft={draft} onFirstSend={startSmall} isCompact isBare={isBare} closed={closed ?? undefined} />
      {!closed && isSignedOut && !isSaid && (
        <Note testId="small-chat-signed-out" action={signIn}>
          {tr(thread ? 'Zaloguj się do {provider}, żeby pisać dalej.' : 'Zaloguj się do {provider}, żeby zacząć.', { provider: providerDisplayName(provider, settings) })}
        </Note>
      )}
    </section>
  );
}

/** Whom to start a chat with: what the plus of the dock opens. */
function ChooseAgent() {
  const { tr } = useI18n();
  const agents = useAgentDirectory();
  const list = useRef<HTMLDivElement>(null);
  useSmallChat((c) => c.state);
  // There is no search here: all of them stand in the list, which scrolls.
  const rows = agentRows();
  useEffect(() => { list.current?.querySelector('button')?.focus(); }, [rows.length === 0]);
  return (
    <div ref={list} className="small-chat__choose" role="group" aria-label={tr('Nowy czat z')} data-testid="small-chat-choose">
      {rows.map((agent) => {
        const needs = candidateNeeds(agent);
        return (
        <Button key={agent.agentRef} variant="ghost" className="small-chat__agent" testId={`small-chat-agent-${agent.agentRef}`} onClick={() => show({ kind: 'newChat', agentRef: agent.agentRef })}>
          <AgentAvatar agent={agent} size="md" mood={agent.ready ? 'idle' : 'asleep'} />
          <span className="small-chat__agent-name">{agentLabel(agent, agents, tr)}</span>
          {needs && <span className="small-chat__agent-needs">{tr(needs)}</span>}
        </Button>
        );
      })}
      <div className="small-chat__others">
        <Button variant="ghost" className="small-chat__agent" testId="small-chat-new-agent" onClick={() => void toMain({ kind: 'newAgent' })}>
          <span className="small-chat__sign"><Icon name="agent" size={16} /></span>{tr('Nowy agent')}
        </Button>
        <Button variant="ghost" className="small-chat__agent" testId="small-chat-new-group" onClick={() => void toMain({ kind: 'newGroup' })}>
          <span className="small-chat__sign"><Icon name="users" size={16} /></span>{tr('Nowa grupa')}
        </Button>
      </div>
    </div>
  );
}

/** What stands there while there is no chat to show. */
function NoChat({ isWanted }: { isWanted: boolean }) {
  const { tr } = useI18n();
  const index = useIndexState();
  const again = (): void => { initThreadIndex().catch(() => undefined); };
  if (!isWanted) {
    return (
      <EmptyState title={tr('Wybierz folder, w którym mają pracować agenci')} testId="small-chat-no-project"
        actions={<Button variant="primary" testId="small-chat-open-main" onClick={() => void toMain({ kind: 'main' })}>{tr('Otwórz w głównym oknie')}</Button>} />
    );
  }
  if (index === 'failed') return <EmptyState title={tr('Nie udało się wczytać czatu.')} testId="small-chat-unread" actions={<Button testId="small-chat-again" onClick={again}>{tr('Spróbuj ponownie')}</Button>} />;
  return index === 'read' ? <EmptyState title={tr('Tego czatu już nie ma.')} testId="small-chat-no-thread" actions={<Button testId="small-chat-start" onClick={() => show({ kind: 'newChat' })}>{tr('Nowy czat')}</Button>} /> : null;
}

function WithAgent({ agentRef, thread, projectId }: { agentRef: string; thread: ChatThread | null; projectId: string | null }) {
  const agent = useAgent(agentRef, thread?.provider);
  const isAsking = useIsAsking();
  return (
    <>
      {isAsking ? <QuickHead agent={agent} projectId={projectId} /> : <SmallChatHead agent={agent} thread={thread} projectId={projectId} />}
      <ShownChat agent={agent} thread={thread} isBare={isAsking} />
    </>
  );
}

export function SmallChat() {
  const { tr } = useI18n();
  const isRead = useSmallChat((c) => c.state !== null && c.target !== null);
  const target = useSmallChat((c) => c.target);
  const visibleId = useAgentUi((ui) => ui.visibleThreadId);
  const draft = useAgentUi((ui) => ui.draft);
  const thread = useThread(visibleId) ?? null;
  const agentRef = thread?.agentRef ?? draft?.agentRef;
  const isAsking = useIsAsking();
  const page = useTall(isAsking);
  const isChoice = target?.kind === 'newChat' && target.agentRef === undefined;
  return (
    <main ref={page} className={cx('small-chat', isAsking && 'is-asking')} data-testid="desk-chat" aria-busy={!isRead}>
      {!isRead ? <EmptyHead /> : agentRef ? <WithAgent agentRef={agentRef} thread={thread} projectId={thread?.projectId ?? draft?.projectId ?? null} /> : (
        <>
          <SmallChatHead agent={null} title={visibleId === null ? tr('Nowy czat') : undefined} thread={null} projectId={null} />
          {isChoice ? <ChooseAgent /> : <NoChat isWanted={visibleId !== null} />}
        </>
      )}
    </main>
  );
}
