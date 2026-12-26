import { useContext, useState } from 'react';
import type { MessageKey } from '../../../../shared/i18n';
import { useI18n } from '../../i18n';
import { useStore } from '../../store';
import { Icon } from '../../ui/Icon';
import { Problem } from '../../ui/Problem';
import type { Action } from '../../ui/types';
import { chatFailure } from '../chatCall';
import { chatHost } from '../chatHost';
import { changeContent } from '../composerContent';
import { composerField } from '../composerField';
import { START_REFUSALS, startNotice } from '../nextStep';
import { fixOf, toldText, useProviderFix } from '../providerFix';
import { useThread } from '../threadIndex';
import { routedHere, type Entry } from '../threadModel';
import { useThreadValue } from '../threadStore';
import { chatWire } from '../wire';
import { RoutedRequests, useRowThread } from './threadContext';

/** Notices that earlier builds saved in the chats, by the words they have now. */
const NEW_WORDS: Readonly<Record<string, MessageKey>> = {
  'Serwer MCP unimux nie działa, więc {provider} nie może zapytać Cię o zgodę: działania, które jej wymagają, zostaną odrzucone. Uruchom serwer w panelu Zespół AI i zacznij nowy wątek.':
    'Nie mogę teraz zapytać Cię o zgodę, więc odrzucam wszystko, co jej wymaga. Spróbuj w nowym czacie.',
};

export function NoticeRow({ entry: { id, level, key, params, at } }: { entry: Extract<Entry, { kind: 'notice' }> }) {
  const { tr } = useI18n();
  const threadId = useRowThread();
  const provider = useThread(threadId)?.provider;
  const isLast = useThreadValue(threadId, (m) => startNotice(m) === id);
  const isWaiting = useThreadValue(threadId, (m) => m.queue.length > 0);
  const requests = useThreadValue(threadId, (m) => routedHere(m, id));
  const routed = useContext(RoutedRequests);
  const settings = useStore((st) => st.s.settings);
  const [isSending, setSending] = useState(false);
  const code = START_REFUSALS[key];

  /** The message whose start failed is back in the queue. */
  async function sendFirst(): Promise<void> {
    const [first] = chatWire().store(threadId).get().queue;
    if (!first) return;
    setSending(true);
    // The button goes once the agent starts.
    composerField()?.focus();
    const failure = await chatFailure(() => chatHost().withFolderTrust(() => window.mc.chat.sendQueued(threadId, first.id)));
    if (failure) changeContent(threadId, { failure });
    setSending(false);
  }

  const again: Action = { label: tr('Spróbuj ponownie'), loading: isSending, testId: `chat-notice-again-${id}`, onClick: () => void sendFirst() };
  const fixes = fixOf(code);
  const fix = useProviderFix(isLast ? fixes : null, provider, { failedAt: at, onSignedIn: () => void sendFirst(), again: isWaiting ? again : undefined });
  // The service sends keys of the message tables; one it does not know yet shows as it is.
  const text = tr(NEW_WORDS[key] ?? key as MessageKey, params);
  if (level === 'info') {
    const line = <div className="chat-notice-line">{text}</div>;
    return routed && requests ? <routed.Rows ids={requests.split(',')}>{line}</routed.Rows> : line;
  }
  const raw = code === 'versionBlocked' || code === 'versionTooOld' ? text : null;
  if (fix) return <Problem raw={raw} action={fix.action} second={fix.second} testId={`chat-notice-${id}`}>{fix.text}</Problem>;
  if (fixes && provider) return <Problem raw={raw} announce={false} testId={`chat-notice-${id}`}>{toldText(fixes, provider, settings, tr)}</Problem>;
  return <Problem mark={level === 'error' ? undefined : <Icon name="warning" size={16} />} announce={isLast} testId={`chat-notice-${id}`}>{text}</Problem>;
}
