// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { contentOf } from '../src/renderer/src/agent/composerContent';
import { chatWire } from '../src/renderer/src/agent/wire';
import type { ApprovalRequest, ThreadEvent } from '../src/shared/chatEvents';
import type { Heard, VoiceResult } from '../src/shared/voice';
import { axeViolations, mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/files', async (original) => ({ ...await original<object>(), openLocalFile: vi.fn(), openFile: vi.fn(), showTerminalTabs: vi.fn(), leaveMainViews: vi.fn() }));
/** The chat on the screen. */
const front = vi.hoisted(() => ({ id: '' }));
vi.mock('../src/renderer/src/agent/agentUi', async (original) => ({ ...await original<object>(), isThreadInFront: (id: string) => id === front.id }));
vi.mock('../src/renderer/src/terminalLinks', () => ({ confirmTerminalLink: vi.fn() }));

interface MicEvents { level(rms: number): void; heard(heard: Heard): void; fault(why: string): void }

/** The microphone, the loudspeaker and the first download, as `voice/mic.ts`, `player.ts` and `prepare.ts` give them. */
const fake = vi.hoisted(() => ({
  mics: [] as { session: number; on: MicEvents; isMuted: boolean; isClosed: boolean }[],
  /** The session that is open: the backend refuses the sound of every other one. */
  session: 0,
  played: [] as { pcm: Uint8Array; end: () => void }[],
  isHeld: false,
  isReady: true,
  micFault: null as string | null,
}));
vi.mock('../src/renderer/src/agent/voice/prepare', () => ({ prepareVoice: async () => fake.isReady }));
vi.mock('../src/renderer/src/agent/voice/mic', () => ({
  openMic: async (session: number, on: MicEvents) => {
    if (fake.micFault) { on.fault(fake.micFault); throw new Error(fake.micFault); }
    const mic = { session, on, isMuted: false, isClosed: false };
    fake.mics.push(mic);
    return { label: 'Headset', setMuted: (is: boolean) => { mic.isMuted = is; }, close: () => { mic.isClosed = true; } };
  },
}));
vi.mock('../src/renderer/src/agent/voice/player', () => ({
  openPlayer: () => ({
    add: (sound: { pcm: Uint8Array }) => new Promise<void>((resolve) => {
      const now = { pcm: sound.pcm, end: () => { fake.played = fake.played.filter((p) => p !== now); resolve(); } };
      fake.played.push(now);
    }),
    pause: () => { fake.isHeld = true; }, resume: () => { fake.isHeld = false; },
    stop: () => { for (const { end } of [...fake.played]) end(); }, close: () => undefined,
  }),
}));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);
let React: any; let PendingApprovals: any; let VoiceBarHost: any; let VoiceBarPlace: any; let ContextMenuHost: any; let talk: any; let useTalk: any; let useVoice: any; let useAgentUi: any; let store: any; let useFirstSendCards: any; let toastRows: any;
let mounted: Mounted | null = null;
let threadId = '';
let threads = 0;
let seq = 0;
let sessions = 0;
const frames: (() => void)[] = [];
const heardBy: Record<string, ((...args: any[]) => void)[]> = {};
const emit = (channel: string, ...args: unknown[]) => act(() => { for (const fn of heardBy[channel] ?? []) fn(...args); });
const respond = vi.fn(); const answerQuestion = vi.fn(); const send = vi.fn(); const interrupt = vi.fn();
let words: VoiceResult<{ text: string; isDoubtful?: true }> = { ok: true, text: '' };
const voice = {
  prepare: vi.fn(async () => ({ ok: true })), open: vi.fn(), close: vi.fn(async (session: number) => { if (fake.session === session) fake.session = 0; }), hear: vi.fn(async () => words), forget: vi.fn(async () => undefined), hush: vi.fn(async () => undefined),
  say: vi.fn(async (_session: number, _part: { text: string; language: string }) => ({ ok: true, pcm: new Uint8Array(2), rate: 44100 })), openMicrophoneSettings: vi.fn(),
};
const said = () => voice.say.mock.calls.map(([, part]) => part.text);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  Object.assign(window, { mc: {
    platform: 'win32',
    on: (channel: string, cb: () => void) => { (heardBy[channel] ??= []).push(cb); return () => { heardBy[channel] = heardBy[channel].filter((f) => f !== cb); }; },
    chat: { respond, answerQuestion, send, interrupt, visible: vi.fn(), read: vi.fn(), list: async () => [], folderToTrust: async () => null },
    providers: { secretNames: async () => [] },
    voice, applyStateEdit: () => new Promise(() => undefined),
  } });
  // What the user speaks, while Windows tells nothing of its languages.
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['pl-PL']);
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  HTMLElement.prototype.scrollIntoView = vi.fn();
  React = await import('react');
  ({ PendingApprovals } = await load('agent/PendingApprovals'));
  ({ VoiceBarHost } = await load('agent/voice/VoiceBarHost'));
  ({ ContextMenuHost } = await load('ui/ContextMenu'));
  ({ VoiceBarPlace } = await load('agent/voice/VoiceBarPlace'));
  talk = { ...await load('agent/voice/talk'), ...await load('agent/voice/conversation') };
  await load('agent/voice/VoiceBar');
  ({ useTalk } = await load('agent/voice/talkState'));
  ({ useVoice } = await load('agent/voice/voiceState'));
  ({ useAgentUi } = await load('agent/agentUi'));
  store = await load('store');
  ({ useFirstSendCards } = await load('agent/firstSendCards'));
  ({ toastRows } = await load('ui/Toast'));
  await (await load('agent/threadIndex')).initThreadIndex();
  await load('agent/mainHost');
  store.update((st: any) => ({ ...st, settings: { ...st.settings, language: 'pl', agentModeNoticeSeen: true, appMode: 'agent' } }));
  await (await load('i18n')).loadLanguage('pl');
});

