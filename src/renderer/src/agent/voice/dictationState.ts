/** What the line of dictation shows. */
import { create } from 'zustand';

/** How many bars the waveform has: one for 100 ms. */
export const BARS = 24;

export interface Dictation {
  /** `opening`: the microphone is not there yet. `writing`: the text is on its way. */
  phase: 'opening' | 'recording' | 'writing';
  /** How loud it was, from 0 to 1, the newest last. */
  levels: readonly number[];
  seconds: number;
  /** Shortly before the longest recording ends. */
  secondsLeft: number | null;
}

export const NO_DICTATION: Dictation = { phase: 'opening', levels: Array<number>(BARS).fill(0), seconds: 0, secondsLeft: null };
export const useDictation = create<Dictation>(() => NO_DICTATION);

/** Loudness as the ear has it: a whisper is a low bar, a loud word a full one. */
export const levelOf = (rms: number): number => (rms > 0 ? Math.min(1, Math.max(0, (20 * Math.log10(rms) + 55) / 40)) : 0);
