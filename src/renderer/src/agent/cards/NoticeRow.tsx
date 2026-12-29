import { useContext, useState } from 'react';
import type { MessageKey } from '../../../../shared/i18n';
import { useI18n } from '../../i18n';
import { setPaused, usePaused } from '../../pause';
import { useStore } from '../../store';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { Problem } from '../../ui/Problem';
import type { Action } from '../../ui/types';
import { chatFailure } from '../chatCall';
import { chatHost } from '../chatHost';
import { changeContent } from '../composerContent';
import { composerField } from '../composerField';
import { shortTokens } from '../context/tokens';
import { START_REFUSALS, startNotice } from '../nextStep';
import { fixOf, toldText, useProviderFix } from '../providerFix';
import { useThread } from '../threadIndex';
import { isNewestNotice, routedHere, type Entry } from '../threadModel';
import { useThreadValue } from '../threadStore';
import { chatWire } from '../wire';
import { RoutedRequests, useRowThread } from './threadContext';

/** The message of a group waits for the end of the pause (`WAITS_FOR_TEAM` in `orchestration/conductor.rs`). */
const WAITS_FOR_TEAM = 'Automatyzacja jest wstrzymana. Ta wiadomość czeka, aż ją wznowisz.';

/** What stands for the keys that are no sentence. */
const NOTICES: Readonly<Record<string, MessageKey>> = {
  'chat.compacted': 'Skompaktowano rozmowę: {before} -> {after} tokenów',
  'chat.compacted.plain': 'Skompaktowano rozmowę.',
  'chat.compact.failed': 'Nie udało się skompaktować rozmowy: {reason}',
  'chat.compact.nothing': 'Nie ma jeszcze czego kompaktować.',
};

/** The numbers of a summary as the ring says them, and its reason in the language of the app when the service has a text for it. */
function saidParams(key: string, params: Record<string, string>, { language, errorText }: ReturnType<typeof useI18n>): Record<string, string> {
  if (key === 'chat.compacted') return Object.fromEntries(Object.entries(params).map(([name, value]) => [name, /^\d+$/.test(value) ? shortTokens(Number(value), language) : value]));
  return key === 'chat.compact.failed' && params.reason !== undefined ? { ...params, reason: errorText(params.reason) } : params;
}

export function NoticeRow({ entry: { id, level, key, params, at } }: { entry: Extract<Entry, { kind: 'notice' }> }) {
  const i18n = useI18n();
  const { tr } = i18n;
  const threadId = useRowThread();
  const thread = useThread(threadId);
  const provider = thread?.provider;
  const isLast = useThreadValue(threadId, (m) => startNotice(m) === id);
  const isWaiting = useThreadValue(threadId, (m) => m.queue.length > 0);
  const requests = useThreadValue(threadId, (m) => routedHere(m, id));
  const routed = useContext(RoutedRequests);
  const settings = useStore((st) => st.s.settings);
  const isNewest = useThreadValue(threadId, (m) => key === WAITS_FOR_TEAM && isNewestNotice(m, id));
  // The small chat does not know the requests of a group: there the newest one counts as held.
  const isHeld = usePaused() && isNewest && (routed?.isHeld ?? true);
  const [said, setSaid] = useState('');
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

  /** The button goes with the pause: the keyboard goes on in the message. */
  async function resume(): Promise<void> {
    if (!await setPaused(false)) return;
    composerField()?.focus();
    setSaid(tr('Automatyzacje znów działają.'));
  }

  const again: Action = { label: tr('Spróbuj ponownie'), loading: isSending, testId: `chat-notice-again-${id}`, onClick: () => void sendFirst() };
  const fixes = fixOf(code);
  const fix = useProviderFix(isLast ? fixes : null, provider, { failedAt: at, onSignedIn: () => void sendFirst(), again: isWaiting ? again : undefined, model: { id: thread?.model ?? null, pick: () => chatHost().openModelPicker(threadId) } });
  // The service sends keys of the message tables; one it does not know yet shows as it is.
  const text = key === WAITS_FOR_TEAM && !isHeld ? tr('Wiadomość czekała na wznowienie automatyzacji.') : tr(NOTICES[key] ?? (key as MessageKey), saidParams(key, params, i18n));
  if (level === 'info') {
    const line = (
      <div className="chat-notice-line">
        {text}
        {isHeld && <Button size="sm" testId={`chat-notice-resume-${id}`} onClick={() => void resume()}>{tr('Wznów')}</Button>}
        {isNewest && <span role="status" className="sr-only">{said}</span>}
      </div>
    );
    return routed && requests ? <routed.Rows ids={requests.split(',')}>{line}</routed.Rows> : line;
  }
  const raw = code === 'versionBlocked' || code === 'versionTooOld' ? text : null;
  if (fix) return <Problem raw={raw} action={fix.action} second={fix.second} testId={`chat-notice-${id}`}>{fix.text}</Problem>;
  if (fixes && provider) return <Problem raw={raw} announce={false} testId={`chat-notice-${id}`}>{toldText(fixes, provider, settings, tr)}</Problem>;
  return <Problem mark={level === 'error' ? undefined : <Icon name="warning" size={16} />} announce={isLast} testId={`chat-notice-${id}`}>{text}</Problem>;
}
