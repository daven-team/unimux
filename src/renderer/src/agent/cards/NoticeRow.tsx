import type { MessageKey } from '../../../../shared/i18n';
import { useI18n } from '../../i18n';
import { Callout } from '../../ui/Callout';
import type { Entry } from '../threadModel';

export function NoticeRow({ entry: { level, key, params } }: { entry: Extract<Entry, { kind: 'notice' }> }) {
  const { tr } = useI18n();
  // The service sends keys of the message tables; one it does not know yet shows as it is.
  const text = tr(key as MessageKey, params);
  if (level === 'info') return <div className="chat-notice-line">{text}</div>;
  return <Callout tone={level === 'error' ? 'danger' : 'warning'}>{text}</Callout>;
}
