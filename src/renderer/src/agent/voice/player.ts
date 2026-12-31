/** Plays what an agent says: one sound right behind the other, on a clock that a pause stops. */
import type { VoiceSound } from '../../../../shared/voice';
import type { Player } from './io';
import { STEP_MS } from './levels';

/** A sound that is added while nothing plays begins this much later: its start is not cut off then. */
const LEAD_S = 0.03;

interface Playing {
  sound: VoiceSound;
  /** On the clock of the context. */
  from: number;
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

/** `onStep`: ten times a second the sound that is heard, and how many seconds of it were. Not while nothing is. */
export function openPlayer(onStep?: (sound: VoiceSound, seconds: number) => void): Player {
  let context: AudioContext | null = null;
  let opening: Promise<void> | null = null;
  let isPaused = false;
  let isClosed = false;
  /** Another one: what was added before is not played any more. */
  let run = 0;
  let endsAt = 0;
  const playing = new Set<Playing>();
  let steps: ReturnType<typeof setInterval> | undefined;

  function step(): void {
    const at = context?.currentTime ?? 0;
    const heard = [...playing].filter(({ from }) => from <= at).at(-1);
    if (heard) onStep?.(heard.sound, at - heard.from);
  }

  /** The steps go while something plays. */
  function tell(): void {
    clearInterval(steps);
    steps = onStep && playing.size > 0 && !isPaused ? setInterval(step, STEP_MS) : undefined;
  }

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
    tell();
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
        const now: Playing = { sound, from: at, source, done: resolve };
        playing.add(now);
        if (playing.size === 1) tell();
        source.onended = () => {
          playing.delete(now);
          if (playing.size === 0) tell();
          resolve();
        };
        source.start(at);
        void follow();
      });
    },
    pause() {
      isPaused = true;
      tell();
      void follow();
    },
    resume() {
      isPaused = false;
      tell();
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
