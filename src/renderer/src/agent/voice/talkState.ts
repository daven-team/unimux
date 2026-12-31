/** What the bar of the conversation shows. */
import { create } from 'zustand';
import type { TalkKey } from '../../../../shared/voice';
import type { TalkState } from '../../../../shared/voiceTalk';

interface TalkNow {
  /** The chat, by the key of its composer; null: no conversation runs. */
  key: string | null;
  agentRef: string;
  /** The project an empty chat is in. */
  projectId?: string;
  state: TalkState | null;
  /** The key that works in every program; null: none was free. */
  hotkey: TalkKey | null;
  /** The name of the microphone. */
  microphone: string;
}

export const NO_TALK: TalkNow = { key: null, agentRef: '', state: null, hotkey: null, microphone: '' };
export const useTalk = create<TalkNow>(() => NO_TALK);