const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); for (const f of frames.splice(0)) f(); await vi.advanceTimersByTimeAsync(0); });
const push = async (...events: ThreadEvent[]) => { chatWire().push({ seq: ++seq, threads: [{ threadId, events }] }); await pass(); };
const setVoice = (voiceSettings: object) => store.update((st: any) => ({ ...st, settings: { ...st.settings, voice: voiceSettings } }));
const state = () => useTalk.getState().state;
const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
/** A row of the menu of the bar. */
const choose = (id: string) => {
  act(() => $('voice-options')!.click());
  act(() => $(id)!.click());
};
const mic = () => fake.mics[fake.mics.length - 1];
/** What a microphone tells while it is open and not muted. */
const tells = (what: (on: MicEvents) => void) => act(() => {
  const now = mic();
  if (!now || now.isClosed || now.isMuted) return;
  if (now.session === fake.session) return what(now.on);
  now.isClosed = true;
  now.on.fault('gone');
});
const loud = (rms = 0.1) => tells((on) => on.level(rms));
const hears = (speechMs: number, silenceMs = 0) => tells((on) => on.heard({ speechMs, silenceMs }));

beforeEach(async () => {
  Object.assign(fake, { mics: [], played: [], isHeld: false, isReady: true, micFault: null });
  for (const fn of [respond, answerQuestion, send, interrupt]) fn.mockReset().mockResolvedValue({ ok: true });
  for (const fn of Object.values(voice)) fn.mockClear();
  voice.open.mockImplementation(async () => ({ ok: true, session: fake.session = ++sessions, key: 'Ctrl+Shift+Space' }));
  words = { ok: true, text: '' };
  front.id = threadId = `talk${++threads}`;
  setVoice({});
  useAgentUi.setState({ visibleThreadId: threadId, draft: null });
  emit('chat:threads', { upserts: [{ id: threadId, projectId: 'p', provider: 'claude', agentRef: 'builtin:claude', title: 'T', status: 'idle', createdAt: 1, updatedAt: 1 }], removed: [] });
  vi.mocked(window.mc.chat.read).mockResolvedValue({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false, wireSeq: 0 } });
  await chatWire().setVisible(threadId);
  mounted = await mount(React.createElement(React.Fragment, null, React.createElement(PendingApprovals, { threadId }), React.createElement(VoiceBarPlace, { id: threadId }), React.createElement(VoiceBarHost), React.createElement(ContextMenuHost)));
});
afterEach(async () => {
  act(() => talk.endTalk());
  await pass(1000);
  await mounted?.unmount();
  mounted = null;
  useFirstSendCards.setState({}, true);
});

/** Real modules are loaded on the way. */
const settle = async () => { for (let i = 0; i < 20; i++) { await new Promise((resolve) => setImmediate(resolve)); await pass(); } };
const begin = async () => { talk.startTalk(threadId); await settle(); };
/** The whole press of the key. */
async function speak(text: string, isDoubtful = false) {
  words = { ok: true, text, ...isDoubtful && { isDoubtful: true } };
  emit('voice:key', true);
  await pass();
  loud();
  hears(800);
  await pass(800);
  emit('voice:key', false);
  await pass(300);
  await settle();
}
const answer = (id: string, text: string, isWhole = true): ThreadEvent => {
  const at = Date.now();
  return { type: isWhole ? 'itemCompleted' : 'itemStarted', item: { id, turnId: 't', startedAt: at, endedAt: isWhole ? at : null, kind: 'agentMessage', text } } as never;
};
const asks = (request: Partial<ApprovalRequest>): ThreadEvent => ({ type: 'approval', request: {
  requestId: 'r', kind: 'command', summary: 'npm test', details: { command: 'npm test' },
  options: [{ id: 'once', label: 'Allow once', kind: 'allowOnce' }, { id: 'no', label: 'Deny', kind: 'deny' }], ...request,
} }) as never;
const question = (extra: object = {}): ThreadEvent => asks({
  kind: 'question', summary: '', details: null, options: [{ id: 'ans', label: 'Answer', kind: 'answer' }], questions: [{ id: 'a', text: 'Który kolor wybrać?', choices: ['Czerwony', 'Zielony'] }], ...extra,
} as never);

