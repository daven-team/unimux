/** The buttons of the composer that listen: a conversation and dictation, or the line of the first download in their place. */
export interface VoiceButtonsProps {
  /** The key of the composer. */
  id: string;
  /** Nothing is written: only then a conversation is offered. */
  isEmpty: boolean;
}

export function VoiceButtons(_: VoiceButtonsProps) {
  return null;
}
