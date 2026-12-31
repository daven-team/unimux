// @vitest-environment jsdom
// One answer read aloud: what is said, the bar with its pause and stop, and who gives way to whom.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { lineAt, linesOf, MAX_LINE, MAX_READ } from '../src/shared/spokenText';
import type { ThreadEvent } from '../src/shared/chatEvents';
import { chatWire } from '../src/renderer/src/agent/wire';
import { axeViolations, mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/files', async (original) => ({ ...await original<object>(), openLocalFile: vi.fn(), openFile: vi.fn(), showTerminalTabs: vi.fn(), leaveMainViews: vi.fn() }));
vi.mock('../src/renderer/src/terminalLinks', () => ({ confirmTerminalLink: vi.fn() }));
interface Playing { sound: object; end(): void }
const fake = vi.hoisted(() => ({ played: [] as { sound: object; end(): void }[], isHeld: false, step: (_sound: object, _seconds: number): void => {}, isReady: true, isShown: true }));
vi.mock('../src/renderer/src/agent/voice/prepare', () => ({ prepareVoice: vi.fn(async () => fake.isReady), isComposerShown: () => fake.isShown, packsOf: () => ['supertonic-3'] }));
vi.mock('../src/renderer/src/agent/voice/player', () => ({
  openPlayer: (onStep: (sound: object, seconds: number) => void) => {
    fake.step = onStep;
    return {
      add: (sound: object) => new Promise<void>((resolve) => {
        const now: Playing = { sound, end: () => { fake.played = fake.played.filter((p) => p !== now); resolve(); } };
        fake.played.push(now);
      }),
      pause: () => { fake.isHeld = true; }, resume: () => { fake.isHeld = false; },
      stop: () => { for (const { end } of [...fake.played]) end(); }, close: () => undefined,
    };
  },
}));

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let React: any; let status: any; let RowOf: any; let aloud: any; let useVoice: any; let store: any; let notes: any; let toastRows: any; let prepare: any; let parts: any; let host: any; let setComposerField: any;
let view: Mounted | null = null;
let threadId = '';
let threads = 0;
let seq = 0;
let sessions = 0;
const log: string[] = [];
const frames: (() => void)[] = [];
const heardBy: Record<string, ((...args: any[]) => void)[]> = {};
/** A second of sound, half as loud as it can be. */
const second = () => ({ ok: true, pcm: new Uint8Array(new Int16Array(1000).fill(16384).buffer), rate: 1000 });
const voice = {
  open: vi.fn(), say: vi.fn(), hush: vi.fn(async () => undefined),
  close: vi.fn(async (session: number) => { log.push(`close ${session}`); }), sample: vi.fn(async () => { log.push('sample'); return { ok: false, fault: 'cancelled' }; }),
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  Object.assign(window, { mc: new Proxy({
    platform: 'win32', voice,
    on: (channel: string, cb: () => void) => { (heardBy[channel] ??= []).push(cb); return () => { heardBy[channel] = heardBy[channel].filter((f) => f !== cb); }; },
    chat: { visible: vi.fn(), read: vi.fn(), list: async () => [] },
  } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => {})) }) });
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['pl-PL']);
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  React = await import('react');
  aloud = await load('agent/voice/readAloud');
  prepare = (await load('agent/voice/prepare')).prepareVoice;
  ({ useVoice } = await load('agent/voice/voiceState'));
  notes = await load('agent/voice/voiceTrouble');
  status = (await load('agent/voice/voiceStatus')).useVoiceStatus;
  RowOf = (await load('agent/cards/ChatRowView')).ChatRowView;
  store = await load('store');
  host = await load('agent/chatHost');
  ({ toastRows } = await load('ui/Toast'));
  ({ setComposerField } = await load('agent/composerField'));
  await (await load('agent/threadIndex')).initThreadIndex();
  await load('agent/mainHost');
  await load('agent/voice/ReadBar');
  await load('agent/voice/readMessage');
  parts = { ...await load('agent/voice/VoiceBarHost'), ...await load('agent/voice/VoiceBarPlace'), ...await load('agent/voice/VoiceNote') };
  store.update((st: any) => ({ ...st, settings: { ...st.settings, language: 'pl', appMode: 'agent' } }));
  await (await load('i18n')).loadLanguage('pl');
}, 60_000);

