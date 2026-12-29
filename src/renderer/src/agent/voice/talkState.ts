/** What the bar of the conversation shows. */
import { create } from 'zustand';
import type { TalkKey } from '../../../../shared/voice';
import type { TalkState } from '../../../../shared/voiceTalk';

/** How many bars the waveform has: one for 100 ms. */
export const BARS = 10;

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
  /** How loud it was, from 0 to 1, the newest last. */
  levels: readonly number[];
}

export const NO_TALK: TalkNow = { key: null, agentRef: '', state: null, hotkey: null, microphone: '', levels: Array<number>(BARS).fill(0) };
export const useTalk = create<TalkNow>(() => NO_TALK);

/** Loudness as the ear has it: a whisper is a low bar, a loud word a full one. */
const levelOf = (rms: number): number => (rms > 0 ? Math.min(1, Math.max(0, (20 * Math.log10(rms) + 55) / 40)) : 0);

export const noteLevel = (rms: number): void => useTalk.setState(({ levels }) => ({ levels: [...levels.slice(1), levelOf(rms)] }));
export const quietLevels = (): void => useTalk.setState({ levels: NO_TALK.levels });
