import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VoiceResult, VoiceSound } from '../src/shared/voice';

// The renderer is not part of the node tsconfig: loaded through a variable, so tsc does not follow the imports.
const src = '../src/renderer/src/agent/voice/';
const load = (name: string) => import(/* @vite-ignore */ src + name);
const { createAnswerFeed } = await load('answerFeed');
const { openPlayer } = await load('player');
const { createReader } = await load('reader');
type SpokenPart = { language: string } & ({ text: string } | { key: string });

const textOf = (part: SpokenPart | null): string | null => part && ('text' in part ? part.text : part.key);

beforeEach(() => { vi.useFakeTimers({ now: 1000 }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('what of an answer is read', () => {
  const chat = () => {
    const model = { order: [] as string[], entries: new Map<string, object>() };
    const put = (id: string, text: string, { startedAt = Date.now(), isWhole = true, kind = 'agentMessage' } = {}) => {
      if (!model.entries.has(id)) model.order.push(id);
      model.entries.set(id, { kind: 'item', streaming: !isWhole, item: { id, turnId: 't', kind, text, startedAt, endedAt: isWhole ? Date.now() : null } });
    };
    const feed = createAnswerFeed(() => model as never, () => 'pl');
    const all = () => { const parts: string[] = []; for (let part = feed.next(false); part; part = feed.next(false)) parts.push(textOf(part)!); return parts; };
    return { put, feed, all };
  };

  it('only what begins after the user spoke, and never the thoughts or tools', () => {
    const { put, feed, all } = chat();
    put('old', 'Stara odpowiedź.', { startedAt: 500 });
    expect(all()).toEqual([]);
    feed.begin();
    put('think', 'Myślę o tym.', { kind: 'reasoning' });
    put('new', 'Nowa odpowiedź.');
    expect(all()).toEqual(['Nowa odpowiedź.']);
    expect(all()).toEqual([]);
  });
  it('sentence by sentence while it streams, each one once', () => {
    const { put, feed, all } = chat();
    feed.begin();
    put('m', 'To jest pierwsze zdanie. A to jest', { isWhole: false });
    expect(all()).toEqual(['To jest pierwsze zdanie.']);
    put('m', 'To jest pierwsze zdanie. A to jest drugie zdanie. I', { isWhole: false });
    expect(all()).toEqual(['A to jest drugie zdanie.']);
    put('m', 'To jest pierwsze zdanie. A to jest drugie zdanie. I koniec.');
    expect(all()).toEqual(['I koniec.']);
  });
  it('in parts that grow, so that each one is made while the one before it plays', () => {
    const { put, feed } = chat();
    feed.begin();
    const sentence = 'To zdanie ma około sześćdziesięciu znaków, i takie są wszystkie.';
    put('m', Array(15).fill(sentence).join(' '));
    const lengths: number[] = [];
    for (let part = feed.next(true); part; part = feed.next(false)) lengths.push(textOf(part)!.length);
    expect(lengths[0]).toBe(sentence.length);
    lengths.slice(1).forEach((length, i) => expect(length).toBeLessThanOrEqual(lengths[i] * 2.5));
    expect(Math.max(...lengths)).toBeGreaterThan(200);
    // A long sentence behind a short one begins with its first words.
    vi.advanceTimersByTime(10);
    feed.begin();
    put('n', `Gotowe. ${'Zmieniłem nazwę funkcji w pliku, a potem sprawdziłem, '.repeat(4)}i to wszystko.`);
    const [first, second, third] = [feed.next(true), feed.next(false), feed.next(false)].map((part) => textOf(part)!);
    expect([first, second.length < 120, third.endsWith('i to wszystko.')]).toEqual(['Gotowe.', true, true]);
  });
  it('up to what this window never got, and the rest with the whole text', () => {
    const { put, feed, all } = chat();
    feed.begin();
    put('m', 'Pierwsze zdanie jest tutaj. Drugie\n\n[...]\n\nCzwarte zdanie.', { isWhole: false });
    const before = all().join(' ');
    expect(before).not.toContain('Czwarte');
    put('m', 'Pierwsze zdanie jest tutaj. Drugie zdanie też. Trzecie. Czwarte zdanie.');
    const text = `${before} ${all().join(' ')}`;
    for (const word of ['Pierwsze', 'Trzecie', 'Czwarte']) expect(text.split(word)).toHaveLength(2);
  });
  it('of several that wait only the newest, but what was begun to its end', () => {
    const { put, feed, all } = chat();
    feed.begin();
    put('a', 'Zaczynam od testów teraz. Potem', { isWhole: false });
    expect(textOf(feed.next(false))).toBe('Zaczynam od testów teraz.');
    put('a', 'Zaczynam od testów teraz. Potem reszta zadań.');
    put('b', 'Czytam plik pierwszy.');
    put('c', 'Skończyłem wszystkie testy.');
    expect(all()).toEqual(['Potem reszta zadań.', 'Skończyłem wszystkie testy.']);
  });
  it('one sentence for all code of a turn, and nothing after "stop" until the user speaks again', () => {
    const { put, feed, all } = chat();
    feed.begin();
    put('a', '```\nx\n```\n\nZrobione, sprawdź to.\n\n```\ny\n```');
    expect(all()).toEqual(['Kod jest na czacie.', 'Zrobione, sprawdź to.']);
    feed.silence();
    vi.advanceTimersByTime(10);
    put('b', 'Jeszcze jedno zdanie.');
    feed.skip();
    expect(all()).toEqual([]);
    vi.advanceTimersByTime(10);
    feed.begin();
    put('c', 'I znowu mówię.');
    expect(all()).toEqual(['I znowu mówię.']);
  });
});

describe('the reader', () => {
  const setup = (answers: (VoiceResult<VoiceSound> | null)[] = []) => {
    const parts: string[] = [];
    const ends: (() => void)[] = [];
    const log: string[] = [];
    const say = vi.fn(async (text: string) => { log.push(text); return answers.shift() ?? { ok: true as const, pcm: new Uint8Array(2) as never, rate: 44100 }; });
    const onReading = vi.fn(); const onFault = vi.fn();
    const player = { add: () => new Promise<void>((resolve) => { ends.push(resolve); }), pause() {}, resume() {}, stop() { for (const end of ends.splice(0)) end(); }, close() {} };
    const reader = createReader({
      player, say, onReading, onFault, wordsOf: async (part: SpokenPart) => textOf(part)!,
      next: () => { const text = parts.shift(); return text === undefined ? null : { text, language: 'pl' }; },
    });
    return { reader, parts, ends, log, say, onReading, onFault, pass: (ms = 0) => vi.advanceTimersByTimeAsync(ms) };
  };

  it('makes the next part while one plays, never more, and says when it is silent', async () => {
    const { reader, parts, ends, log, onReading, pass } = setup();
    parts.push('a', 'b', 'c');
    reader.look();
    await pass();
    expect([log, onReading.mock.calls]).toEqual([['a', 'b'], [[true]]]);
    ends.shift()!();
    await pass();
    expect(log).toEqual(['a', 'b', 'c']);
    for (const end of ends.splice(0)) end();
    await pass(500);
    // A sentence that streams in time belongs to the same reading.
    parts.push('d');
    reader.look();
    await pass();
    ends.shift()!();
    await pass(699);
    expect(onReading).toHaveBeenCalledTimes(1);
    await pass(2);
    expect(onReading.mock.calls).toEqual([[true], [false]]);
  });
  it('knows what a speech may have of its sound: also a word whose echo is told only when the reading is over', async () => {
    const { reader, parts, ends, onReading, pass } = setup();
    parts.push('a', 'b');
    reader.look();
    await pass();
    // The second part is made, but nobody has heard it yet.
    expect(reader.overheard(Date.now())).toEqual(['a']);
    ends.shift()!();
    await pass(600);
    ends.shift()!();
    const endedAt = Date.now();
    await pass(701);
    expect(onReading.mock.calls).toEqual([[true], [false]]);
    expect([0, 401, 701, 1000, 1001].map((ms) => reader.overheard(endedAt + ms))).toEqual([['a', 'b'], ['b'], ['b'], ['b'], []]);
  });
  it('is silent from the moment it is held', async () => {
    const { reader, parts, pass } = setup();
    parts.push('a');
    reader.look();
    await pass(50);
    reader.hold();
    const heldAt = Date.now();
    await pass(5000);
    expect([1000, 1001].map((ms) => reader.overheard(heldAt + ms))).toEqual([['a'], []]);
    reader.goOn();
    expect(reader.overheard(Date.now() + 5000)).toEqual(['a']);
    reader.hold();
    await pass(5000);
    reader.drop();
    expect(reader.overheard(Date.now())).toEqual([]);
  });
  it('has not said what was made while it was held', async () => {
    const { reader, parts, say, pass } = setup();
    let made: (sound: VoiceResult<VoiceSound>) => void = () => undefined;
    say.mockImplementationOnce(() => new Promise((resolve) => { made = resolve as never; }));
    parts.push('a');
    reader.look();
    await pass();
    reader.hold();
    made({ ok: true, pcm: new Uint8Array(2) as never, rate: 44100 });
    await pass(100);
    expect(reader.overheard(Date.now())).toEqual([]);
    reader.goOn();
    expect(reader.overheard(Date.now())).toEqual(['a']);
  });
  it('plays nothing that was made for an answer nobody wants any more', async () => {
    const { reader, parts, ends, say, onReading, pass } = setup();
    let made: (sound: VoiceResult<VoiceSound>) => void = () => undefined;
    say.mockImplementationOnce(() => new Promise((resolve) => { made = resolve as never; }));
    parts.push('a');
    reader.look();
    await pass();
    reader.drop();
    made({ ok: true, pcm: new Uint8Array(2) as never, rate: 44100 });
    await pass();
    expect([ends.length, onReading.mock.calls]).toEqual([0, [[true], [false]]]);
    reader.tell([{ text: 'Uwaga.', language: 'pl' }]);
    await pass();
    expect(ends).toHaveLength(1);
  });
  it('asks a voice that broke down once more, then says so', async () => {
    const broken = { ok: false, fault: 'engine' } as const;
    const { reader, parts, log, onFault, pass } = setup([broken, null as never, broken, broken]);
    parts.push('a');
    reader.look();
    await pass();
    expect([log, onFault.mock.calls]).toEqual([['a', 'a'], []]);
    parts.push('b');
    reader.look();
    await pass();
    expect([log, onFault.mock.calls]).toEqual([['a', 'a', 'b', 'b'], [['engine']]]);
  });
});

describe('the player', () => {
  const made: { startedAt: number; duration: number; isStopped: boolean; onended: (() => void) | null }[] = [];
  const context = { state: 'suspended', currentTime: 0 };
  beforeEach(() => {
    made.length = 0;
    Object.assign(context, { state: 'suspended', currentTime: 0 });
    vi.stubGlobal('window', { mc: { platform: 'darwin' } });
    vi.stubGlobal('AudioContext', class {
      get state() { return context.state; }
      get currentTime() { return context.currentTime; }
      createBuffer = (_channels: number, length: number, rate: number) => { const data = new Float32Array(length); return { duration: length / rate, getChannelData: () => data }; };
      createBufferSource = () => {
        const source = { startedAt: -1, duration: 0, isStopped: false, buffer: null as { duration: number } | null, onended: null, connect() {}, disconnect() {}, start(at: number) { source.startedAt = at; source.duration = source.buffer!.duration; }, stop() { source.isStopped = true; } };
        made.push(source);
        return source;
      };
      resume = async () => { context.state = 'running'; };
      suspend = async () => { context.state = 'suspended'; };
      close = async () => { context.state = 'closed'; };
    });
  });
  const second = () => ({ pcm: new Uint8Array(2000) as never, rate: 1000 });

  it('plays one right behind the other, and stands still while it is held', async () => {
    const player = openPlayer();
    void player.add(second());
    void player.add(second());
    await vi.advanceTimersByTimeAsync(0);
    expect(made[1].startedAt - made[0].startedAt).toBeCloseTo(1);
    expect(context.state).toBe('running');
    player.pause();
    await vi.advanceTimersByTimeAsync(0);
    void player.add(second());
    await vi.advanceTimersByTimeAsync(0);
    expect(context.state).toBe('suspended');
    player.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(context.state).toBe('running');
  });
  it('says which sound is heard and how far it is, and nothing while it is held or over', async () => {
    const steps: [object, number][] = [];
    const player = openPlayer((sound: object, seconds: number) => steps.push([sound, seconds]));
    const [one, two] = [second(), second()];
    void player.add(one);
    void player.add(two);
    await vi.advanceTimersByTimeAsync(0);
    context.currentTime = 0.53;
    await vi.advanceTimersByTimeAsync(100);
    context.currentTime = 1.23;
    await vi.advanceTimersByTimeAsync(100);
    expect(steps.map(([sound]) => sound === one)).toEqual([true, false]);
    expect(steps[0][1]).toBeCloseTo(0.5);
    expect(steps[1][1]).toBeCloseTo(0.2);
    player.pause();
    await vi.advanceTimersByTimeAsync(500);
    expect(steps).toHaveLength(2);
    player.resume();
    await vi.advanceTimersByTimeAsync(100);
    expect(steps).toHaveLength(3);
    for (const { onended } of made) onended!();
    await vi.advanceTimersByTimeAsync(500);
    expect(steps).toHaveLength(3);
  });
  it('tells everybody who waits when it stops, and begins anew after it', async () => {
    const player = openPlayer();
    const done = vi.fn();
    void player.add(second()).then(done);
    void player.add(second()).then(done);
    await vi.advanceTimersByTimeAsync(0);
    player.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect([done.mock.calls.length, made.every(({ isStopped }) => isStopped)]).toEqual([2, true]);
    context.currentTime = 5;
    void player.add(second());
    await vi.advanceTimersByTimeAsync(0);
    expect(made[2].startedAt).toBeCloseTo(5.03);
    player.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(context.state).toBe('closed');
  });
});