const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); for (const f of frames.splice(0)) f(); await vi.advanceTimersByTimeAsync(0); });
const settle = async () => { for (let i = 0; i < 10; i++) { await act(async () => { await new Promise((resolve) => setImmediate(resolve)); }); await pass(); } };
const put = async (id: string, text: string, isWhole = true) => {
  const at = Date.now();
  const event = { type: isWhole ? 'itemCompleted' : 'itemStarted', item: { id, turnId: 't', startedAt: at, endedAt: isWhole ? at : null, kind: 'agentMessage', text } } as unknown as ThreadEvent;
  chatWire().push({ seq: ++seq, threads: [{ threadId, events: [event] }] });
  await pass();
};
const said = (): string[] => voice.say.mock.calls.map(([, part]) => part.text);
const read = async (id = 'm') => { const done = aloud.readAloud(threadId, id); await settle(); return done; };
const endPart = async () => { fake.played[0]!.end(); await settle(); };
const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (id: string) => { act(() => $(id)!.click()); await settle(); };

beforeEach(async () => {
  Object.assign(fake, { played: [], isHeld: false, isReady: true, isShown: true });
  log.length = 0;
  for (const fn of Object.values(voice)) fn.mockClear();
  prepare.mockClear();
  voice.open.mockReset().mockImplementation(async () => ({ ok: true, session: ++sessions, key: null }));
  voice.say.mockReset().mockImplementation(async () => second());
  threadId = `read${++threads}`;
  act(() => { for (const fn of heardBy['chat:threads'] ?? []) fn({ upserts: [{ id: threadId, projectId: 'p', provider: 'claude', agentRef: 'builtin:claude', title: 'T', status: 'idle', createdAt: 1, updatedAt: 1 }], removed: [] }); });
  vi.mocked(window.mc.chat.read).mockResolvedValue({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false, wireSeq: 0 } });
  await chatWire().setVisible(threadId);
  setComposerField(document.body.appendChild(Object.assign(document.createElement('textarea'), { id: 'field' })), threadId);
  view = await mount(React.createElement(React.Fragment, null, React.createElement(parts.VoiceBarHost), React.createElement(parts.VoiceNote, { id: threadId })));
});
afterEach(async () => {
  await act(async () => { await aloud.stopReadAloud(); });
  act(() => { useVoice.setState({ dictation: null, talk: null }); notes.noteVoice(null); });
  await view?.unmount();
  view = null;
  document.getElementById('field')?.remove();
  setComposerField(null, threadId);
});

