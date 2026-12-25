/** The messages of a thread could not be read, with a way to read them again. */
import { useState } from 'react';
import { errorText, useI18n } from '../i18n';
import { Problem } from '../ui/Problem';
import { chatErrorText } from './chatErrors';
import { useThreadValue } from './threadStore';
import { chatWire } from './wire';

export function ReadFailureNote({ threadId }: { threadId: string }) {
  const { tr } = useI18n();
  const failure = useThreadValue(threadId, (m) => m.readFailure);
  const [isReading, setReading] = useState(false);
  if (!failure) return null;

  async function readAgain(): Promise<void> {
    setReading(true);
    const wire = chatWire();
    await wire.setVisible(threadId);
    // Only for a thread that lost its newest messages while the user read older ones.
    await wire.loadNewer(threadId);
    setReading(false);
  }

  return (
    <Problem
      className="chat-notice" testId="chat-read-failure" raw={failure.code === 'failed' && failure.message ? errorText(failure.message) : tr(chatErrorText(failure.code))}
      action={{ label: tr('Spróbuj ponownie'), loading: isReading, testId: 'chat-read-again', onClick: () => void readAgain() }}
    >
      {tr('Nie udało się wczytać rozmowy.')}
    </Problem>
  );
}