describe('a spoken conversation', () => {
  it('sends what was said while the key was held and reads the answer', async () => {
    await begin();
    expect([useVoice.getState().talk, state().isOpen, $('voice-bar')?.dataset.state]).toEqual([threadId, true, 'ready']);
    expect(fake.mics).toHaveLength(0);
    await speak('Sprawdź moje zmiany.');
    expect(send.mock.calls.map(([id, input, mode]) => [id, input, mode])).toEqual([[threadId, { text: 'Sprawdź moje zmiany.', attachments: [] }, 'steer']]);
    expect(mic().isMuted).toBe(true);
    expect($('voice-bar')?.dataset.state).toBe('thinking');
    await push(answer('m1', 'Wszystko działa.\n\n```\nnpm test\n```'));
    expect([said(), $('voice-bar')?.dataset.state]).toEqual([['Wszystko działa.', 'Kod jest na czacie.'], 'speaking']);
    act(() => { for (const { end } of [...fake.played]) end(); });
    await pass(1000);
    expect(state().isReading).toBe(false);
    // The microphone is given back when nobody speaks.
    await pass(20_000);
    expect(mic().isClosed).toBe(true);
  });

  it('is interrupted by the next press, and "stop" ends the reading before it ends the work', async () => {
    await begin();
    await speak('Opowiedz mi o projekcie.');
    await push(answer('m1', 'To jest pierwsze zdanie. To jest drugie zdanie, trochę dłuższe. A to jest trzecie zdanie.'));
    emit('voice:key', true);
    await pass();
    expect([fake.isHeld, fake.played.length > 0]).toEqual([true, true]);
    loud();
    words = { ok: true, text: 'Wystarczy, zrób testy.' };
    await pass(700);
    emit('voice:key', false);
    await pass(300);
    expect([fake.played, fake.isHeld, send.mock.calls.length]).toEqual([[], false, 2]);
    await push(answer('m2', 'Robię testy teraz.'));
    expect(state().isReading).toBe(true);
    act(() => $('voice-stop')!.click());
    await pass();
    expect([state().isReading, interrupt.mock.calls.length]).toEqual([false, 0]);
  });

  it('interrupts the work when nothing is read', async () => {
    await begin();
    await speak('Zrób to.');
    await act(async () => { store.setUi({ settingsActive: true }); });
    expect($('voice-stop')!.getAttribute('aria-label')).toBe('Zatrzymaj');
    act(() => $('voice-stop')!.click());
    await pass();
    await act(async () => { store.setUi({ settingsActive: false }); });
    expect(interrupt.mock.calls).toEqual([[threadId]]);
  });

  it('puts a message that did not go out into its field', async () => {
    send.mockResolvedValue({ ok: false, code: 'failed', message: 'x' });
    await begin();
    await speak('Zapisz to.');
    expect([contentOf(threadId).text, state().hint, $('voice-notice')?.textContent]).toEqual(['Zapisz to.', 'notSent', 'Wiadomość nie wyszła. Jest w polu czatu.']);
  });

  it('begins only one at a time, never while somebody dictates, and not without its files', async () => {
    fake.isReady = false;
    await begin();
    expect(voice.open).not.toHaveBeenCalled();
    fake.isReady = true;
    useVoice.setState({ dictation: threadId });
    await begin();
    useVoice.setState({ dictation: null });
    expect(voice.open).not.toHaveBeenCalled();
    await begin();
    await begin();
    // Without the list of Windows the first language of the browser is what the user speaks.
    expect(voice.open.mock.calls).toEqual([['talk', 'pl']]);
  });

  it('drops the words of a session that has ended, and ends with the window', async () => {
    await begin();
    let hear: (words: VoiceResult<{ text: string }>) => void = () => undefined;
    voice.hear.mockImplementationOnce(() => new Promise((resolve) => { hear = resolve; }));
    await speak('Za późno.');
    emit('voice:ended', sessions, 'hidden');
    hear({ ok: true, text: 'Za późno.' });
    await pass();
    expect([send.mock.calls.length, useVoice.getState().talk, useTalk.getState().key, mic().isClosed, $('voice-bar')]).toEqual([0, null, null, true, null]);
    expect(voice.close).not.toHaveBeenCalled();
    expect(toastRows().map(({ text }: { text: string }) => text)).toContain('Rozmowa skończyła się, bo okno jest ukryte.');
  });

  it('goes on in the thread that the first message of an empty chat began', async () => {
    const target = vi.fn((_text: string, _how: object) => undefined);
    const key = 'draft:builtin:claude:p';
    useAgentUi.setState({ visibleThreadId: null, draft: { agentRef: 'builtin:claude', projectId: 'p', model: null, permission: null } });
    const { setLibraryChatTarget } = await load('library/chatTarget');
    setLibraryChatTarget({ threadId: key, insert: target });
    talk.startTalk(key);
    await settle();
    expect([useTalk.getState().agentRef, useVoice.getState().talk]).toEqual(['builtin:claude', key]);
    await speak('Zacznijmy od testów.');
    expect(target.mock.calls).toEqual([['Zacznijmy od testów.', { send: true }]]);
    const { noteBegun } = await load('agent/sendMessage');
    act(() => noteBegun(key, threadId));
    await pass();
    setLibraryChatTarget(null);
    expect([useTalk.getState().key, useVoice.getState().talk]).toEqual([threadId, threadId]);
    await push(answer('m1', 'Zaczynam od testów.'));
    expect(said()).toEqual(['Zaczynam od testów.']);
  });

  describe('in an empty chat', () => {
    const key = 'draft:builtin:claude:p';
    const draft = { agentRef: 'builtin:claude', projectId: 'p', model: null, permission: null };
    const start = async () => {
      useAgentUi.setState({ visibleThreadId: null, draft });
      talk.startTalk(key);
      await settle();
    };
    const where = () => [useTalk.getState().key, useVoice.getState().talk, useTalk.getState().agentRef];

    it('goes on in the thread of a first message that was typed or picked, and reads the answer', async () => {
      const [{ changeContent }, { noteBegun }] = [await load('agent/composerContent'), await load('agent/sendMessage')];
      await start();
      act(() => changeContent(key, { starting: true }));
      // The thread is on the screen a moment before its composer tells.
      act(() => { useAgentUi.setState({ visibleThreadId: threadId, draft: null }); noteBegun(key, threadId); changeContent(key, { starting: false }); });
      await pass();
      expect(where()).toEqual([threadId, threadId, 'builtin:claude']);
      await push(answer('m1', 'Oprowadzam po projekcie.'));
      expect(said()).toEqual(['Oprowadzam po projekcie.']);
      await speak('Dziękuję, dalej.');
      expect([send.mock.calls.map(([id]) => id), contentOf(key).text]).toEqual([[threadId], '']);
    });

    it('begins with the first sentence that is sure, and keeps the doubtful ones before it', async () => {
      const [{ changeContent }, { noteBegun }, { setLibraryChatTarget }] = [await load('agent/composerContent'), await load('agent/sendMessage'), await load('library/chatTarget')];
      const insert = vi.fn(() => changeContent(key, { text: '', starting: true }));
      setLibraryChatTarget({ threadId: key, insert });
      await start();
      for (const text of ['Ха купса', 'клей']) {
        await speak(text, true);
        expect([insert.mock.calls.length, state().hint]).toEqual([0, 'doubtful']);
      }
      expect(contentOf(key).text).toBe('Ха купса\nклей');
      await speak('Hej, kup se klej.');
      expect([insert.mock.calls, contentOf(key).text]).toEqual([[['Hej, kup se klej.', { send: true }]], '']);
      act(() => { noteBegun(key, threadId); changeContent(key, { starting: false }); });
      expect(contentOf(threadId).text).toBe('Ха купса\nклей');
      setLibraryChatTarget(null);
      await pass();
      expect([useVoice.getState().talk, state().hint]).toEqual([threadId, null]);
    });

    it('goes along to another agent or project', async () => {
      await start();
      act(() => useAgentUi.setState({ draft: { ...draft, agentRef: 'builtin:codex' } }));
      await pass();
      expect([...where(), state().isOpen]).toEqual(['draft:builtin:codex:p', 'draft:builtin:codex:p', 'builtin:codex', true]);
      act(() => useAgentUi.setState({ draft: { ...draft, projectId: 'q' } }));
      await pass();
      expect([useTalk.getState().key, useTalk.getState().projectId]).toEqual(['draft:builtin:claude:q', 'q']);
    });

    it('ends when the user leaves it, but not while its first message is on its way', async () => {
      const { changeContent } = await load('agent/composerContent');
      await start();
      act(() => changeContent(key, { starting: true }));
      act(() => useAgentUi.setState({ visibleThreadId: threadId, draft: null }));
      await pass();
      expect(useVoice.getState().talk).toBe(key);
      // Refused: there is no chat to go on in.
      act(() => changeContent(key, { starting: false }));
      await pass();
      expect([useVoice.getState().talk, $('voice-bar')]).toEqual([null, null]);
    });
  });

  it('ends with its chat', async () => {
    await begin();
    emit('chat:threads', { upserts: [], removed: [threadId] });
    await pass();
    expect(useVoice.getState().talk).toBe(null);
  });

  it('says why there is no microphone and begins again', async () => {
    await begin();
    fake.micFault = 'micDenied';
    emit('voice:key', true);
    await pass();
    expect([state().fault, $('voice-bar')?.dataset.state]).toEqual(['micDenied', 'stopped']);
    act(() => $('voice-settings')!.click());
    expect(voice.openMicrophoneSettings).toHaveBeenCalledOnce();
    fake.micFault = null;
    act(() => $('voice-retry')!.click());
    await pass();
    expect([state().fault, state().isOpen, voice.close.mock.calls.length, voice.open.mock.calls.length]).toEqual([null, true, 1, 2]);
  });

  describe('opens the microphone anew with every session', () => {
    it('after a click on "Ciągle" while it is still warm', async () => {
      await begin();
      await speak('Sprawdź testy.');
      choose('voice-mode-free');
      await settle();
      expect([fake.mics.length, fake.mics[0].isClosed, mic().session === fake.session]).toEqual([2, true, true]);
      words = { ok: true, text: 'Popraw wygląd.' };
      hears(900);
      hears(900, 1300);
      await settle();
      expect([state().fault, send.mock.calls.length]).toEqual([null, 2]);
    });

    it('after another key, and after the voice broke down', async () => {
      await begin();
      await speak('Raz.');
      setVoice({ talkKey: 'Ctrl+Shift+F9' });
      await settle();
      await speak('Dwa.');
      emit('voice:ended', fake.session, 'engine');
      fake.session = 0;
      await pass();
      expect([state().fault, mic().isClosed]).toEqual(['engine', true]);
      act(() => $('voice-retry')!.click());
      await settle();
      await speak('Trzy.');
      expect([state().fault, send.mock.calls.map(([, { text }]) => text)]).toEqual([null, ['Raz.', 'Dwa.', 'Trzy.']]);
    });
  });

  it('listens by itself in a continuous conversation, and hears its own voice for what it is', async () => {
    setVoice({ mode: 'free' });
    await begin();
    words = { ok: true, text: 'Sprawdź testy.' };
    hears(900);
    hears(900, 1300);
    await pass();
    expect(send).toHaveBeenCalledTimes(1);
    await push(answer('m1', 'Wszystkie testy przeszły bez błędów.'));
    words = { ok: true, text: 'wszystkie testy przeszły bez błędów' };
    hears(600);
    expect(fake.isHeld).toBe(true);
    hears(600, 1300);
    await pass();
    expect([send.mock.calls.length, fake.isHeld, fake.played.length]).toEqual([1, false, 1]);
  });
});