describe('reading an answer aloud', () => {
  it('says this message and no other, to its end, and lets go of the voice', async () => {
    await put('old', 'Stara odpowiedź.');
    await put('m', 'Zmieniłem dwa pliki. Testy przechodzą.');
    await put('new', 'Nowsza odpowiedź.');
    await read();
    expect([prepare.mock.calls, voice.open.mock.calls]).toEqual([[['read', threadId]], [['read', 'auto']]]);
    expect(aloud.readingNow()).toEqual({ threadId, itemId: 'm' });
    while (fake.played.length > 0) await endPart();
    expect(said().join(' ')).toBe('Zmieniłem dwa pliki. Testy przechodzą.');
    expect(log).toEqual([]);
    await pass(701);
    expect([aloud.readingNow(), $('read-bar'), log]).toEqual([null, null, [`close ${sessions}`]]);
  });

  it('reads all of a long one, where a conversation leaves the rest to the eye', async () => {
    const text = 'To zdanie ma około sześćdziesięciu znaków, i takie są wszystkie. '.repeat(40).trim();
    expect(text.length).toBeGreaterThan(2 * MAX_READ);
    await put('m', text);
    await read();
    while (fake.played.length > 0) await endPart();
    expect(said().join(' ')).toBe(text);
  });

  it('goes on with a message that is still written, and ends with it', async () => {
    await put('m', 'Pierwsze zdanie jest gotowe. Drugie', false);
    await read();
    expect(said()).toEqual(['Pierwsze zdanie jest gotowe.']);
    await endPart();
    await pass(2000);
    expect(aloud.readingNow()).not.toBeNull();
    await put('m', 'Pierwsze zdanie jest gotowe. Drugie też.');
    await settle();
    expect(said()).toEqual(['Pierwsze zdanie jest gotowe.', 'Drugie też.']);
    await endPart();
    await pass(701);
    expect(aloud.readingNow()).toBeNull();
  });

  it('shows what is said now, stands still and goes on, and stops', async () => {
    await put('m', 'Zmieniłem dwa pliki. Testy przechodzą.');
    await read();
    expect([$('read-line')!.textContent, $('read-bar')!.dataset.place]).toEqual(['Przygotowuję głos', 'foot']);
    const { sound } = fake.played[0]!;
    act(() => fake.step(sound, 0.1));
    expect($('read-line')!.textContent).toBe('Zmieniłem dwa pliki.');
    act(() => fake.step(sound, 0.9));
    expect($('read-line')!.textContent).toBe('Testy przechodzą.');
    // The meter follows the sound, not the microphone.
    expect((await load('agent/voice/levels')).levelsNow().levels.at(-1)).toBe(1);
    let found: string[] | null = null;
    void axeViolations($('read-bar')!).then((all) => { found = all; });
    while (found === null) { await new Promise((resolve) => setImmediate(resolve)); await pass(1); }
    expect(found).toEqual([]);
    await click('read-pause');
    expect([fake.isHeld, $('read-pause')!.getAttribute('aria-label'), $('read-line')!.textContent]).toEqual([true, 'Wznów', 'Testy przechodzą.']);
    await click('read-pause');
    expect([fake.isHeld, $('read-pause')!.getAttribute('aria-label')]).toEqual([false, 'Wstrzymaj']);
    await click('read-stop');
    expect([fake.played, $('read-bar'), log]).toEqual([[], null, [`close ${sessions}`]]);
  });

  it('stops at once while the voice is not there yet, and leaves no session behind', async () => {
    await put('m', 'Zmieniłem dwa pliki.');
    let answer: (value: object) => void = () => undefined;
    voice.open.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    void aloud.readAloud(threadId, 'm');
    await settle();
    act(() => $('read-stop')!.click());
    expect(aloud.readingNow()).toBeNull();
    answer({ ok: true, session: 77, key: null });
    await settle();
    expect([log, said()]).toEqual([['close 77'], []]);
  });

  it('gives way to another message, once its own session is closed', async () => {
    await put('m', 'Pierwsza odpowiedź.');
    await put('n', 'Druga odpowiedź.');
    await read('m');
    const before = sessions;
    let isClosed: () => void = () => undefined;
    voice.close.mockImplementationOnce(() => new Promise<undefined>((resolve) => { isClosed = () => resolve(undefined); }));
    void aloud.readAloud(threadId, 'n');
    await settle();
    expect(sessions).toBe(before);
    isClosed();
    await settle();
    expect([sessions, aloud.readingNow()?.itemId, said()]).toEqual([before + 1, 'n', ['Pierwsza odpowiedź.', 'Druga odpowiedź.']]);
  });

  it('is silent before the microphone opens, and never begins while the user speaks', async () => {
    await put('m', 'Pierwsza odpowiedź.');
    await read();
    prepare.mockImplementationOnce(async () => { log.push('prepare dictation'); return false; });
    (await load('agent/voice/dictation')).startDictation(threadId);
    await settle();
    expect(log).toEqual([`close ${sessions}`, 'prepare dictation']);
    voice.open.mockClear();
    for (const use of [{ talk: 'x' }, { dictation: 'x', talk: null }]) {
      act(() => useVoice.setState(use));
      await read();
      expect([voice.open.mock.calls, aloud.readingNow()]).toEqual([[], null]);
    }
  });

  it('says when there is nothing to read', async () => {
    await put('m', '---');
    await read();
    expect([voice.open.mock.calls, aloud.readingNow(), JSON.stringify(toastRows()).includes('W tej wiadomości nie ma nic do przeczytania.')]).toEqual([[], null, true]);
  });

  it('tells at the field what went wrong, and reads the same message once more', async () => {
    await put('m', 'Pierwsza odpowiedź.');
    voice.say.mockImplementation(async () => ({ ok: false, fault: 'damaged' }));
    await read();
    expect([aloud.readingNow(), $('voice-problem')!.textContent!.includes('Pobrany plik jest uszkodzony.')]).toEqual([null, true]);
    voice.say.mockImplementation(async () => second());
    await click('voice-retry');
    expect(aloud.readingNow()).toEqual({ threadId, itemId: 'm' });
    // The engine broke down for good.
    act(() => { for (const fn of heardBy['voice:ended'] ?? []) fn(sessions, 'engine'); });
    await settle();
    expect([aloud.readingNow(), $('voice-problem') !== null]).toEqual([null, true]);
  });

  it('stops with Esc, unless the key has a use of its own', async () => {
    await put('m', 'Pierwsza odpowiedź.');
    await read();
    const key = async (target: EventTarget, init: KeyboardEventInit = {}) => { const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init }); act(() => { target.dispatchEvent(e); }); await settle(); return aloud.readingNow() === null; };
    const terminal = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'xterm' }));
    const field = document.body.appendChild(document.createElement('input'));
    field.addEventListener('keydown', (e) => e.preventDefault(), { once: true });
    expect([await key(terminal), await key(field), await key(field, { isComposing: true }), await key(field)]).toEqual([false, false, false, true]);
    terminal.remove();
    field.remove();
  });

  it('marks the message, which can stop it too', async () => {
    await put('m', 'Pierwsza odpowiedź.');
    await put('n', 'Druga odpowiedź.');
    const model = chatWire().store(threadId).get();
    const row = (id: string) => React.createElement(RowOf, { key: id, threadId, row: { kind: 'assistant', key: id, entryIds: [id] }, entries: [model.entries.get(id)] });
    await view!.rerender(React.createElement(React.Fragment, null, row('m'), row('n')));
    await read('n');
    expect([$('chat-row-reading-m'), $('chat-row-reading-n') !== null]).toEqual([null, true]);
    $('chat-row-read-stop-n')!.focus();
    await click('chat-row-read-stop-n');
    expect([aloud.readingNow(), $('chat-row-reading-n'), document.activeElement?.id]).toEqual([null, null, 'field']);
  });

  it('says in a chat without a field what the field would say', async () => {
    await put('m', 'Pierwsza odpowiedź.');
    setComposerField(null, threadId);
    prepare.mockImplementationOnce(async () => { notes.noteVoice({ key: threadId, why: 'network', use: 'read' }); return false; });
    await read();
    expect([JSON.stringify(toastRows()).includes('Nie udało się pobrać głosu.'), notes.useVoiceNote.getState().note]).toEqual([true, null]);
  });

  it('is not offered where the window may not speak', () => {
    const before = host.chatHost();
    expect(aloud.canReadAloud()).toBe(true);
    host.setChatHost({ ...before, loadReader: undefined });
    expect(aloud.canReadAloud()).toBe(false);
    host.setChatHost(before);
    status.setState({ status: { isThere: false, packs: [] } });
    expect(aloud.canReadAloud()).toBe(false);
    status.setState({ status: null });
  });

  it('stands over its chat while that is on the screen', async () => {
    await put('m', 'Pierwsza odpowiedź.');
    (await load('agent/agentUi')).useAgentUi.setState({ visibleThreadId: threadId, draft: null });
    await view!.rerender(React.createElement(React.Fragment, null, React.createElement(parts.VoiceBarPlace, { id: threadId }), React.createElement(parts.VoiceBarHost)));
    await read();
    expect([$('read-bar')!.dataset.place, $('read-chat')]).toEqual(['chat', null]);
  });
});

describe('the lines of what is read', () => {
  it('are its sentences, a long one in parts of about the same length', () => {
    expect(linesOf('Gotowe. Zmieniłem dwa pliki.')).toEqual(['Gotowe.', 'Zmieniłem dwa pliki.']);
    const long = 'Zmieniłem nazwę funkcji w pliku, a potem sprawdziłem, czy wszystkie testy przechodzą, i to jest już wszystko.';
    const lines = linesOf(long);
    expect([lines.join(' '), lines.length]).toEqual([long, 3]);
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(MAX_LINE);
    expect(Math.min(...lines.map((line) => line.length))).toBeGreaterThan(25);
    expect(linesOf('a'.repeat(100))).toEqual(['a'.repeat(100)]);
    expect(linesOf('Kod')).toEqual(['Kod']);
  });

  it('follow the sound', () => {
    const lines = ['aaaa', 'bbbbbbbb', 'cccc'];
    expect([0, 0.24, 0.26, 0.74, 0.76, 1, 1.2].map((part) => lineAt(lines, part))).toEqual(['aaaa', 'aaaa', 'bbbbbbbb', 'bbbbbbbb', 'cccc', 'cccc', 'cccc']);
    expect(lineAt([], 0.5)).toBe('');
  });
});
