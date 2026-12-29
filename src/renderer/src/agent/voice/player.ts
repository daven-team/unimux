/** Plays what an agent says: one sound right behind the other, on a clock that a pause stops. */
import type { VoiceSound } from '../../../../shared/voice';
import type { Player } from './io';

/** A sound that is added while nothing plays begins this much later: its start is not cut off then. */
const LEAD_S = 0.03;

interface Playing {
  source: AudioBufferSourceNode;
  done: () => void;
}

/** The first context of a run starts the audio service of the engine and holds the page meanwhile; a look at the devices starts it
 *  without that (as in `alertSound.ts`). */
const startService = async (): Promise<void> => {
  if (window.mc.platform === 'win32') await navigator.mediaDevices?.enumerateDevices().catch(() => undefined);
};

/** 16 bit samples, whatever byte they begin at. */
function samplesOf({ pcm, rate }: VoiceSound, context: BaseAudioContext): AudioBuffer {
  const count = Math.floor(pcm.byteLength / 2);
  const bytes = new DataView(pcm.buffer, pcm.byteOffset, count * 2);
  const buffer = context.createBuffer(1, Math.max(count, 1), rate);
  const channel = buffer.getChannelData(0);
  for (let i = 0; i < count; i++) channel[i] = bytes.getInt16(i * 2, true) / 32768;
  return buffer;
}

export function openPlayer(): Player {
  let context: AudioContext | null = null;
  let opening: Promise<void> | null = null;
  let isPaused = false;
  let isClosed = false;
  /** Another one: what was added before is not played any more. */
  let run = 0;
  let endsAt = 0;
  const playing = new Set<Playing>();

  const open = (): Promise<void> => (opening ??= startService().then(() => {
    if (!isClosed) context = new AudioContext();
  }));

  /** The clock runs while there is something to play and nobody holds it. */
  async function follow(): Promise<void> {
    if (!context || context.state === 'closed') return;
    await (isPaused ? context.suspend() : context.resume()).catch(() => undefined);
  }

  function stop(): void {
    run++;
    endsAt = 0;
    for (const { source, done } of [...playing]) {
      // A context that is held never says that a sound has ended.
      source.onended = null;
      source.disconnect();
      source.stop();
      done();
    }
    playing.clear();
  }

  return {
    async add(sound) {
      const mine = run;
      await open();
      if (mine !== run || !context) return;
      const source = context.createBufferSource();
      source.buffer = samplesOf(sound, context);
      source.connect(context.destination);
      const at = Math.max(endsAt, context.currentTime + LEAD_S);
      endsAt = at + source.buffer.duration;
      await new Promise<void>((resolve) => {
        const now: Playing = { source, done: resolve };
        playing.add(now);
        source.onended = () => {
          playing.delete(now);
          resolve();
        };
        source.start(at);
        void follow();
      });
    },
    pause() {
      isPaused = true;
      void follow();
    },
    resume() {
      isPaused = false;
      void follow();
    },
    stop,
    close() {
      isClosed = true;
      stop();
      void context?.close().catch(() => undefined);
      context = null;
    },
  };
}
