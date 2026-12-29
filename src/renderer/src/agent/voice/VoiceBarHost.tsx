/** The place of the bar of a conversation, over every page of the main window. */
import { lazy, Suspense } from 'react';
import { useTalk } from './talkState';

const VoiceBar = lazy(() => import('./VoiceBar').then((m) => ({ default: m.VoiceBar })));

export function VoiceBarHost() {
  return useTalk(({ key }) => key !== null) ? <Suspense fallback={null}><VoiceBar /></Suspense> : null;
}
