/** Goes on after the last turn, in one click. The service takes it once, however often it is clicked (`ChatService::go_on`). */
import { useState } from 'react';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { chatFailure } from '../chatCall';
import { changeContent } from '../composerContent';
import { composerField } from '../composerField';
import { withFolderTrust } from '../folderTrust';
import { NEXT_STEP_LABEL, nextInput, nextStepOf, type NextStep } from '../nextStep';
import { isStarting, useThread } from '../threadIndex';
import { useThreadValue } from '../threadStore';
import { chatWire } from '../wire';

/** What the user can do after the turn; `null` when it is not the last one, or needs nothing. */
export function useNextStep(threadId: string, turnId: string): NextStep | null {
  const step = useThreadValue(threadId, (m) => nextStepOf(m, turnId));
  return isStarting(useThread(threadId)) ? null : step;
}

export function NextStepButton({ threadId, turnId, step, isQuiet = false }: { threadId: string; turnId: string; step: NextStep; isQuiet?: boolean }) {
  const { tr } = useI18n();
  const [isSending, setSending] = useState(false);

  async function goOn(): Promise<void> {
    const next = nextInput(chatWire().store(threadId).get(), turnId);
    if (!next) return;
    setSending(true);
    // The button goes with the turn that begins.
    composerField()?.focus();
    changeContent(threadId, { failure: undefined });
    const failure = await chatFailure(() => withFolderTrust(() => window.mc.chat.goOn(threadId, turnId, next.input)));
    if (failure) changeContent(threadId, { failure });
    setSending(false);
  }

  return (
    <Button size="sm" variant={isQuiet ? 'ghost' : 'secondary'} icon={step === 'again' ? 'refresh' : 'play'} loading={isSending} testId={`chat-next-${turnId}`} onClick={() => void goOn()}>
      {tr(NEXT_STEP_LABEL[step])}
    </Button>
  );
}
