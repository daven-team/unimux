/** What a thread shows about itself in a list or a tab: only a state that means something, always with its explanation. */
import type { ChatThread } from '../../../shared/chat';
import type { MessageKey } from '../../../shared/i18n';
import { useI18n } from '../i18n';
import { Badge } from '../ui/Badge';
import { cx } from '../ui/cx';
import { Spinner } from '../ui/Spinner';
import type { AgentStatus } from './agentDirectory';
import './agentList.css';

const LABELS: Record<Exclude<AgentStatus, 'idle'> | 'notReady' | 'broken', MessageKey> = {
  needsYou: 'Potrzebuje Ciebie', working: 'Pracuje', error: 'Błąd', notReady: 'Dostawca niegotowy',
  broken: 'Nie można użyć pliku agenta',
};

/** A dot for what waits for the user, a spinner for work; nothing for an idle thread. */
export function StatusMark({ status }: { status: AgentStatus | 'notReady' | 'broken' }) {
  const { tr } = useI18n();
  if (status === 'idle') return null;
  const label = tr(LABELS[status]);
  return (
    <span role="img" aria-label={label} title={label} className={cx('agent-mark', `agent-mark--${status}`)}>
      {status === 'working' && <Spinner size={12} />}
    </span>
  );
}

export function UnreadBadge({ count }: { count: number }) {
  const { tr } = useI18n();
  if (count <= 0) return null;
  const label = tr('Nieprzeczytane: {count}', { count });
  return <Badge tone="accent" role="img" aria-label={label} title={label}>{count > 99 ? '99+' : count}</Badge>;
}

/** The title of a thread; a new one has none until its first turn. */
export function useThreadTitle(): (thread: ChatThread) => string {
  const { tr } = useI18n();
  return ({ title }) => title || tr('Nowy wątek');
}
