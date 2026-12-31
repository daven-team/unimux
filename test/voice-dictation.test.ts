// @vitest-environment jsdom
// Dictation: from the first use to the text in the field of the chat it was begun for, and never a decision by voice.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Computed paths keep tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
interface MicEvents { level(rms: number): void; heard(heard: { speechMs: number; silenceMs: number; live?: string }): void; fault(why: string): void }
const mic = vi.hoisted(() => ({ open: vi.fn(), on: null as unknown, closed: 0, drain: vi.fn(async () => {}) }));
vi.mock('../src/renderer/src/agent/voice/mic', () => ({ MicError: class extends Error { why: string; constructor(why: string) { super(why); this.why = why; } }, openMic: mic.open }));

let voice: any; let state: any; let line: any; let trouble: any; let prep: any;
let host: any; let content: any; let place: any; let answers: any; let target: any; let store: any;
let wire: any; let sending: any;
let toasts: () => { text: string }[];
const listeners: Record<string, (...args: any[]) => void> = {};
const api = { status: vi.fn(), prepare: vi.fn(), open: vi.fn(), hear: vi.fn(), close: vi.fn(), cancelFetch: vi.fn() };
let field: HTMLTextAreaElement;
let session = 0;
const heard = (text: string) => ({ ok: true, text });
const settle = () => vi.advanceTimersByTimeAsync(0);
const events = () => mic.on as MicEvents;
const why = () => trouble.useVoiceNote.getState().note?.why ?? null;

beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', on: (channel: string, cb: () => void) => { listeners[channel] = cb; return () => {}; }, applyStateEdit: () => new Promise(() => {}), voice: api, chat: { visible: vi.fn(), read: vi.fn(), list: async () => [] } } });
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  voice = await load('agent/voice/dictation');
  state = await load('agent/voice/voiceState');
  line = await load('agent/voice/dictationState');
  trouble = await load('agent/voice/voiceTrouble');
  prep = await load('agent/voice/prepare');
  content = await load('agent/composerContent');
  place = await load('agent/composerField');
  answers = await load('agent/questionAnswer');
  target = await load('library/chatTarget');
  store = await load('store');
  wire = await load('agent/wire');
  sending = await load('agent/sendMessage');
  toasts = (await load('ui/Toast')).toastRows;
  await load('agent/mainHost');
  host = await load('agent/chatHost');
}, 60_000);

/** The chat on the screen; null: none. */
function show(key: string | null): void {
  field?.remove();
  place.setComposerField(null, target.getLibraryChatTarget()?.threadId);
  target.setLibraryChatTarget(null);
  if (key === null) return;
  field = document.body.appendChild(document.createElement('textarea'));
  place.setComposerField(field, key);
  target.setLibraryChatTarget({ threadId: key, title: key, insert() {} });
}
let chats = 0;
let key = '';
beforeEach(() => {
  vi.useFakeTimers();
  key = `t${++chats}`;
  show(key);
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en' } }));
  api.status.mockReset().mockResolvedValue({ isThere: true, packs: [] });
  api.prepare.mockReset().mockResolvedValue({ ok: true });
  api.open.mockReset().mockImplementation(async () => ({ ok: true, session: ++session, key: null }));
  api.hear.mockReset().mockResolvedValue(heard('look at this'));
  for (const f of [api.close, api.cancelFetch]) f.mockReset().mockResolvedValue(undefined);
  mic.closed = 0;
  mic.drain.mockClear();
  mic.open.mockReset().mockImplementation(async (_: number, on: MicEvents) => {
    mic.on = on;
    return { label: 'Desk', setMuted() {}, drain: mic.drain, close: () => { mic.closed = 1; } };
  });
});
afterEach(async () => {
  voice.cancelDictation(state.useVoice.getState().dictation ?? '');
  await settle();
  trouble.noteVoice(null);
  vi.useRealTimers();
});
const start = async () => { voice.startDictation(key); await settle(); };
const end = async (how: 'write' | 'send' = 'write') => { const done = voice.finishDictation(key, how); await settle(); await done; };
const goes = () => Boolean(content.contentOf(key).goes);

