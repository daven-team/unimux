/** The place of the bar of a conversation, or of an answer that is read aloud, in the chat it belongs to: over the top of its messages, while nothing lies over the chat. */
import { useLayoutEffect, useRef } from 'react';
import { useFrame } from '../../shell/rightPanelStore';
import { useIsChatInFront } from '../agentUi';
import { takeInChat } from './barPlace';
import { useReading } from './readAloud';
import { useVoice } from './voiceState';

/** `id`: the key of the composer. */
export function VoiceBarPlace({ id }: { id: string }) {
  const isTalkedTo = useVoice(({ talk }) => talk === id);
  const isRead = useReading(({ message }) => message?.threadId === id);
  const isInFront = useIsChatInFront();
  const isCovered = useFrame((frame) => frame.over && !frame.foot);
  return (isTalkedTo || isRead) && isInFront && !isCovered ? <Place /> : null;
}

/** The messages begin below the bar (`--voice-room`), so nothing of the first one is hidden. A list at its end stays there. */
function Place() {
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = place.current?.parentElement?.querySelector('.chat-list__scroll');
    if (list && list.scrollHeight - list.clientHeight - list.scrollTop <= parseFloat(getComputedStyle(list).paddingTop) + 1) list.scrollTop = list.scrollHeight;
  }, []);
  const take = useRef((el: HTMLDivElement | null) => {
    place.current = el;
    takeInChat(el);
  });
  return <div ref={take.current} className="voice-place" />;
}