describe('the language the user speaks', () => {
  it('counts from the next sentence, and for what does not tell its own', async () => {
    setVoice({ language: 'de' });
    await begin();
    await speak('Prüfe das.');
    expect([voice.open.mock.calls[0], (voice.hear.mock.calls as unknown[][])[0][1]]).toEqual([['talk', 'de'], 'de']);
    setVoice({ language: 'auto' });
    await speak('Prüfe das.');
    expect((voice.hear.mock.calls as unknown[][])[1][1]).toBe('auto');
    setVoice({ language: 'de' });
    await push(answer('m1', '12.'));
    expect(voice.say.mock.calls.at(-1)![1]).toMatchObject({ text: '12.', language: 'de' });
  });

  it('is not the one of an answer that tells its own', async () => {
    setVoice({ language: 'de' });
    await begin();
    await speak('Sprawdź to.');
    await push(answer('m1', 'Wszystko działa i nie ma żadnych błędów.'));
    expect(voice.say.mock.calls.at(-1)![1]).toMatchObject({ language: 'pl' });
  });
});

describe('what may have been heard wrong', () => {
  const NOTE = 'Nie mam pewności, czy dobrze słyszę. Tekst jest w polu czatu.';

  it('is never sent: it stands in the field, and the conversation goes on', async () => {
    await begin();
    await push(answer('m0', 'x'));
    words = { ok: true, text: 'Ха купса клей', isDoubtful: true };
    emit('voice:key', true);
    await pass();
    loud();
    await pass(700);
    emit('voice:key', false);
    await pass(300);
    expect([send.mock.calls, contentOf(threadId).text, $('voice-notice')?.textContent, state().fault]).toEqual([[], 'Ха купса клей', NOTE, null]);
    words = { ok: true, text: '' };
    await speak('Kup klej.');
    expect(send.mock.calls.map(([, input]) => input.text)).toEqual(['Kup klej.']);
    expect($('voice-notice')).toBeNull();
  });

  it('answers no question by itself', async () => {
    await begin();
    await push(question());
    words = { ok: true, text: 'Zielony', isDoubtful: true };
    emit('voice:key', true);
    await pass();
    loud();
    await pass(700);
    emit('voice:key', false);
    await pass(300);
    expect([respond.mock.calls, send.mock.calls, contentOf(threadId).text]).toEqual([[], [], 'Zielony']);
  });
});

