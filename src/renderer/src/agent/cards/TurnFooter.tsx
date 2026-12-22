import { useI18n } from '../../i18n';
import { formatDuration, formatTokens } from '../chatText';
import type { Entry } from '../threadModel';

export type TurnEndEntry = Extract<Entry, { kind: 'turnEnd' }>;

export function TurnFooter({ entry: { status, durationMs, usage } }: { entry: TurnEndEntry }) {
  const { tr, language } = useI18n();
  const tokens = usage && formatTokens(usage.tokens, language);
  return (
    <div className="chat-footer">
      {status.status === 'interrupted' && <span>{tr('Przerwano')}</span>}
      <span>{formatDuration(durationMs)}</span>
      {tokens && <span>{tokens}</span>}
      {usage?.model && <span>{usage.model}</span>}
    </div>
  );
}
