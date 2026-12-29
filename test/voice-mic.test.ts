// @vitest-environment jsdom
// The microphone of a session: what the user hears of when it does not open, the order of its sound, and the device it follows.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Computed paths keep tsc (tsconfig.node.json, no jsx) out of the renderer.
const src = '../src/renderer/src/';
let mic: any; let store: any;

interface Track { label: string; readyState: string; stop: () => void; onended: (() => void) | null }
interface Stream { getTracks(): Track[]; getAudioTracks(): Track[]; isStopped: boolean }
const devices = { ask: vi.fn(), all: [] as { kind: string; deviceId: string; label: string }[] };
const opened: Stream[] = [];
const feeds: { pcm: Uint8Array; answer: (value: unknown) => void }[] = [];
let node: { port: { onmessage: ((e: { data: unknown }) => void) | null; postMessage(m: null): void }; };
let addModule: () => Promise<void>;
const media = new EventTarget();

function stream(label: string): Stream {
  const track: Track = { label, readyState: 'live', onended: null, stop: () => { track.readyState = 'ended'; made.isStopped = true; } };
  const made: Stream = { getTracks: () => [track], getAudioTracks: () => [track], isStopped: false };
  opened.push(made);
  return made;
}
const input = (deviceId: string, label: string) => ({ kind: 'audioinput', deviceId, label });
const domError = (name: string) => new DOMException('x', name);
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
/** A part of the sound, with a number to know it by. */
const say = (n: number, rms = 0.1, length = 1600) => node.port.onmessage!({ data: { pcm: new Int16Array(length).fill(n), rms } });
const firstOf = (pcm: Uint8Array) => new Int16Array(pcm.buffer)[0];
const events = () => ({ level: vi.fn(), heard: vi.fn(), fault: vi.fn() });
const choose = (microphone?: { id: string; label: string }) => store.update((s: any) => ({ ...s, settings: { ...s.settings, voice: { microphone } } }));

beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', on: () => () => {}, applyStateEdit: () => new Promise(() => {}), voice: { feed: (_: number, pcm: Uint8Array) => new Promise((answer) => { feeds.push({ pcm, answer }); }) } } });
  Object.defineProperty(navigator, 'mediaDevices', {
    value: Object.assign(media, { getUserMedia: (wanted: unknown) => devices.ask(wanted), enumerateDevices: async () => devices.all }), configurable: true,
  });
  vi.stubGlobal('AudioContext', class {
    state = 'running';
    audioWorklet = { addModule: () => addModule() };
    createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
    close = async () => {};
  });
  vi.stubGlobal('AudioWorkletNode', class {
    port = { onmessage: null, postMessage: () => node.port.onmessage!({ data: null }) };
    constructor() { node = this as unknown as typeof node; }
  });
  mic = await import(/* @vite-ignore */ `${src}agent/voice/mic`);
  store = await import(/* @vite-ignore */ `${src}store`);
});
beforeEach(() => {
  opened.length = 0;
  feeds.length = 0;
  devices.all = [input('default', 'Default - A'), input('a', 'A'), input('b', 'B')];
  devices.ask.mockReset().mockImplementation(async (wanted: { audio: { deviceId?: { exact: string } } }) => stream(wanted.audio.deviceId?.exact ?? 'Default - A'));
  addModule = async () => {};
  choose();
});

