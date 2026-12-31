/** A voice says a sentence, which needs the files first. */
import { useEffect, useRef, useState } from 'react';
import type { SpeakerId } from '../../../../shared/voice';
import { useI18n } from '../../i18n';
import { toast } from '../../ui';
import { openPlayer } from './player';
import { stopReadAloud } from './readAloud';
import { faultWords } from './voiceWords';

export function useSample() {
  const { tr } = useI18n();
  const [now, setNow] = useState<{ speaker: SpeakerId; isPlaying: boolean } | null>(null);
  const round = useRef(0);
  const player = useRef<ReturnType<typeof openPlayer> | null>(null);
  const stop = (): void => {
    round.current += 1;
    player.current?.close();
    player.current = null;
    setNow(null);
  };
  // Nobody hears a voice of a page that is closed.
  useEffect(() => () => {
    round.current += 1;
    player.current?.close();
  }, []);

  const play = async (speaker: SpeakerId): Promise<void> => {
    stop();
    const mine = round.current;
    const isGone = (): boolean => mine !== round.current;
    setNow({ speaker, isPlaying: false });
    // Opened by the click itself: a page may make no sound without one.
    const mouth = player.current = openPlayer();
    await stopReadAloud();
    const ask = () => window.mc.voice.sample(speaker).catch(() => ({ ok: false, fault: 'engine' }) as const);
    let sound = await ask();
    if (!sound.ok && sound.fault === 'missing' && !isGone()) {
      const loaded = await window.mc.voice.fetch('supertonic-3').catch(() => ({ ok: false, fault: 'engine' }) as const);
      // The row of the voice says why.
      if (!loaded.ok) return isGone() ? undefined : stop();
      if (!isGone()) sound = await ask();
    }
    if (isGone()) return;
    if (!sound.ok) {
      stop();
      if (sound.fault === 'cancelled') return;
      const { key, params } = faultWords(sound.fault);
      toast({ tone: 'danger', text: tr(key, params) });
      return;
    }
    setNow({ speaker, isPlaying: true });
    await mouth.add(sound).catch(() => undefined);
    if (!isGone()) stop();
  };
  return { now, play, stop };
}
