/** What the user can do after the last turn of a thread when it failed or was stopped, and what that sends. */
import { GO_ON_TEXT, type ChatErrorCode, type UserInput } from '../../../shared/chat';
import type { MessageKey } from '../../../shared/i18n';
import { SIGN_IN_KEY, type ThreadModel } from './threadModel';

export { limitResetAt, limitTimeParts, windowsNow } from '../../../shared/limitReset';

/** `again`: the agent did nothing yet, so its message goes out once more. `goOn`: what it did stands, and it goes on from there. */
export type NextStep = 'again' | 'goOn';

/** What the board of all chats says of such a turn. */
export const CUT_OFF: MessageKey = 'Praca została przerwana, gdy unimux się zamknął';

/** The place of the end of the last turn; -1 while a turn runs or starts, or when a message to others came after it. */
function lastEnd(m: ThreadModel): number {
  if (m.working || m.starting || m.hasNewer) return -1;
  for (let i = m.order.length - 1; i >= 0; i--) {
    const kind = m.entries.get(m.order[i])?.kind;
    if (kind === 'turnEnd') return i;
    if (kind === 'user') return -1;
  }
  return -1;
}

/** The notices of a start that did not happen (`notices.rs`), as the refusals they are. */
export const START_REFUSALS: Partial<Record<string, ChatErrorCode>> = {
  [SIGN_IN_KEY]: 'signedOut',
  'Wersja {version} dostawcy {provider} jest zablokowana: {reason}. Zaktualizuj ją.': 'versionBlocked',
  'Tryb agenta wymaga {provider} w wersji {min} lub nowszej (zainstalowana: {version}).': 'versionTooOld',
  '{provider} nie jest zainstalowany.': 'notInstalled',
} satisfies Partial<Record<MessageKey, ChatErrorCode>>;

/** The id of the notice that says why nothing starts: the newest one, while nothing came after it. */
export function startNotice(m: ThreadModel): string | null {
  if (m.working || m.starting || m.hasNewer) return null;
  for (let i = m.order.length - 1; i >= 0; i--) {
    const entry = m.entries.get(m.order[i]);
    if (entry?.kind !== 'notice') return null;
    if (START_REFUSALS[entry.key]) return entry.id;
  }
  return null;
}

/** What the end of the chat says that nothing starts for: a refused start, or a turn that failed for want of a sign-in. */
export function toldRefusal(m: ThreadModel): ChatErrorCode | null {
  const id = startNotice(m);
  const notice = id === null ? undefined : m.entries.get(id);
  if (notice?.kind === 'notice') return START_REFUSALS[notice.key] ?? null;
  const end = m.entries.get(m.order[lastEnd(m)]);
  return end?.kind === 'turnEnd' && end.status.status === 'failed' && end.status.kind === 'auth' ? 'signedOut' : null;
}

/** What goes out when the user goes on after `turnId`; `null` when there is nothing to go on from. */
export function nextInput(m: ThreadModel, turnId: string): { step: NextStep; input: UserInput } | null {
  const at = lastEnd(m);
  const end = m.entries.get(m.order[at]);
  if (end?.kind !== 'turnEnd' || end.turnId !== turnId || end.status.status === 'completed') return null;
  const goOn = { step: 'goOn' as const, input: { text: GO_ON_TEXT, attachments: [] } };
  const texts: string[] = [];
  const attachments: UserInput['attachments'] = [];
  // From behind the end: a question nobody answered may open only once the turn is over.
  for (let i = m.order.length - 1; i >= 0; i--) {
    if (i === at) continue;
    const entry = m.entries.get(m.order[i]);
    // Thinking alone changed nothing.
    if (entry?.kind === 'item' && entry.item.turnId === turnId && entry.item.kind !== 'reasoning') return goOn;
    if (entry?.kind === 'turnEnd') return goOn;
    if (entry?.kind !== 'user' || entry.turnId !== turnId) continue;
    // One the agent never took is back in the queue, and goes out from there.
    const isFirst = entry.id === `${turnId}:0`;
    if (isFirst || !m.queue.some(({ text }) => text === entry.text)) {
      if (entry.text) texts.unshift(entry.text);
      attachments.unshift(...entry.attachments);
    }
    if (isFirst) return texts.length + attachments.length > 0 ? { step: 'again', input: { text: texts.join('\n\n'), attachments } } : goOn;
  }
  // The beginning of the turn is not loaded.
  return goOn;
}

export const nextStepOf = (m: ThreadModel, turnId: string): NextStep | null => nextInput(m, turnId)?.step ?? null;

/** Why the queue stands still; `null` while a turn runs or starts, which it waits for. A turn sets no parked message free. */
export function queueWait(m: ThreadModel): MessageKey | null {
  if (m.working || m.starting) return m.queue.some(({ parked }) => parked) ? 'Kolejka czeka na Ciebie' : null;
  const end = m.entries.get(m.order[lastEnd(m)]);
  if (end?.kind === 'turnEnd' && end.status.status === 'failed') return 'Ostatnia tura się nie udała, kolejka czeka na Ciebie';
  if (end?.kind === 'turnEnd' && end.status.status === 'interrupted' && !end.isCutOff) return 'Zatrzymano, kolejka czeka na Ciebie';
  return 'Kolejka czeka na Ciebie';
}
