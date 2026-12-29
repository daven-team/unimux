/** The microphone of a session: opens it, hands its sound to the backend piece by piece, and follows what happens to the device. */
import { MAX_FEED, type Microphone, type VoiceFault } from '../../../../shared/voice';
import { getS } from '../../store';
import type { Mic, MicEvents, MicFault } from './io';
import workletUrl from './micWorklet.js?url';

/** What the engine hears. */
const RATE = 16_000;
/** A microphone without a sound for so long is probably muted. */
const SILENT_MS = 8000;
/** Below this is no room, however quiet: three steps of 32768. */
const SILENT_RMS = 1e-4;
/** How long the last sound may take from the worklet to us. */
const DRAIN_MS = 300;
/** Windows lists the microphone of the system and the one for calls once more under these. */
const ALIASES: ReadonlySet<string> = new Set(['default', 'communications']);

/** `openMic` rejects with it, after it told `fault`. */
export class MicError extends Error {
  constructor(readonly why: MicFault | VoiceFault) {
    super(why);
  }
}

function whyNot(error: unknown): MicFault {
  switch ((error as { name?: unknown } | null)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'micDenied';
    case 'NotReadableError':
    case 'AbortError':
      return 'micBusy';
    // Also a page that has no microphones at all.
    default:
      return 'micNone';
  }
}

const isMissing = (error: unknown): boolean => ['NotFoundError', 'OverconstrainedError'].includes((error as { name?: string } | null)?.name ?? '');

const stop = (stream: MediaStream): void => { for (const track of stream.getTracks()) track.stop(); };

/** The microphones there are; their names are told only while one is open. */
export async function listMicrophones(): Promise<Microphone[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.flatMap(({ kind, deviceId, label }) => (kind === 'audioinput' && deviceId !== '' && label !== '' && !ALIASES.has(deviceId) ? [{ id: deviceId, label }] : []));
}

function openDevice(id?: string): Promise<MediaStream> {
  const audio = {
    // The sound of the whole computer, not only of this page. An engine that does not know the word takes its own way.
    echoCancellation: { ideal: 'all' }, noiseSuppression: true, autoGainControl: true, channelCount: 1,
    ...(id !== undefined && { deviceId: { exact: id } }),
  };
  return navigator.mediaDevices.getUserMedia({ audio: audio as unknown as MediaTrackConstraints });
}

