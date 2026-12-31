/** Draws the bar of a conversation or of an answer that is read aloud, wherever it stands (`barPlace.ts`), and holds its place at the bottom of the window. */
import { lazy, Suspense, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { barBox, takeAtBottom, useBarPlace } from './barPlace';
import { useReadAloud } from './readAloud';
import { useTalk } from './talkState';
import './voiceTalk.css';

const VoiceBar = lazy(() => import('./VoiceBar').then((m) => ({ default: m.VoiceBar })));
const ReadBar = lazy(() => import('./ReadBar').then((m) => ({ default: m.ReadBar })));

export function VoiceBarHost() {
  const isTalking = useTalk(({ key }) => key !== null);
  const isOn = useReadAloud() !== null || isTalking;
  const isAtBottom = useBarPlace(({ isInChat }) => !isInChat) && isOn;
  // The pages end above the bar, so it never lies on what they have at their foot.
  useLayoutEffect(() => {
    if (!isAtBottom) return undefined;
    const { dataset } = document.documentElement;
    dataset.voiceBar = 'bottom';
    return () => { delete dataset.voiceBar; };
  }, [isAtBottom]);
  if (!isOn) return null;
  return (
    <>
      <div ref={takeAtBottom} className="voice-float" />
      {createPortal(<Suspense fallback={null}>{isTalking ? <VoiceBar /> : <ReadBar />}</Suspense>, barBox())}
    </>
  );
}
