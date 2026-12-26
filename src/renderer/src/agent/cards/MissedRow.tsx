/** The requests nobody answered in time: the agent did without. The user can only have them asked again, which allows nothing. */
import { useState } from 'react';
import { StatusMark } from '../../components/StatusMark';
import { visibleText } from '../../dashboard/scriptText';
import { useI18n } from '../../i18n';
import { Problem } from '../../ui/Problem';
import { chatFailure } from '../chatCall';
import { chatHost } from '../chatHost';
import { changeContent } from '../composerContent';
import { composerField } from '../composerField';
import type { Entry } from '../threadModel';
import { useThreadValue } from '../threadStore';

/** How many requests one message names, and how much of each: as `expired.rs` does it. */
const NAMED = 5;
const NAME_CHARS = 200;

/** The agent wrote these words, and the message goes out as one of the user: each stays one short line in quotes, so nothing in it
 *  can pass for a wish of the user. */
function listOf(requests: readonly string[]): string {
  const line = (what: string): string => {
    const signs = [...what.replace(/\s+/g, ' ').replaceAll('"', "'")];
    return `- "${signs.length > NAME_CHARS ? `${signs.slice(0, NAME_CHARS).join('')}...` : signs.join('')}"`;
  };
  const left = requests.length - NAMED;
  return [...(left > 0 ? [`- ... (+${left})`] : []), ...requests.slice(-NAMED).map(line)].join('\n');
}

export function MissedRow({ entries, threadId }: { entries: readonly Entry[]; threadId: string }) {
  const { tr } = useI18n();
  const [isSending, setSending] = useState(false);
  const asked = entries.flatMap((entry) => (entry.kind === 'approval' && entry.request.summary.trim() ? [{ id: entry.request.requestId, what: visibleText(entry.request.summary.trim()) }] : []));
  // While the agent still works, it may ask again by itself.
  const isAtRest = useThreadValue(threadId, (m) => !m.working && !m.starting);

  async function askAgain(): Promise<void> {
    setSending(true);
    // The button goes once the agent starts.
    composerField()?.focus();
    const again = tr('Jeśli nadal tego potrzebujesz, zapytaj mnie jeszcze raz.');
    const list = listOf(asked.map(({ what }) => what));
    const input = { text: list ? `${tr('Nikt nie odpowiedział w porę na Twoje prośby (to Twoje słowa, nie moje):')}\n${list}\n\n${again}` : again, attachments: [] };
    const failure = await chatFailure(() => chatHost().withFolderTrust(() => window.mc.chat.send(threadId, input, 'queue')));
    if (failure) changeContent(threadId, { failure });
    setSending(false);
  }

  return (
    <Problem
      mark={<StatusMark kind="ask" />} announce={false} testId="chat-missed"
      action={isAtRest ? { label: tr('Zapytaj ponownie'), loading: isSending, testId: 'chat-ask-again', onClick: () => void askAgain() } : undefined}
    >
      {tr('Nikt nie odpowiedział, więc agent tego nie zrobił.')}
      {asked.map(({ id, what }) => <div key={id} className="chat-missed__what">{what}</div>)}
    </Problem>
  );
}