/** The chosen microphone, by its name when its id is another one now. Never another one. */
async function openChosen(chosen: Microphone): Promise<MediaStream> {
  try {
    return await openDevice(chosen.id);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const any = await openDevice();
  try {
    const found = (await listMicrophones()).find(({ label }) => label.startsWith(chosen.label));
    if (!found) throw new DOMException('the chosen microphone is not there', 'NotFoundError');
    return await openDevice(found.id);
  } finally {
    stop(any);
  }
}

/** Opens the chosen microphone, or without one that of the system. Rejects with a `MicError`. */
export async function openStream(chosen: Microphone | undefined): Promise<MediaStream> {
  try {
    return await (chosen ? openChosen(chosen) : openDevice());
  } catch (error) {
    throw new MicError(whyNot(error));
  }
}

/** The name of the microphone of the system now. */
async function systemMicrophone(): Promise<string> {
  const inputs = (await navigator.mediaDevices.enumerateDevices()).filter(({ kind }) => kind === 'audioinput');
  return (inputs.find(({ deviceId }) => deviceId === 'default') ?? inputs[0])?.label ?? '';
}

/** Several pieces as one, at most `MAX_FEED` bytes; what is left stays in `pieces`. */
export function takePieces(pieces: Int16Array[]): Uint8Array<ArrayBuffer> {
  let count = 0;
  let length = 0;
  while (count < pieces.length && (count === 0 || (length + pieces[count].length) * 2 <= MAX_FEED)) length += pieces[count++].length;
  const all = new Int16Array(length);
  let at = 0;
  for (const piece of pieces.splice(0, count)) {
    all.set(piece, at);
    at += piece.length;
  }
  return new Uint8Array(all.buffer);
}

export interface OpenMic extends Mic {
  /** Resolves when everything that was said until now is with the backend. The microphone stays open. */
  drain(): Promise<void>;
}

/** Opens the microphone for a session of `voice.open`. When that fails it tells `fault` and rejects with a `MicError`. */
export async function openMic(session: number, on: MicEvents): Promise<OpenMic> {
  const chosen = getS().settings.voice?.microphone;
  let isClosed = false;
  let isMuted = false;
  let context: AudioContext | null = null;
  let stream: MediaStream | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let label = '';
  let system = '';

  function close(): void {
    if (isClosed) return;
    isClosed = true;
    navigator.mediaDevices?.removeEventListener('devicechange', onDevices);
    if (stream) stop(stream);
    void context?.close().catch(() => undefined);
  }

  function fail(why: MicFault | VoiceFault): void {
    if (isClosed) return;
    close();
    on.fault(why);
  }

  // ── to the backend: the next piece after the answer to the last one, or they could overtake each other ──
  const pieces: Int16Array[] = [];
  let feeding: Promise<void> | null = null;
  /** Broken answers of the engine in a row. */
  let breaks = 0;
  async function feedAll(): Promise<void> {
    while (pieces.length > 0 && !isClosed) {
      const answer = await window.mc.voice.feed(session, takePieces(pieces)).catch(() => ({ ok: false, fault: 'engine' }) as const);
      if (isClosed) return;
      if (answer.ok) {
        breaks = 0;
        on.heard(answer);
      // An engine that broke down starts again with the next piece.
      } else if (answer.fault !== 'engine' || ++breaks > 1) return fail(answer.fault);
    }
  }
  function feed(): void {
    feeding ??= feedAll().finally(() => {
      feeding = null;
      if (pieces.length > 0 && !isClosed) feed();
    });
  }

  // ── from the device ──
  let quietMs: number | null = 0;
  function onSound({ pcm, rms }: { pcm: Int16Array; rms: number }): void {
    if (isClosed || isMuted) return;
    if (rms > SILENT_RMS) quietMs = null;
    else if (quietMs !== null && (quietMs += pcm.length * 1000 / RATE) >= SILENT_MS) {
      quietMs = null;
      on.fault('micSilent');
    }
    on.level(rms);
    pieces.push(pcm);
    feed();
  }

  /** Takes the sound of this device from now on. */
  function connect(next: MediaStream, node: AudioWorkletNode, ctx: AudioContext): void {
    const before = stream;
    source?.disconnect();
    stream = next;
    source = ctx.createMediaStreamSource(next);
    source.connect(node);
    const [track] = next.getAudioTracks();
    label = track.label;
    // Our own `stop` does not say so: the device is gone.
    track.onended = () => void follow('micGone');
    if (before) stop(before);
  }

  let isFollowing = false;
  /** The system has another microphone now. `otherwise`: what to say when it has none. A chosen one is never changed in silence. */
  async function follow(otherwise: MicFault | null): Promise<void> {
    if (chosen && otherwise) return fail(otherwise);
    if (chosen || isClosed || isFollowing) return;
    isFollowing = true;
    try {
      const name = await systemMicrophone();
      if (!otherwise && name === system) return;
      const next = await openDevice();
      if (isClosed) return stop(next);
      system = name;
      connect(next, worklet, context!);
    } catch {
      // The one that is open may still work.
      if (otherwise || stream?.getAudioTracks()[0].readyState !== 'live') fail('micGone');
    } finally {
      isFollowing = false;
    }
  }
  function onDevices(): void { void follow(null); }

  let worklet: AudioWorkletNode;
  let onDrained: (() => void) | null = null;
  try {
    const first = stream = await openStream(chosen);
    // After the microphone: the first sound of a page starts the audio service, which would hold the page for a moment.
    const ctx = context = new AudioContext({ sampleRate: RATE });
    await ctx.audioWorklet.addModule(workletUrl);
    worklet = new AudioWorkletNode(ctx, 'microphone', { numberOfOutputs: 0 });
    worklet.port.onmessage = ({ data }: MessageEvent<{ pcm: Int16Array; rms: number } | null>) => (data ? onSound(data) : onDrained?.());
    stream = null;
    connect(first, worklet, ctx);
    // WebKit waits for the next click; until then there is no sound.
    if (ctx.state === 'suspended') void ctx.resume();
    system = await systemMicrophone();
    navigator.mediaDevices.addEventListener('devicechange', onDevices);
  } catch (error) {
    const why = error instanceof MicError ? error.why : 'engine';
    fail(why);
    throw new MicError(why);
  }

  return {
    get label() { return label; },
    setMuted(muted) {
      isMuted = muted;
      if (muted) on.level(0);
    },
    async drain() {
      if (isClosed) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await new Promise<void>((resolve) => {
        onDrained = resolve;
        timer = setTimeout(resolve, DRAIN_MS);
        worklet.port.postMessage(null);
      });
      clearTimeout(timer);
      onDrained = null;
      while (feeding) await feeding;
    },
    close,
  };
}