it('an agent with a voice of its own is read with it, every other one with the one of the settings', async () => {
  const agents = (value: object) => store.update((st: any) => ({ ...st, settings: { ...st.settings, agentMode: { ...st.settings.agentMode, agents: value } } }));
  agents({ 'builtin:claude': { speaker: 'm1' } });
  await begin();
  await speak('Sprawdź to.');
  await push(answer('m1', 'Wszystko działa.'));
  expect(voice.say.mock.calls.at(-1)![1]).toMatchObject({ speaker: 'm1' });
  agents({ 'user:other': { speaker: 'm1' } });
  await speak('Sprawdź to.');
  await push(answer('m2', 'Nadal wszystko działa.'));
  expect(voice.say.mock.calls.at(-1)![1]).not.toHaveProperty('speaker');
  agents({});
});

describe('a voice never decides', () => {
  const plan = asks({ kind: 'plan', summary: '', details: '1. x', options: [{ id: 'ok', label: 'Approve', kind: 'allowOnce' }, { id: 'no', label: 'Reject', kind: 'deny' }] } as never);
  const form = question({ details: { server: 'shop' }, questions: [{ id: 'a', text: 'Delete all?' }] });
  const nothing = () => expect([respond.mock.calls, answerQuestion.mock.calls, send.mock.calls]).toEqual([[], [], []]);

  it.each<[string, ThreadEvent]>([['a permission', asks({})], ['a plan', plan], ['the form of a program', form]])('about %s', async (_, card) => {
    await begin();
    await push(card);
    expect([$('voice-bar')?.dataset.state, $('voice-hold'), $('voice-state')?.textContent]).toEqual(['needsYou', null, 'Czeka na Twoją decyzję']);
    expect(said()).toEqual(['Agent prosi o zgodę. Zdecyduj na ekranie.']);
    for (const word of ['tak', 'nie', 'true']) await speak(word);
    nothing();
    expect(fake.mics).toHaveLength(0);
  });

  it('about a permission that comes up while the user speaks: the words go into the field', async () => {
    await begin();
    words = { ok: true, text: 'tak' };
    emit('voice:key', true);
    await pass();
    loud();
    hears(800);
    await push(asks({}));
    await pass(300);
    emit('voice:key', false);
    await pass(300);
    nothing();
    expect([contentOf(threadId).text, mic().isClosed, $('voice-notice')?.textContent]).toEqual(['tak', true, 'Wiadomość nie wyszła. Jest w polu czatu.']);
  });

  it('about the trust in a folder', async () => {
    await begin();
    act(() => useFirstSendCards.setState({ [threadId]: { folder: null, hasNotice: true, answer: () => { throw new Error('answered'); }, answered: new Promise(() => undefined) } }));
    await pass();
    for (const word of ['tak', 'nie', 'true']) await speak(word);
    nothing();
  });

  it('but answers a question that was on the screen when the user began', async () => {
    await begin();
    await push(question());
    expect(said()).toEqual(['Który kolor wybrać?', 'Czerwony.']);
    await speak('Zielony');
    expect(respond.mock.calls).toEqual([['r', { optionId: 'ans', answers: { a: 'Zielony' } }]]);
    expect(send).not.toHaveBeenCalled();
  });

  describe('and hears a choice that is named over the reading', () => {
    const over = async (text: string) => {
      words = { ok: true, text };
      hears(500);
      await pass(1400);
      hears(600, 1300);
      await settle();
    };
    const next = async (ms = 2000) => { act(() => fake.played[0].end()); await pass(ms); };
    beforeEach(async () => {
      setVoice({ mode: 'free' });
      await begin();
      await push(question());
    });

    it('that was not read yet, in the words of the card', async () => {
      // Its sound is made, but the question still plays.
      expect(said()).toEqual(['Który kolor wybrać?', 'Czerwony.']);
      await over('Czerwony.');
      expect([respond.mock.calls, fake.played]).toEqual([[['r', { optionId: 'ans', answers: { a: 'Czerwony' } }]], []]);
    });

    it('that was read before', async () => {
      await next();
      await next();
      expect(said()).toEqual(['Który kolor wybrać?', 'Czerwony.', 'Zielony.']);
      await over('Czerwony');
      expect(respond.mock.calls).toEqual([['r', { optionId: 'ans', answers: { a: 'Czerwony' } }]]);
    });

    it('but not one that the microphone may have from the loudspeaker: the user hears about it', async () => {
      await next();
      await over('Czerwony');
      nothing();
      expect([state().isReading, $('voice-notice')?.textContent, contentOf(threadId).text]).toEqual([true, 'Nie usłyszałem słów. Powiedz to jeszcze raz.', '']);
    });
  });

  describe('and never takes its own voice for the choice of the user', () => {
    const YES = [['r', { optionId: 'ans', answers: { a: 'Tak' } }]];
    /** The question is read up to its last choice, which plays. */
    const upToTheLast = async (mode: 'free' | 'hold') => {
      setVoice({ mode });
      await begin();
      await push(question({ questions: [{ id: 'a', text: 'Usunąć stary plik?', choices: ['Nie', 'Tak'] }] }));
      for (let i = 0; i < 2; i++) {
        act(() => fake.played[0].end());
        await pass(1500);
      }
      expect([said().at(-1), fake.played.length]).toEqual(['Tak.', 1]);
      words = { ok: true, text: 'Tak.' };
    };
    /** A speech of 300 ms that began this long after now. */
    const says = async (after: number) => {
      await pass(after + 700);
      hears(300, 400);
      await pass(900);
      hears(300, 1300);
      await settle();
    };
    const told = () => expect([$('voice-notice')?.textContent, contentOf(threadId).text]).toEqual(['Nie usłyszałem słów. Powiedz to jeszcze raz.', '']);

    it('when the echo of a short last one is told after the reading', async () => {
      await upToTheLast('free');
      act(() => fake.played[0].end());
      await says(50);
      expect(state().isReading).toBe(false);
      nothing();
      told();
      // Said again, it is the user.
      await says(200);
      expect(respond.mock.calls).toEqual(YES);
    });

    it('but the user may answer right after the reading, also with the last one', async () => {
      await upToTheLast('free');
      act(() => fake.played[0].end());
      await says(1050);
      expect(respond.mock.calls).toEqual(YES);
    });

    /** Holds the key, speaks after `silence` ms, and lets it go. */
    const holds = async (silence: number) => {
      emit('voice:key', true);
      await pass(silence + 400);
      loud();
      hears(400);
      emit('voice:key', false);
      await pass(300);
      await settle();
    };

    it('when the key is pressed while one is read', async () => {
      await upToTheLast('hold');
      await holds(100);
      nothing();
      told();
      // The reading was silent for long enough.
      await holds(1100);
      expect(respond.mock.calls).toEqual(YES);
    });

    it('but takes a word of the question from whoever answers before it is read', async () => {
      setVoice({ mode: 'hold' });
      await begin();
      let made: () => void = () => undefined;
      voice.say.mockImplementationOnce(() => new Promise((resolve) => { made = () => resolve({ ok: true, pcm: new Uint8Array(2), rate: 44100 }); }));
      await push(question({ questions: [{ id: 'a', text: 'Postgres czy SQLite?', choices: ['Postgres', 'SQLite'] }] }));
      words = { ok: true, text: 'Postgres' };
      emit('voice:key', true);
      await act(async () => made());
      await pass(500);
      loud();
      hears(400);
      emit('voice:key', false);
      await pass(300);
      await settle();
      expect(respond.mock.calls).toEqual([['r', { optionId: 'ans', answers: { a: 'Postgres' } }]]);
    });

    it('when nobody told where the speech began', async () => {
      await upToTheLast('hold');
      emit('voice:key', true);
      await pass(400);
      loud();
      emit('voice:key', false);
      await pass(300);
      await settle();
      nothing();
      told();
    });

    it('and another choice ends the reading at once, with the key too', async () => {
      await upToTheLast('hold');
      words = { ok: true, text: 'Nie' };
      await holds(100);
      expect(respond.mock.calls).toEqual([['r', { optionId: 'ans', answers: { a: 'Nie' } }]]);
      expect(fake.played).toEqual([]);
    });
  });

  it('and one that is gone by then gets nothing: the words are in the field', async () => {
    await begin();
    await push(question());
    let hear: (words: VoiceResult<{ text: string }>) => void = () => undefined;
    voice.hear.mockImplementationOnce(() => new Promise((resolve) => { hear = resolve; }));
    await speak('Zielony');
    await push({ type: 'approvalDone', requestId: 'r', decision: { optionId: 'deny', kind: 'deny', by: 'timeout' } } as never);
    hear({ ok: true, text: 'Zielony' });
    await pass();
    nothing();
    expect([contentOf(threadId).text, $('voice-notice')?.textContent]).toEqual(['Zielony', 'Wiadomość nie wyszła. Jest w polu czatu.']);
  });

  it('nor about a question that is not on the screen', async () => {
    await begin();
    front.id = 'another';
    await push(question());
    expect(said()).toEqual(['Agent ma pytanie. Odpowiedz na czacie.']);
    await speak('Zielony');
    nothing();
  });
});