describe('dictation', () => {
  it('writes behind what is there, and closes the microphone and the session', async () => {
    content.changeContent(key, { text: 'please' });
    field.value = 'please';
    field.setSelectionRange(6, 6);
    await start();
    expect([state.useVoice.getState().dictation, line.useDictation.getState().phase, document.activeElement]).toEqual([key, 'recording', field]);
    await end();
    expect([content.contentOf(key).text, goes(), mic.closed, api.close.mock.calls, state.useVoice.getState().dictation]).toEqual(['please look at this', false, 1, [[session]], null]);
    expect(mic.drain).toHaveBeenCalledTimes(1);
  });

  it('shows the words while they are said, and drops them with Escape', async () => {
    content.changeContent(key, { text: 'please' });
    field.value = 'please';
    field.setSelectionRange(6, 6);
    await start();
    events().heard({ speechMs: 900, silenceMs: 0, live: 'look.' });
    expect(content.contentOf(key).text).toBe('please look');
    events().heard({ speechMs: 1200, silenceMs: 0, live: 'look at' });
    expect(content.contentOf(key).text).toBe('please look at');
    voice.cancelDictation(key);
    expect(content.contentOf(key).text).toBe('please');
    await start();
    events().heard({ speechMs: 900, silenceMs: 0, live: 'look at his' });
    await end();
    expect(content.contentOf(key).text).toBe('please look at this');
  });

  it('keeps the words that stand there when the engine has no better ones, and takes them back when it heard none', async () => {
    await start();
    events().heard({ speechMs: 900, silenceMs: 0, live: 'look' });
    api.hear.mockResolvedValue({ ok: false, fault: 'engine' });
    await end('send');
    expect([content.contentOf(key).text, goes(), why()]).toEqual(['look', false, 'engine']);
    content.changeContent(key, { text: '' });
    api.hear.mockResolvedValue(heard(''));
    await start();
    events().heard({ speechMs: 900, silenceMs: 0, live: 'hm' });
    await end();
    expect([content.contentOf(key).text, why()]).toEqual(['', 'noWords']);
  });

  it('says what the user speaks: what they chose, else the language of Windows, never that of the app', async () => {
    const asked = async () => { await start(); await end(); return [api.open.mock.calls.at(-1), api.hear.mock.calls.at(-1)?.[1]]; };
    listeners['voice:status']({ isThere: true, packs: [], languages: ['uk', 'pl-PL'] });
    expect(await asked()).toEqual([['dictation', 'pl'], 'pl']);
    store.update((s: any) => ({ ...s, settings: { ...s.settings, voice: { language: 'auto' } } }));
    expect(await asked()).toEqual([['dictation', 'auto'], 'auto']);
    store.update((s: any) => ({ ...s, settings: { ...s.settings, voice: undefined } }));
  });

  it('sends what was said when the user ends it with send', async () => {
    await start();
    await end('send');
    expect([content.contentOf(key).text, goes()]).toEqual(['look at this', true]);
  });

  it('never sends what may have been heard wrong, and says so', async () => {
    api.hear.mockResolvedValueOnce({ ok: true, text: 'Ха купса', isDoubtful: true });
    await start();
    await end('send');
    expect([content.contentOf(key).text, goes(), why()]).toEqual(['Ха купса', false, 'doubtful']);
  });

  it('puts the text into the chat it was begun for when the user leaves it, and does not send it', async () => {
    await start();
    const other = `${key}-other`;
    show(other);
    await vi.advanceTimersByTimeAsync(300);
    expect([content.contentOf(key).text, goes(), content.contentOf(other).text, state.useVoice.getState().dictation]).toEqual(['look at this', false, '', null]);
  });

  it('ends when Settings come over the chat', async () => {
    await start();
    store.setUi({ settingsActive: true });
    await vi.advanceTimersByTimeAsync(300);
    store.setUi({ settingsActive: false });
    expect([content.contentOf(key).text, mic.closed]).toEqual(['look at this', 1]);
  });

  it('drops everything with Escape, also what the engine still says', async () => {
    let answer: (value: unknown) => void = () => {};
    api.hear.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await start();
    const done = voice.finishDictation(key, 'write');
    await settle();
    voice.cancelDictation(key);
    answer(heard('too late'));
    await done;
    expect([content.contentOf(key).text, mic.closed > 0, why()]).toEqual(['', true, null]);
  });

  it('dropped while the microphone opens leaves none open', async () => {
    let answer: (value: unknown) => void = () => {};
    mic.open.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await start();
    expect(line.useDictation.getState().phase).toBe('opening');
    voice.cancelDictation(key);
    answer({ label: '', drain: mic.drain, close: () => { mic.closed = 1; } });
    await settle();
    expect([mic.closed, api.close.mock.calls.length, state.useVoice.getState().dictation]).toEqual([1, 1, null]);
  });

  it('says that there were no words, for a while', async () => {
    api.hear.mockResolvedValue(heard(' '));
    await start();
    field.blur();
    await end('send');
    expect([content.contentOf(key).text, goes(), why(), document.activeElement]).toEqual(['', false, 'noWords', field]);
    await vi.advanceTimersByTimeAsync(9000);
    expect(why()).toBeNull();
  });

  it('asks a broken engine once more, keeps what it still knows and does not send it', async () => {
    api.hear.mockResolvedValueOnce({ ok: false, fault: 'engine' });
    await start();
    await end('send');
    expect([content.contentOf(key).text, goes(), why()]).toEqual(['look at this', false, 'engine']);
  });

  it('writes what was heard until the microphone was pulled out', async () => {
    await start();
    events().fault('micGone');
    await settle();
    expect([content.contentOf(key).text, goes(), why()]).toEqual(['look at this', false, 'micGone']);
  });

  it('only hints at a microphone nobody hears, until something is heard', async () => {
    await start();
    events().fault('micSilent');
    expect([trouble.useVoiceNote.getState().note, state.useVoice.getState().dictation]).toEqual([{ key, why: 'micSilent', name: 'Desk' }, key]);
    events().level(0.1);
    expect(why()).toBeNull();
  });

  it('says why the microphone does not open', async () => {
    const { MicError } = await import(/* @vite-ignore */ `${src}agent/voice/mic`);
    mic.open.mockRejectedValue(new MicError('micDenied'));
    await start();
    expect([why(), state.useVoice.getState().dictation, api.close.mock.calls.length]).toEqual(['micDenied', null, 1]);
  });

  it('ends after five minutes in which nobody spoke', async () => {
    api.hear.mockResolvedValue(heard(''));
    await start();
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 5000);
    expect([state.useVoice.getState().dictation, line.useDictation.getState().secondsLeft]).toEqual([key, 5]);
    await vi.advanceTimersByTimeAsync(5500);
    expect([state.useVoice.getState().dictation, mic.closed, why()]).toEqual([null, 1, 'noWords']);
  });

  it('ends after five minutes of speech, however late it began, and says so shortly before', async () => {
    await start();
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    events().heard({ speechMs: 100, silenceMs: 0 });
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 10_000);
    expect(line.useDictation.getState().secondsLeft).toBeGreaterThan(8);
    await vi.advanceTimersByTimeAsync(11_000);
    expect([state.useVoice.getState().dictation, content.contentOf(key).text]).toEqual([null, 'look at this']);
  });

  it('that the engine ended says why, and writes nothing', async () => {
    await start();
    listeners['voice:ended'](session, 'engine');
    expect([state.useVoice.getState().dictation, why(), mic.closed]).toEqual([null, 'engine', 1]);
    listeners['voice:ended'](session, 'hidden');
    expect(why()).toBe('engine');
  });

  it('writes what was said before the window was hidden, and says so until the user could read it', async () => {
    await start();
    listeners['voice:ended'](session, 'hidden');
    listeners['window:shown'](false);
    expect(mic.closed).toBe(1);
    await settle();
    expect([content.contentOf(key).text, goes(), state.useVoice.getState().dictation, api.close.mock.calls, why()]).toEqual(['look at this', false, null, [[session]], 'hidden']);
    await vi.advanceTimersByTimeAsync(60_000);
    listeners['window:shown'](true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(why()).toBe('hidden');
    await vi.advanceTimersByTimeAsync(4000);
    expect(why()).toBeNull();
  });

  it('says that the window was hidden also when the last sound was refused first, or no session came', async () => {
    await start();
    events().fault('gone');
    listeners['voice:ended'](session, 'hidden');
    await settle();
    expect([content.contentOf(key).text, why()]).toEqual(['look at this', 'hidden']);
    api.open.mockResolvedValue({ ok: false, fault: 'gone' });
    await start();
    expect([why(), state.useVoice.getState().dictation]).toEqual(['hidden', null]);
  });

  it('sends what is typed while the microphone still opens, and with an empty field goes on opening', async () => {
    let answer: (value: unknown) => void = () => {};
    mic.open.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await start();
    await end('send');
    expect([state.useVoice.getState().dictation, goes()]).toEqual([key, false]);
    content.changeContent(key, { text: 'typed before' });
    await end('send');
    expect([state.useVoice.getState().dictation, content.contentOf(key).text, goes(), api.hear.mock.calls.length]).toEqual([null, 'typed before', true, 0]);
    answer({ label: '', drain: mic.drain, close: () => { mic.closed = 1; } });
    await settle();
    expect(mic.closed).toBe(1);
  });

  it('goes on in the chat that an example began, and leaves nothing in the next new one', async () => {
    const draft = key = `draft:a:${chats}`;
    show(draft);
    await start();
    const thread = `began-${chats}`;
    show(thread);
    sending.noteBegun(draft, thread);
    await vi.advanceTimersByTimeAsync(300);
    expect([state.useVoice.getState().dictation, line.useDictation.getState().phase]).toEqual([thread, 'recording']);
    key = thread;
    await end();
    expect([content.contentOf(thread).text, content.contentOf(draft).text]).toEqual(['look at this', '']);
  });

  it('does not begin while a conversation or another dictation runs', async () => {
    state.useVoice.setState({ talk: 'x' });
    await start();
    expect([toasts().at(-1)?.text, api.prepare.mock.calls.length]).toEqual(['End the voice conversation first.', 0]);
    state.useVoice.setState({ talk: null, dictation: 'x' });
    await start();
    expect([toasts().at(-1)?.text, api.prepare.mock.calls.length]).toEqual(['Finish dictating first.', 0]);
    state.useVoice.setState({ dictation: null });
  });
});

