import { useContext } from 'react';
import type { SubagentStatus } from '../../../../shared/chatEvents';
import type { MessageKey } from '../../../../shared/i18n';
import { Words } from '../../ui/Words';
import { useI18n } from '../../i18n';
import { Card } from '../../ui/Card';
import { Badge } from '../../ui/Badge';
import { Spinner } from '../../ui/Spinner';
import type { Tone } from '../../ui/types';
import type { CardProps } from './entries';
import { RefusedSteps } from './threadContext';

const STATUSES: Record<SubagentStatus, { text: MessageKey; tone: Tone }> = {
  running: { text: 'pracuje', tone: 'warning' },
  done: { text: 'gotowe', tone: 'ok' },
  failed: { text: 'błąd', tone: 'danger' },
};

export function SubagentCard({ entry: { item, streaming } }: CardProps<'subagent'>) {
  const { tr } = useI18n();
  const isRefused = useContext(RefusedSteps).has(item);
  const status = STATUSES[item.status];
  return (
    <Card padding="none" className="chat-card">
      <div className="chat-card__head">
        <span className="chat-subagent__name">{item.name}</span>
        {streaming && item.status === 'running' && <Spinner size={12} />}
        {status && !isRefused && <Badge tone={status.tone}>{tr(status.text)}</Badge>}
      </div>
      {item.description && <div className="chat-subagent__text" tabIndex={0}><Words text={item.description} /></div>}
    </Card>
  );
}
