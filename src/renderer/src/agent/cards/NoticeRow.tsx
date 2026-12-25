import type { MessageKey } from '../../../../shared/i18n';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import { Problem } from '../../ui/Problem';
import { chatFailure } from '../chatCall';
import { changeContent } from '../composerContent';
import { withFolderTrust } from '../folderTrust';
import { START_REFUSALS, startNotice } from '../nextStep';
import { fixOf, useProviderFix } from '../providerFix';
import { useThread } from '../threadIndex';
import type { Entry } from '../threadModel';
import { useThreadValue } from '../threadStore';
import { chatWire } from '../wire';
import { useRowThread } from './threadContext';

export function NoticeRow({ entry: { id, level, key, params } }: { entry: Extract<Entry, { kind: 'notice' }> }) {
  const { tr } = useI18n();
  const threadId = useRowThread();
  const provider = useThread(threadId)?.provider;
  const isLast = useThreadValue(threadId, (m) => startNotice(m) === id);
  const code = START_REFUSALS[key];

  /** The message whose start failed is back in the queue. */
  async function sendFirst(): Promise<void> {
    const [first] = chatWire().store(threadId).get().queue;
    if (!first) return;
    const failure = await chatFailure(() => withFolderTrust(() => window.mc.chat.sendQueued(threadId, first.id)));
    if (failure) changeContent(threadId, { failure });
  }

  const fix = useProviderFix(isLast ? fixOf(code) : null, provider, () => void sendFirst());
  // The service sends keys of the message tables; one it does not know yet shows as it is.
  const text = tr(key as MessageKey, params);
  if (level === 'info') return <div className="chat-notice-line">{text}</div>;
  if (fix) return <Problem raw={code === 'versionBlocked' || code === 'versionTooOld' ? text : null} action={fix.action} testId={`chat-notice-${id}`}>{fix.text}</Problem>;
  return <Problem mark={level === 'error' ? undefined : <Icon name="warning" size={16} />} announce={isLast} testId={`chat-notice-${id}`}>{text}</Problem>;
}
