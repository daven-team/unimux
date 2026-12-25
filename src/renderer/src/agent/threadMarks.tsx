/** What a thread shows about itself in a list or a tab: only a state that means something, always with its explanation. */
import type { ChatThread } from '../../../shared/chat';
import type { MessageKey } from '../../../shared/i18n';
import { useI18n } from '../i18n';
import { Badge } from '../ui/Badge';
import { cx } from '../ui/cx';
import { StatusMark as StateMark } from '../components/StatusMark';
import type { MarkKind } from '../../../shared/stateMarks';
import type { AgentStatus } from './agentDirectory';
import './agentMode.css';

const LABELS: Record<Exclude<AgentStatus, 'idle'> | 'notReady' | 'broken', MessageKey> = {
  needsYou: 'Potrzebuje Ciebie', working: 'Pracuje', error: 'Błąd', cutOff: 'Przerwane', limit: 'Osiągnięto limit użycia', notReady: 'Dostawca niegotowy',
  broken: 'Nie można użyć pliku agenta',
};

const MARKS: Record<Exclude<AgentStatus, 'idle'>, MarkKind> = { needsYou: 'ask', working: 'working', error: 'error', cutOff: 'ask', limit: 'limit' };

/** The mark of the state; nothing for an idle thread. A ring is an agent that cannot run at all. */
export function StatusMark({ status }: { status: AgentStatus | 'notReady' | 'broken' }) {
  const { tr } = useI18n();
  if (status === 'idle') return null;
  const label = tr(LABELS[status]);
  if (status !== 'notReady' && status !== 'broken') return <StateMark kind={MARKS[status]} label={label} />;
  return <span role="img" aria-label={label} title={label} className={cx('agent-mark', `agent-mark--${status}`)} />;
}

export function UnreadBadge({ count }: { count: number }) {
  const { tr } = useI18n();
  if (count <= 0) return null;
  const label = tr('Nieprzeczytane: {count}', { count });
  return <Badge role="img" aria-label={label} title={label}>{count > 99 ? '99+' : count}</Badge>;
}

/** The title of a thread; a new one has none until its first turn. */
export function useThreadTitle(): (thread: ChatThread) => string {
  const { tr } = useI18n();
  return ({ title }) => title || tr('Nowy wątek');
}