describe('opening the microphone', () => {
  it('asks for one without the echo of the whole computer, and for the chosen one alone', async () => {
    const own = await mic.openMic(1, events());
    expect(devices.ask).toHaveBeenLastCalledWith({ audio: { echoCancellation: { ideal: 'all' }, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    own.close();
    choose({ id: 'b', label: 'B' });
    const other = await mic.openMic(1, events());
    expect(devices.ask.mock.lastCall![0].audio.deviceId).toEqual({ exact: 'b' });
    other.close();
    expect(opened.every((one) => one.isStopped)).toBe(true);
  });

  it.each([
    ['NotAllowedError', 'micDenied'], ['SecurityError', 'micDenied'], ['NotFoundError', 'micNone'], ['OverconstrainedError', 'micNone'],
    ['NotReadableError', 'micBusy'], ['AbortError', 'micBusy'], ['TypeError', 'micNone'],
  ])('%s is told as %s', async (name, why) => {
    devices.ask.mockRejectedValue(domError(name));
    const on = events();
    await expect(mic.openMic(1, on)).rejects.toMatchObject({ why });
    expect(on.fault.mock.calls).toEqual([[why]]);
  });

  it('finds the chosen one by its name when it has another id now, and takes no other when it is gone', async () => {
    choose({ id: 'old', label: 'B' });
    const ask = devices.ask.getMockImplementation()!;
    devices.ask.mockImplementation(async (wanted) => { if (wanted.audio.deviceId?.exact === 'old') throw domError('OverconstrainedError'); return ask(wanted); });
    const found = await mic.openMic(1, events());
    expect(found.label).toBe('b');
    found.close();
    devices.all = [input('default', 'Default - A'), input('a', 'A')];
    await expect(mic.openMic(1, events())).rejects.toMatchObject({ why: 'micNone' });
    // Nothing stays open.
    expect(opened.every((one) => one.isStopped)).toBe(true);
  });

  it('closes the microphone when the worklet does not load', async () => {
    addModule = async () => { throw new Error('refused'); };
    await expect(mic.openMic(1, events())).rejects.toMatchObject({ why: 'engine' });
    expect(opened.map((one) => one.isStopped)).toEqual([true]);
  });

  it('lists real microphones, not the names of the system for them', async () => {
    devices.all = [...devices.all, input('communications', 'Communications - B'), { kind: 'audiooutput', deviceId: 'x', label: 'X' }, input('c', '')];
    expect(await mic.listMicrophones()).toEqual([{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]);
  });
});

describe('the sound of the microphone', () => {
  it('goes out piece by piece: the next one after the answer to the last, with all that came meanwhile', async () => {
    const on = events();
    const one = await mic.openMic(1, on);
    say(1); say(2); say(3);
    await settle();
    expect(feeds.map(({ pcm }) => [firstOf(pcm), pcm.length])).toEqual([[1, 3200]]);
    feeds[0].answer({ ok: true, speechMs: 100, silenceMs: 0 });
    await settle();
    expect(feeds.map(({ pcm }) => [firstOf(pcm), pcm.length])).toEqual([[1, 3200], [2, 6400]]);
    expect(on.heard).toHaveBeenCalledTimes(1);
    one.close();
  });

  it('never makes a piece larger than the backend takes', () => {
    const pieces = Array.from({ length: 700 }, (_, i) => new Int16Array(1600).fill(i));
    const sizes = [];
    while (pieces.length) sizes.push(mic.takePieces(pieces).length);
    expect([Math.max(...sizes) <= 1024 * 1024, sizes.reduce((a, b) => a + b, 0)]).toEqual([true, 700 * 3200]);
  });

  it('is with the backend when `drain` is done', async () => {
    const one = await mic.openMic(1, events());
    say(1);
    await settle();
    let isDone = false;
    const drained = one.drain().then(() => { isDone = true; });
    await settle();
    expect(isDone).toBe(false);
    feeds[0].answer({ ok: true, speechMs: 0, silenceMs: 0 });
    await drained;
    one.close();
  });

  it('bears one break of the engine, not two in a row, and stops at once when the session is gone', async () => {
    const on = events();
    await mic.openMic(1, on);
    for (const answer of [{ ok: false, fault: 'engine' }, { ok: true, speechMs: 0, silenceMs: 0 }, { ok: false, fault: 'engine' }, { ok: false, fault: 'engine' }]) {
      expect(on.fault).not.toHaveBeenCalled();
      say(1);
      await settle();
      feeds.at(-1)!.answer(answer);
      await settle();
    }
    expect([on.fault.mock.calls, opened[0].isStopped]).toEqual([[['engine']], true]);
    const other = events();
    await mic.openMic(2, other);
    say(1);
    await settle();
    feeds.at(-1)!.answer({ ok: false, fault: 'gone' });
    await settle();
    expect(other.fault.mock.calls).toEqual([['gone']]);
  });

  it('feeds nothing while it is muted', async () => {
    const on = events();
    const one = await mic.openMic(1, on);
    one.setMuted(true);
    say(1);
    await settle();
    expect([feeds.length, on.level.mock.calls]).toEqual([0, [[0]]]);
    one.setMuted(false);
    say(2);
    await settle();
    expect(feeds.length).toBe(1);
    one.close();
  });

  it('says once that nothing is heard, and only when nothing ever was', async () => {
    const on = events();
    const one = await mic.openMic(1, on);
    for (let i = 0; i < 200; i++) say(0, 0);
    expect(on.fault.mock.calls).toEqual([['micSilent']]);
    one.close();
    const heard = events();
    const two = await mic.openMic(1, heard);
    say(1);
    for (let i = 0; i < 200; i++) say(0, 0);
    expect(heard.fault).not.toHaveBeenCalled();
    two.close();
  });
});

describe('another device', () => {
  const change = async () => { media.dispatchEvent(new Event('devicechange')); await settle(); };

  it('is taken when the system has another microphone now', async () => {
    const on = events();
    const one = await mic.openMic(1, on);
    await change();
    expect(opened.length).toBe(1);
    devices.all = [input('default', 'Default - B'), input('b', 'B')];
    devices.ask.mockImplementation(async () => stream('Default - B'));
    await change();
    expect([one.label, opened.map((o) => o.isStopped), on.fault.mock.calls]).toEqual(['Default - B', [true, false], []]);
    one.close();
  });

  it('is never taken for the chosen one', async () => {
    choose({ id: 'b', label: 'B' });
    const on = events();
    await mic.openMic(1, on);
    await change();
    opened[0].getAudioTracks()[0].onended!();
    await settle();
    expect([on.fault.mock.calls, opened.length]).toEqual([[['micGone']], 1]);
  });

  it('that is gone with nothing in its place ends the recording', async () => {
    const on = events();
    await mic.openMic(1, on);
    devices.ask.mockRejectedValue(domError('NotFoundError'));
    opened[0].getAudioTracks()[0].onended!();
    await settle();
    expect(on.fault.mock.calls).toEqual([['micGone']]);
  });
});
