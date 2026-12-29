/** What dictation and a conversation ask of the microphone and of the loudspeaker. */
import type { Heard, VoiceFault, VoiceSound } from '../../../../shared/voice';

/** Never the words of `VoiceFault`. `micSilent` is a hint, all others close the microphone. */
export type MicFault = 'micDenied' | 'micNone' | 'micBusy' | 'micGone' | 'micSilent';

export interface MicEvents {
  level(rms: number): void;
  heard(heard: Heard): void;
  fault(why: MicFault | VoiceFault): void;
}

export interface Mic {
  readonly label: string;
  setMuted(muted: boolean): void;
  close(): void;
}

export interface Player {
  /** Done when the sound was played or dropped. */
  add(sound: VoiceSound): Promise<void>;
  pause(): void;
  resume(): void;
  stop(): void;
  close(): void;
}