describe('a voice never decides', () => {
  it.each(['tak', 'nie', 'true', 'yes'])('"%s" at a permission is only written', async (word) => {
    const seen = vi.spyOn(wire, 'chatWire').mockReturnValue({ store: () => ({ get: () => ({ entries: new Map([['a', { kind: 'approval', outcome: null }]]) }) }) });
    api.hear.mockResolvedValue(heard(word));
    await start();
    await end('send');
    seen.mockRestore();
    expect([content.contentOf(key).text, goes()]).toEqual([word, false]);
  });

  it('nor fills in the form of a program', async () => {
    const card = vi.spyOn(answers, 'fieldCard').mockReturnValue({ id: 'q', kind: 'question', allow: null, isForm: true });
    api.hear.mockResolvedValue(heard('true'));
    await start();
    await end('send');
    card.mockRestore();
    expect([content.contentOf(key).text, goes()]).toEqual(['true', false]);
  });
});

describe('the first use', () => {
  it('begins by itself when all is there and the chat is still on the screen', async () => {
    let ready: (value: unknown) => void = () => {};
    api.prepare.mockImplementation(() => new Promise((resolve) => { ready = resolve; }));
    await start();
    expect([state.useVoice.getState().loading, api.open.mock.calls.length]).toEqual([{ key, use: 'dictation' }, 0]);
    ready({ ok: true });
    await settle();
    expect([state.useVoice.getState().loading, state.useVoice.getState().dictation]).toEqual([null, key]);
  });

  it('only says that it is ready when the user is elsewhere, and opens no microphone', async () => {
    let ready: (value: unknown) => void = () => {};
    api.prepare.mockImplementation(() => new Promise((resolve) => { ready = resolve; }));
    await start();
    show(`${key}-other`);
    await vi.advanceTimersByTimeAsync(5000);
    ready({ ok: true });
    await settle();
    expect([toasts().at(-1)?.text, api.open.mock.calls.length]).toEqual(['Voice is ready.', 0]);
  });

  it('says that it is ready only once the window is shown', async () => {
    let ready: (value: unknown) => void = () => {};
    api.prepare.mockImplementation(() => new Promise((resolve) => { ready = resolve; }));
    await start();
    listeners['window:shown'](false);
    await vi.advanceTimersByTimeAsync(5000);
    const before = toasts().length;
    ready({ ok: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(toasts()).toHaveLength(before);
    listeners['window:shown'](true);
    expect([toasts().at(-1)?.text, api.open.mock.calls.length]).toEqual(['Voice is ready.', 0]);
  });

  it.each([[false, 672], [true, 400]])('says how much room it still needs, also before the status tells the fault (small chat: %s)', async (isSmall, bytes) => {
    const before = host.chatHost();
    host.setChatHost({ ...before, isSmall });
    api.prepare.mockResolvedValue({ ok: false, fault: 'disk', missingBytes: 5 });
    api.status.mockResolvedValue({ isThere: true, packs: [
      { id: 'quick-pl', state: 'absent', bytes: 1000, done: 328 }, { id: 'parakeet-redux', state: 'absent', bytes: 500, done: 100, fault: 'disk' }, { id: 'supertonic-3', state: 'absent', bytes: 145, done: 0 },
    ] });
    await start();
    host.setChatHost(before);
    expect(trouble.useVoiceNote.getState().note).toMatchObject({ why: 'disk', bytes });
  });

  it('cancelled stops the files it waits for and never begins', async () => {
    let ready: (value: unknown) => void = () => {};
    api.prepare.mockImplementation(() => new Promise((resolve) => { ready = resolve; }));
    await start();
    const pack = (id: string, now: string) => ({ id, state: now, bytes: 100, done: 1 });
    listeners['voice:status']({ isThere: true, packs: [pack('parakeet-ultra', 'loading'), pack('parakeet-redux', 'loading'), pack('supertonic-3', 'absent')] });
    prep.cancelPrepare();
    ready({ ok: true });
    await settle();
    expect([api.cancelFetch.mock.calls, state.useVoice.getState(), api.open.mock.calls.length]).toEqual([[['parakeet-ultra']], { loading: null, talk: null, dictation: null }, 0]);
  });

  it.each(['network', 'disk', 'damaged', 'noEngine', 'busy'])('says what went wrong: %s', async (fault) => {
    api.prepare.mockResolvedValue({ ok: false, fault });
    await start();
    expect([why(), state.useVoice.getState().loading]).toEqual([fault, null]);
  });

  it('is silent about a cancelled download', async () => {
    api.prepare.mockResolvedValue({ ok: false, fault: 'cancelled' });
    await start();
    expect(why()).toBeNull();
  });
});
