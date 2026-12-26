/** The head of the small chat: whose chat it is, which one, and the three buttons of the window. */
import { useRef, type PointerEvent } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { isListed, saidAt } from '../../../shared/chatList';
import { markOf } from '../../../shared/stateMarks';
import { AgentAvatar } from '../agent/AgentAvatar';
import { agentStatus, moodOf, type AgentSummary } from '../agent/agentDirectory';
import { listThreads } from '../agent/threadIndex';
import { statusState, useThreadTitle } from '../agent/threadMarks';
import { StatusMark, type StatusKind } from '../components/StatusMark';
import { useI18n } from '../i18n';
import { toast } from '../store';
import { Button } from '../ui/Button';
import { openMenuAt } from '../ui/ContextMenu';
import { IconButton } from '../ui/IconButton';
import type { MenuItem } from '../ui/types';
import { openShownInMain, setPinned, show, toMain, useSmallChat } from './smallChat';

const MAX_CHATS = 8;
/** Pulling the head further than this moves the window; less is a click. */
const PULL_PX = 4;

/** The mark of the state of a chat; an unread answer has none, it is on the screen. */
function markOfChat(thread: ChatThread): StatusKind | undefined {
  const mark = markOf(statusState(agentStatus([thread]), [thread]) ?? 'question', 'chat');
  return mark && mark !== 'count' ? mark : undefined;
}

/** The last chats with an agent, the one on the screen among them. */
export function lastChats(agentRef: string, shownId: string | null): ChatThread[] {
  const all = listThreads({ agentRef }).filter((t) => isListed(t) || t.id === shownId).sort((a, b) => saidAt(b) - saidAt(a));
  const last = all.slice(0, MAX_CHATS);
  const shown = all.find((t) => t.id === shownId);
  return !shown || last.includes(shown) ? last : [...last.slice(0, -1), shown];
}

interface SmallChatHeadProps {
  /** Null while an agent is chosen. */
  agent: AgentSummary | null;
  thread: ChatThread | null;
  projectId: string | null;
}

export function SmallChatHead({ agent, thread, projectId }: SmallChatHeadProps) {
  const { tr } = useI18n();
  const isPinned = useSmallChat((c) => c.isPinned);
  const projects = useSmallChat((c) => c.state?.projects ?? NONE);
  const pins = useSmallChat((c) => c.state?.pins ?? null);
  const titleOf = useThreadTitle();
  const pressedAt = useRef<{ x: number; y: number } | null>(null);
  const nameOf = (id: string | null) => projects.find((p) => p.id === id)?.name ?? '';
  const title = thread ? titleOf(thread) : tr('Nowy czat');
  const project = nameOf(projectId);
  const line = project ? `${title} · ${project}` : title;

  /** A click stays a click: the window library takes the pointer only once it moved. */
  const onPointerDown = (e: PointerEvent): void => {
    pressedAt.current = e.button === 0 ? { x: e.screenX, y: e.screenY } : null;
  };
  const onPointerMove = (e: PointerEvent): void => {
    const from = pressedAt.current;
    if (!from || Math.hypot(e.screenX - from.x, e.screenY - from.y) <= PULL_PX) return;
    pressedAt.current = null;
    setPinned(true);
    void window.mc.desk.dragChat();
  };
  const onPointerUp = (): void => { pressedAt.current = null; };

  const chatMenu = (agentRef: string): MenuItem[] => {
    const chats = lastChats(agentRef, thread?.id ?? null);
    return [
      { id: 'new', label: tr('Nowy czat'), icon: 'plus', testId: 'small-chat-new', onSelect: () => show({ kind: 'newChat', agentRef, ...(projectId !== null && { projectId }) }) },
      ...(chats.length > 0 ? [{ separator: true } as const] : []),
      ...chats.map((chat): MenuItem => {
        const mark = markOfChat(chat);
        return {
          id: chat.id, label: titleOf(chat), description: nameOf(chat.projectId) || undefined, checked: chat.id === thread?.id,
          media: mark ? <StatusMark kind={mark} /> : undefined, testId: `small-chat-thread-${chat.id}`, onSelect: () => show({ kind: 'thread', threadId: chat.id }),
        };
      }),
      { separator: true },
      { id: 'all', label: tr('Wszystkie czaty'), testId: 'small-chat-all', onSelect: () => void toMain({ kind: 'chats', agentRef }) },
    ];
  };
  const moreMenu = ({ agentRef }: AgentSummary): MenuItem[] => {
    const isInDock = pins?.includes(agentRef);
    const pin = (): void => { window.mc.desk.pinAgent(agentRef, !isInDock).catch((error: unknown) => toast(String(error), 'error')); };
    return [
      { id: 'main', label: tr('Otwórz w głównym oknie'), icon: 'external', testId: 'small-chat-to-main', onSelect: openShownInMain },
      ...(pins === null ? [] : [{ id: 'dock', label: tr(isInDock ? 'Usuń z doku' : 'Przypnij w doku'), testId: 'small-chat-dock', onSelect: pin }]),
    ];
  };

  return (
    <header
      className="small-chat__head" data-testid="small-chat-head"
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerLeave={onPointerUp}
      onDoubleClick={(e) => { if (!(e.target as Element).closest('button')) openShownInMain(); }}
    >
      {agent && <AgentAvatar agent={agent} size="lg" mood={moodOf(thread ? [thread] : [], agent)} mark={thread ? markOfChat(thread) : undefined} />}
      <div className="small-chat__who">
        <h1 className="small-chat__name" data-testid="small-chat-name">{agent?.name ?? tr('Nowy czat')}</h1>
        {agent && (
          <Button variant="ghost" size="sm" iconRight="chevron-down" className="small-chat__line" title={line} aria-haspopup="menu" testId="small-chat-chats" onClick={(e) => openMenuAt(e.currentTarget, chatMenu(agent.agentRef), { label: tr('Czaty') })}>
            {line}
          </Button>
        )}
      </div>
      <IconButton icon={isPinned ? 'unpin' : 'pin'} pressed={isPinned} label={tr(isPinned ? 'Zamykaj po kliknięciu obok' : 'Nie zamykaj')} testId="small-chat-pin" onClick={() => setPinned(!isPinned)} />
      {agent && <IconButton icon="more-horizontal" label={tr('Więcej')} aria-haspopup="menu" testId="small-chat-more" onClick={(e) => openMenuAt(e.currentTarget, moreMenu(agent), { label: tr('Więcej') })} />}
      <IconButton icon="close" label={tr('Zamknij')} testId="small-chat-close" onClick={() => void window.mc.desk.closeChat()} />
    </header>
  );
}
const NONE: readonly { id: string; name: string }[] = [];
