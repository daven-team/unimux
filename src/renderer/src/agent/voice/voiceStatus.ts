/** What of the voice is on the disk, and what is being loaded now. */
import { create } from 'zustand';
import type { VoicePack, VoiceStatus } from '../../../../shared/voice';

/** Null: nobody has asked yet. */
export const useVoiceStatus = create<{ status: VoiceStatus | null }>(() => ({ status: null }));

let isWatched = false;

/** Asks once and follows it from then on. */
export function watchVoiceStatus(): void {
  if (isWatched) return;
  isWatched = true;
  let isTold = false;
  window.mc.on('voice:status', (status) => {
    isTold = true;
    useVoiceStatus.setState({ status });
  });
  window.mc.voice.status().then((status) => { if (!isTold) useVoiceStatus.setState({ status }); }, () => { isWatched = false; });
}

const NONE: readonly VoicePack[] = [];
export const useVoicePacks = (): readonly VoicePack[] => useVoiceStatus((st) => st.status?.packs) ?? NONE;

/** Whether a pack is on its way. */
export const isComing = ({ state }: VoicePack): boolean => state === 'waiting' || state === 'loading' || state === 'checking';