describe('the bar', () => {
  const settings = (settingsActive: boolean) => act(async () => { store.setUi({ settingsActive }); });
  const isAtFoot = () => document.documentElement.dataset.voiceBar === 'bottom';

  it('goes from its chat to the foot of the other pages and back: the same bar, with its focus and the button still held', async () => {
    await begin();
    const [bar, hold] = [$('voice-bar')!, $('voice-hold')!];
    expect([bar.closest('.voice-place') !== null, isAtFoot(), $('voice-chat'), document.activeElement === hold]).toEqual([true, false, null, true]);
    await act(async () => { hold.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })); });
    await settings(true);
    expect([$('voice-bar') === bar, bar.closest('.voice-float') !== null, isAtFoot(), document.activeElement === hold, state().ear]).toEqual([true, true, true, true, 'hearing']);
    // Whoever holds it with the keyboard lets go with the focus, so a page that opens leaves it there.
    await settings(false);
    expect([$('voice-bar') === bar, bar.closest('.voice-place') !== null, isAtFoot(), document.activeElement === hold, state().ear]).toEqual([true, true, false, true, 'hearing']);
    expect([voice.open.mock.calls.length, voice.close.mock.calls.length, state().turn]).toEqual([1, 0, 1]);
  });

  it('leads to its chat by the name, from the settings and from CLI mode', async () => {
    await begin();
    await act(async () => { store.setUi({ settingsActive: true }); store.update((st: any) => ({ ...st, settings: { ...st.settings, appMode: 'cli' } })); });
    act(() => $('voice-chat')!.click());
    await pass();
    expect([store.getUi().settingsActive, store.getS().settings.appMode, $('voice-bar')!.closest('.voice-place') !== null]).toEqual([false, 'agent', true]);
  });

  it('says at the foot of a page what is wrong in the place of what goes on, and has the way out there', async () => {
    fake.micFault = 'micDenied';
    await begin();
    await settings(true);
    emit('voice:key', true);
    await settle();
    expect([$('voice-notice')?.textContent, $('voice-hold'), $('voice-settings') !== null, $('voice-retry') !== null]).toEqual(['Windows nie pozwala używać mikrofonu. Włącz dostęp dla aplikacji klasycznych.', null, true, true]);
    await settings(false);
    emit('voice:key', false);
  });

  it('has the button that stops at one place, and it keeps the focus', async () => {
    await begin();
    const stop = () => $('voice-stop') as HTMLButtonElement;
    const isIdle = () => stop().getAttribute('aria-disabled') === 'true';
    expect(isIdle()).toBe(true);
    await speak('Sprawdź testy.');
    await push({ type: 'turnStarted', turnId: 't' } as never, answer('a', 'Wszystko działa.'));
    await settle();
    expect([$('voice-bar')?.dataset.state, stop().getAttribute('aria-label'), isIdle()]).toEqual(['speaking', 'Przestań czytać', false]);
    stop().focus();
    act(() => stop().click());
    await settle();
    expect([stop().getAttribute('aria-label'), document.activeElement === stop()]).toEqual(['Zatrzymaj', true]);
  });

  it('stops, mutes and closes at once while the engine does not answer', async () => {
    setVoice({ mode: 'free' });
    await begin();
    voice.hear.mockImplementationOnce(() => new Promise(() => undefined));
    hears(900);
    hears(900, 1300);
    await settle();
    expect([state().ear, $('voice-stop')!.getAttribute('aria-disabled')]).toEqual(['writing', 'false']);
    act(() => $('voice-stop')!.click());
    expect([state().ear, $('voice-bar')?.dataset.state, voice.forget.mock.calls.length > 0]).toEqual(['off', 'ready', true]);
    act(() => $('voice-mute')!.click());
    expect(state().isMuted).toBe(true);
    // Not even the session is there yet.
    voice.open.mockImplementationOnce(() => new Promise(() => undefined));
    act(() => $('voice-mode-button-hold')!.click());
    await pass();
    expect($('voice-bar')?.dataset.state).toBe('opening');
    act(() => $('voice-end')!.click());
    expect([$('voice-bar'), useVoice.getState().talk]).toEqual([null, null]);
  });

  it('is not drawn again for every piece of sound', async () => {
    setVoice({ mode: 'free' });
    await begin();
    loud();
    hears(300);
    const seen = vi.fn();
    const off = useTalk.subscribe(seen);
    for (let ms = 400; ms <= 3000; ms += 100) {
      loud(0.2);
      hears(ms);
    }
    off();
    expect([state().ear, seen.mock.calls.length]).toEqual(['hearing', 0]);
  });

  it('sends only what was said, and leaves what stands in the field', async () => {
    const { changeContent } = await load('agent/composerContent');
    const picture = { kind: 'image', path: 'C:\\a.png', mime: 'image/png' };
    act(() => changeContent(threadId, { text: 'half a thought', attachments: [picture] }));
    await begin();
    await speak('Zrób to.');
    expect([send.mock.calls.map(([, input]) => input), contentOf(threadId).text, contentOf(threadId).attachments]).toEqual([[{ text: 'Zrób to.', attachments: [] }], 'half a thought', [picture]]);
    // What did not go out comes behind it, in a line of its own.
    await speak('Может', true);
    expect(contentOf(threadId).text).toBe('half a thought\nМожет');
  });

  it('has its buttons in one order in every place, and all there is to set in one menu', async () => {
    setVoice({ mode: 'free' });
    await begin();
    const order = () => [...$('voice-bar')!.querySelectorAll('button')].map((b) => b.dataset.testid);
    const inChat = ['voice-mode-button-free', 'voice-mode-button-hold', 'voice-speed', 'voice-language', 'voice-mute', 'voice-stop', 'voice-options', 'voice-end'];
    expect(order()).toEqual(inChat);
    hears(900);
    words = { ok: true, text: 'Sprawdź testy.' };
    hears(900, 1300);
    await settle();
    await push(answer('a', 'Wszystko działa.'));
    expect(order()).toEqual(inChat);
    await settings(true);
    expect(order()).toEqual(['voice-chat', 'voice-language', 'voice-mute', 'voice-stop', 'voice-options', 'voice-end']);
    act(() => $('voice-options')!.click());
    const menu = document.querySelector('[role="menu"]')!;
    expect([...menu.querySelectorAll('[aria-checked="true"]')].map((row) => row.textContent)).toEqual(['Ciągle', '1x']);
    expect($('voice-options-language')?.textContent).toBe('Język mowy: Polski');
    act(() => $('voice-speed-1.25')!.click());
    act(() => $('voice-options')!.click());
    act(() => $('voice-options-language')!.click());
    expect([...document.querySelectorAll('[data-testid^="voice-language-"][aria-checked="true"]')].map((row) => row.textContent)).toEqual(['Polski']);
    act(() => $('voice-language-de')!.click());
    expect([store.getS().settings.voice, $('voice-language')?.textContent, $('voice-language')?.getAttribute('aria-label')]).toEqual([{ mode: 'free', speed: 1.25, language: 'de' }, 'DE', 'Język mowy: Deutsch']);
    // Its files, when the small model has others for it, come while the user goes on.
    expect(voice.prepare.mock.calls).toEqual([['talk']]);
    await settings(false);
  });

  it('gives the focus of the button that began to the one that speaks', async () => {
    const began = document.body.appendChild(Object.assign(document.createElement('button'), { className: 'voice-talk' }));
    began.focus();
    await begin();
    expect(document.activeElement === $('voice-hold')).toBe(true);
    began.remove();
  });

  it('speaks while it is held by the keyboard, and lets go with the focus', async () => {
    await begin();
    const hold = $('voice-hold')!;
    const key = (type: string, more: object = {}) => act(async () => { hold.dispatchEvent(new KeyboardEvent(type, { key: ' ', bubbles: true, cancelable: true, ...more })); });
    await key('keydown');
    await key('keydown', { repeat: true });
    expect([state().ear, state().turn]).toEqual(['hearing', 1]);
    await key('keyup');
    expect(state().ear).toBe('off');
    await key('keydown');
    await act(async () => { hold.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    expect([state().ear, state().turn]).toEqual(['off', 2]);
  });

  it('names everything, changes the way of speaking, and ends the conversation but not the work', async () => {
    await begin();
    let found: string[] | null = null;
    void axeViolations($('voice-bar')!).then((all) => { found = all; });
    while (found === null) {
      await new Promise((resolve) => setImmediate(resolve));
      await pass(1);
    }
    expect(found).toEqual([]);
    expect($('voice-bar')!.textContent).toContain('Space');
    choose('voice-mode-free');
    await pass();
    expect([store.getS().settings.voice, state().mode, voice.open.mock.calls.length, $('voice-hold'), $('voice-mute')?.getAttribute('aria-label')]).toEqual([{ mode: 'free' }, 'free', 2, null, 'Wycisz mikrofon']);
    act(() => $('voice-mute')!.click());
    expect([state().isMuted, $('voice-state')?.textContent]).toEqual([true, 'Mikrofon wyciszony']);
    act(() => $('voice-end')!.click());
    await pass();
    expect([$('voice-bar'), useVoice.getState().talk, voice.close.mock.calls.length, interrupt.mock.calls.length]).toEqual([null, null, 2, 0]);
  });
});
