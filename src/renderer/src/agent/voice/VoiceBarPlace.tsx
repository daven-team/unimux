/** The place of the bar of a conversation in the chat it belongs to: a line over the message field, while nothing lies over the chat. */
import { useFrame } from '../../shell/rightPanelStore';
import { useIsChatInFront } from '../agentUi';
import { takeInChat } from './barPlace';
import { useVoice } from './voiceState';

/** `id`: the key of the composer. */
export function VoiceBarPlace({ id }: { id: string }) {
  const isItsChat = useVoice(({ talk }) => talk === id);
  const isInFront = useIsChatInFront();
  const isCovered = useFrame((frame) => frame.over && !frame.foot);
  return isItsChat && isInFront && !isCovered ? <div ref={takeInChat} className="voice-place" /> : null;
}
