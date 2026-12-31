/** What a thread shows about itself in a list or a tab: only a state that means something, always with its explanation. */
import type { ChatThread } from '../../../shared/chat';
import type { MessageKey } from '../../../shared/i18n';
import { useI18n } from '../i18n';
import { Badge } from '../ui/Badge';
import { cx } from '../ui/cx';
import { StatusMark as StateMark } from '../components/StatusMark';
import { markOf, wordOf, type AppState } from '../../../shared/stateMarks';
import { shownTitle } from './machineLine';
import type { AgentStatus } from './agentDirectory';
import './agentList.css';

/** It cannot run at all: no state of its work. */
const UNUSABLE = { notReady: 'Dostawca niegotowy', broken: 'Nie można użyć pliku agenta' } as const satisfies Record<string, MessageKey>;

const STATES: Readonly<Record<Exclude<AgentStatus, 'needsYou'>, AppState>> = { working: 'working', error: 'failed', cutOff: 'cutOff', limit: 'limit', idle: 'rest' };

/** The state of `threads`, whose status is `status`; null while they need the user and do not say for what. */
export function statusState(status: AgentStatus, threads: readonly ChatThread[]): AppState | null {
  if (status !== 'needsYou') return STATES[status];
  // A request of a running session comes first, and it may be for anything.
  return threads.some((t) => t.openQuestions) && !threads.some((t) => t.status === 'needsYou') ? 'question' : null;
}

/** The word of a status; null when there is nothing to say. */
export function statusWord(status: AgentStatus, threads: readonly ChatThread[]): MessageKey | null {
  const state = statusState(status, threads);
  return state === null ? 'Czeka na Ciebie' : wordOf(state)?.key ?? null;
}

interface StatusMarkProps {
  status: AgentStatus | keyof typeof UNUSABLE;
  /** What it is shown for: a chat may say what it needs. */
  threads?: readonly ChatThread[];
  /** A text beside it says so already. */
  isSaid?: boolean;
}

/** The mark of the state; nothing for an idle thread. A ring is an agent that cannot run at all. */
export function StatusMark({ status, threads = [], isSaid = false }: StatusMarkProps) {
  const { tr } = useI18n();
  if (status === 'notReady' || status === 'broken') {
    const label = tr(UNUSABLE[status]);
    return <span role="img" aria-label={label} title={label} className={cx('agent-mark', `agent-mark--${status}`)} />;
  }
  const word = statusWord(status, threads);
  const mark = markOf(statusState(status, threads) ?? 'question', 'chat');
  // Unread answers have a number of their own (`UnreadBadge`).
  if (!mark || mark === 'count' || !word) return null;
  return <StateMark kind={mark} label={isSaid ? undefined : tr(word)} />;
}

export function UnreadBadge({ count }: { count: number }) {
  const { tr } = useI18n();
  if (count <= 0) return null;
  const label = tr('Nieprzeczytane: {count}', { count });
  return <Badge role="img" aria-label={label} title={label}>{count > 99 ? '99+' : count}</Badge>;
}

/** What a chat is called: the main chat by what it is, a thread by its title, which a new one has none of until its first turn. */
export function useThreadTitle(): (thread: ChatThread) => string {
  const { tr } = useI18n();
  return (thread) => (thread.isMain && thread.titleSource !== 'user' ? tr('Główny czat') : shownTitle(thread) || tr('Nowy wątek'));
}
