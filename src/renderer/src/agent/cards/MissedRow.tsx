/** A request nobody answered in time: the agent did without. The user can only have it asked again, which allows nothing. */
import { useState } from 'react';
import { StatusMark } from '../../components/StatusMark';
import { visibleText } from '../../dashboard/scriptText';
import { useI18n } from '../../i18n';
import { Problem } from '../../ui/Problem';
import { chatFailure } from '../chatCall';
import { changeContent } from '../composerContent';
import { withFolderTrust } from '../folderTrust';
import type { Entry } from '../threadModel';
import { useThreadValue } from '../threadStore';

export function MissedRow({ entry: { request }, threadId }: { entry: Extract<Entry, { kind: 'approval' }>; threadId: string }) {
  const { tr } = useI18n();
  const [isSending, setSending] = useState(false);
  // While the agent still works, it may ask again by itself.
  const isAtRest = useThreadValue(threadId, (m) => !m.working && !m.starting);

  async function askAgain(): Promise<void> {
    setSending(true);
    const input = { text: tr('Nie zdążyłem odpowiedzieć. Jeśli nadal tego potrzebujesz, zapytaj mnie jeszcze raz.'), attachments: [] };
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
      {request.summary && <div className="chat-missed__what">{visibleText(request.summary)}</div>}
    </Problem>
  );
}
