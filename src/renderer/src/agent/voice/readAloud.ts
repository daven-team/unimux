/** Reads one answer aloud, by the wish of the user. What does it is loaded with the first one. */
import { create } from 'zustand';
import { featureOn } from '../../features';
import { tr } from '../../i18n';
import { toast } from '../../store';
import { chatHost } from '../chatHost';
import type { MessageReader } from './readMessage';
import { useVoiceStatus } from './voiceStatus';

export interface ReadMessage { threadId: string; itemId: string }

interface Reading {
  /** The message that is read; null: none is. */
  message: ReadMessage | null;
  agentRef: string;
  isPaused: boolean;
  /** What is said right now; '' until the voice is there. */
  line: string;
}

export const NO_READING: Reading = { message: null, agentRef: '', isPaused: false, line: '' };
export const useReading = create<Reading>(() => NO_READING);

let runner: MessageReader | null = null;
let asked: ReadMessage | null = null;

/** Whether this window can read an answer. The small chat may not speak: it closes when it loses the focus. */
export const canReadAloud = (): boolean => featureOn('voice') && chatHost().loadReader !== undefined && useVoiceStatus.getState().status?.isThere !== false;

/** Reads this answer from its begin, in the place of one that is read. What goes wrong is said to the user here. */
export async function readAloud(threadId: string, itemId: string): Promise<void> {
  const { loadReader } = chatHost();
  if (!loadReader) return;
  asked = { threadId, itemId };
  try {
    runner ??= await loadReader();
    await runner.read(asked);
  } catch (error) {
    console.error(error);
    toast(tr('Głos przestał działać. Spróbuj ponownie.'), 'error');
  }
}

/** Once more, after something went wrong. */
export function readAgain(): void {
  if (asked) void readAloud(asked.threadId, asked.itemId);
}

/** Done when the voice is free for something else. */
export async function stopReadAloud(): Promise<void> {
  await runner?.stop();
}

export const pauseReadAloud = (isPaused: boolean): void => runner?.pause(isPaused);

/** The message that is read now. */
export const readingNow = (): ReadMessage | null => useReading.getState().message;
export const useReadAloud = (): ReadMessage | null => useReading(({ message }) => message);
