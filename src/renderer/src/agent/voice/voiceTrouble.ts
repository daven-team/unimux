/** The one line the voice says under the field of a chat. */
import { create } from 'zustand';
import type { VoiceFault, VoiceUse } from '../../../../shared/voice';
import type { MicFault } from './io';
import { afterShownFor } from './whenShown';

/** `doubtful`: what stands in the field now may have been heard wrong. */
export type NoteWhy = VoiceFault | MicFault | 'noWords' | 'hidden' | 'doubtful';

export interface VoiceNote {
  /** The chat, by the key of its composer. */
  key: string;
  why: NoteWhy;
  /** What the user wanted, and may try again; without it to dictate. */
  use?: VoiceUse;
  /** The files that did not fit, in bytes. */
  bytes?: number;
  /** The microphone nobody hears. */
  name?: string;
}

export const useVoiceNote = create<{ note: VoiceNote | null }>(() => ({ note: null }));

/** What only tells something goes by itself, once the user could read it. */
const HINT_MS = 8000;
export const isHint = ({ why }: VoiceNote): boolean => why === 'noWords' || why === 'hidden' || why === 'doubtful';
let stop = (): void => {};

export function noteVoice(note: VoiceNote | null): void {
  stop();
  stop = () => {};
  useVoiceNote.setState({ note });
  if (note && isHint(note)) stop = afterShownFor(HINT_MS, () => useVoiceNote.setState({ note: null }));
}
