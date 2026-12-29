/** The key for dictation: it begins in the chat on the screen, and ends whichever runs. */
import { getLibraryChatTarget } from '../../library/chatTarget';
import { finishDictation, startDictation, useVoice } from './start';

export function toggleDictation(): void {
  const { dictation } = useVoice.getState();
  if (dictation !== null) return void finishDictation(dictation, 'write');
  const key = getLibraryChatTarget()?.threadId;
  if (key !== undefined) startDictation(key);
}
