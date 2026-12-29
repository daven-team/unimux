/** How far the first download is, in words. */
import { useRef } from 'react';
import type { VoicePackId, VoiceUse } from '../../../../shared/voice';
import { useI18n } from '../../i18n';
import { packsOf } from './prepare';
import { isComing, useVoicePacks } from './voiceStatus';
import { progressOf } from './voiceWords';

export interface VoiceLoad {
  isLoading: boolean;
  /** From 0 to 1. */
  part: number;
  words: string;
  /** `words` for a screen reader, which would say every step: they change only with what is done and how much there is. */
  said: string;
}

export function useVoiceLoad(use: VoiceUse): VoiceLoad {
  const { tr, language } = useI18n();
  const packs = useVoicePacks();
  const wanted = packsOf(use);
  // One that is there already still counts for the whole.
  const seen = useRef(new Set<VoicePackId>());
  const told = useRef({ total: '', words: '' });
  for (const pack of packs) if (isComing(pack) && (wanted?.includes(pack.id) ?? true)) seen.current.add(pack.id);
  const mine = packs.filter((pack) => seen.current.has(pack.id));
  const sum = (of: 'done' | 'bytes'): number => mine.reduce((all, pack) => all + pack[of], 0);
  const isLoading = mine.some(({ state }) => state === 'waiting' || state === 'loading');
  const isChecking = !isLoading && mine.some(({ state }) => state === 'checking');
  const { done, total } = progressOf(sum('done'), sum('bytes'), language);
  const words = isLoading ? tr('Pobieram głos: {done} z {total}', { done, total }) : tr(isChecking ? 'Sprawdzam pliki' : 'Przygotowuję głos');
  if (isLoading && told.current.total !== total) told.current = { total, words };
  // Never all of it before all is there.
  const part = Math.min(0.99, sum('done') / Math.max(1, sum('bytes')));
  return { isLoading, part, words, said: isLoading ? told.current.words : words };
}
