/** Which chat uses the voice now. */
import { create } from 'zustand';
import type { VoiceUse } from '../../../../shared/voice';

interface VoiceNow {
  /** The chat that is dictated to, by the key of its composer, until its text is there. */
  dictation: string | null;
  /** The chat of the conversation. */
  talk: string | null;
  /** The chat that waits for the download and for the models. */
  loading: { key: string; use: VoiceUse } | null;
}

export const useVoice = create<VoiceNow>(() => ({ dictation: null, talk: null, loading: null }));

/** The reading of an answer, once there was one (`readAloud.ts`). The small chat has none, and so does not load it for these two. */
export const aloud: { stop(): Promise<void>; again(): void } = { stop: async () => undefined, again: () => undefined };
