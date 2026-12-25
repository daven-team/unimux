/** The requests nobody answered in time: the agent did without. The user can only have them asked again, which allows nothing. */
import { useState } from 'react';
import { StatusMark } from '../../components/StatusMark';
import { visibleText } from '../../dashboard/scriptText';
import { useI18n } from '../../i18n';
import { Problem } from '../../ui/Problem';
import { chatFailure } from '../chatCall';
import { changeContent } from '../composerContent';
import { composerField } from '../composerField';
import { withFolderTrust } from '../folderTrust';
import type { Entry } from '../threadModel';
import { useThreadValue } from '../threadStore';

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
    const list = asked.map(({ what }) => `- ${what}`).join('\n');
    const input = { text: list ? `${tr('Nikt nie odpowiedział w porę na:')}\n${list}\n\n${again}` : again, attachments: [] };
    const failure = await chatFailure(() => withFolderTrust(() => window.mc.chat.send(threadId, input, 'queue')));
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
