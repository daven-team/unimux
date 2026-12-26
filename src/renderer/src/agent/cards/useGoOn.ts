/** Goes on after the last turn, in one click. The service takes it once, however often it is clicked (`ChatService::go_on`). */
import { useState } from 'react';
import { chatFailure } from '../chatCall';
import { chatHost } from '../chatHost';
import { changeContent } from '../composerContent';
import { composerField } from '../composerField';
import { nextInput, nextStepOf, type NextStep } from '../nextStep';
import { isStarting, useThread } from '../threadIndex';
import { useThreadValue } from '../threadStore';
import { chatWire } from '../wire';

export interface GoOn {
  /** `null` when the turn is not the last one, or needs nothing. */
  step: NextStep | null;
  isSending: boolean;
  run(): void;
}

export function useGoOn(threadId: string, turnId: string): GoOn {
  const step = useThreadValue(threadId, (m) => nextStepOf(m, turnId));
  const starts = isStarting(useThread(threadId));
  const [isSending, setSending] = useState(false);

  async function goOn(): Promise<void> {
    // Nothing when the user wrote something else meanwhile.
    const next = nextInput(chatWire().store(threadId).get(), turnId);
    if (!next) return;
    setSending(true);
    // The button goes with the turn that begins.
    composerField()?.focus();
    changeContent(threadId, { failure: undefined });
    const failure = await chatFailure(() => chatHost().withFolderTrust(() => window.mc.chat.goOn(threadId, turnId, next.input)));
    if (failure) changeContent(threadId, { failure });
    setSending(false);
  }

  return { step: starts ? null : step, isSending, run: () => void goOn() };
}
