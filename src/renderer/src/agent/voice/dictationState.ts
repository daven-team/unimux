/** What the line of dictation shows. */
import { create } from 'zustand';

export interface Dictation {
  /** `opening`: the microphone is not there yet. `writing`: the text is on its way. */
  phase: 'opening' | 'recording' | 'writing';
  seconds: number;
  /** Shortly before the longest recording ends. */
  secondsLeft: number | null;
}

export const NO_DICTATION: Dictation = { phase: 'opening', seconds: 0, secondsLeft: null };
export const useDictation = create<Dictation>(() => NO_DICTATION);
