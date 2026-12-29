/** The place of the bar of a conversation, over every page of the main window. */
import { useTalk } from './talkState';
import { VoiceBar } from './VoiceBar';

export function VoiceBarHost() {
  return useTalk(({ key }) => key !== null) ? <VoiceBar /> : null;
}
