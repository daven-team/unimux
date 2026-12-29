/** The first use: what misses is loaded, with a line in the composer of the chat that asked. */
import type { VoiceUse } from '../../../../shared/voice';

/** Whether the voice is ready and the same chat is still on the screen. */
export async function prepareVoice(_use: VoiceUse, _key: string): Promise<boolean> {
  return false;
}
