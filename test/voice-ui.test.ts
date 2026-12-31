// @vitest-environment jsdom
// What the user sees of the voice: its buttons in the composer, the line of the first download, what went wrong, and Settings.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VoicePack, VoiceSettings } from '../src/shared/voice';
import { axeViolations, mount, type Mounted } from './helpers/dom';

const dictation = vi.hoisted(() => ({ startDictation: vi.fn(), finishDictation: vi.fn(async () => {}), cancelDictation: vi.fn() }));
vi.mock('../src/renderer/src/agent/voice/dictation', () => dictation);
const sound = vi.hoisted(() => ({ list: vi.fn(async () => [{ id: 'a', label: 'Desk' }, { id: 'b', label: 'Headset' }]), stop: vi.fn(), open: vi.fn(), play: vi.fn(async () => {}) }));
vi.mock('../src/renderer/src/agent/voice/mic', () => ({ MicError: class extends Error { constructor(readonly why: string) { super(why); } }, listMicrophones: sound.list, openStream: sound.open }));
vi.mock('../src/renderer/src/agent/voice/player', () => ({ openPlayer: () => ({ add: sound.play, close() {} }) }));

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let react: any; let store: any; let voice: any; let status: any; let trouble: any; let line: any; let threads: any; let host: any; let features: any;
let parts: Record<string, any>; let view: Mounted | null = null;
const api = {
  status: vi.fn(async () => ({ isThere: true, packs: [] })), fetch: vi.fn(async () => ({ ok: true })), cancelFetch: vi.fn(async () => {}), remove: vi.fn(async () => ({ ok: true })),
  open: vi.fn(async () => ({ ok: true, session: 1, key: null })), close: vi.fn(async () => {}), sample: vi.fn(), openMicrophoneSettings: vi.fn(async () => {}),
};
const openExternal = vi.fn();
const startTalk = vi.fn();
const endTalk = vi.fn();
const openAttention = vi.fn(async () => {});
/** Longer than the two clicks of a double one. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 520));

beforeAll(async () => {
  Object.assign(window, { mc: new Proxy({ platform: 'win32', on: () => () => {}, voice: api, desk: { openAttention }, openExternal, applyStateEdit: () => new Promise(() => {}), features: async () => ({ voice: true }), chat: { list: async () => [] } } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => {})) }) });
  Element.prototype.scrollIntoView = () => {};
  react = await import('react');
  store = await load('store');
  voice = (await load('agent/voice/voiceState')).useVoice;
  status = (await load('agent/voice/voiceStatus')).useVoiceStatus;
  trouble = await load('agent/voice/voiceTrouble');
  line = await load('agent/voice/dictationState');
  threads = await load('agent/threadIndex');
  host = await load('agent/chatHost');
  features = await load('features');
  await load('agent/mainHost');
  await features.loadFeatures();
  // What it is told at the start is not what these tests show.
  (await load('agent/voice/voiceStatus')).watchVoiceStatus();
  parts = {
    ...await load('agent/voice/VoiceButtons'), ...await load('agent/voice/VoiceNote'), ...await load('agent/voice/DictationBar'), ...await load('settings/sections/VoiceSection'), ...await load('ui/ConfirmDialog'), ...await load('ui/ContextMenu'),
  };
}, 60_000);
beforeEach(() => {
  for (const f of [...Object.values(api), ...Object.values(dictation), openExternal, startTalk, endTalk, openAttention, sound.play, sound.stop]) f.mockClear();
  api.sample.mockReset().mockResolvedValue({ ok: true, pcm: new Uint8Array(2), rate: 24000 });
  sound.open.mockReset().mockImplementation(async () => ({ getTracks: () => [{ stop: sound.stop }] }));
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'pl', voice: undefined } }));
  voice.setState({ dictation: null, talk: null, loading: null });
  status.setState({ status: { isThere: true, packs: packs() } });
  trouble.noteVoice(null);
  host.setChatHost({ ...host.chatHost(), startTalk, endTalk });
});
afterEach(async () => { await view?.unmount(); view = null; });

const SIZES = { 'quick-pl': 31813763, 'quick-en': 33400935, 'parakeet-ultra': 671607441, 'parakeet-redux': 388415778, 'supertonic-3': 145295768 };
const packs = (now: Partial<Record<keyof typeof SIZES, Partial<VoicePack>>> = {}): VoicePack[] =>
  (Object.keys(SIZES) as (keyof typeof SIZES)[]).map((id) => ({ id, bytes: SIZES[id], done: 0, state: 'absent', ...now[id] }));
const have = (now: Parameters<typeof packs>[0]) => act(async () => status.setState({ status: { isThere: true, packs: packs(now) } }));
const q = <T extends HTMLElement = HTMLButtonElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
const text = (id: string) => q(id)?.textContent?.replaceAll('\u00a0', ' ') ?? null;
const click = (id: string) => act(async () => q(id).click());
const settings = (): VoiceSettings => store.getS().settings.voice ?? {};
const show = async (name: string, props: object = {}) => { view = await mount(react.createElement(react.Fragment, null, react.createElement(parts[name], props), react.createElement(parts.ConfirmHost), react.createElement(parts.ContextMenuHost))); };

describe('the buttons', () => {
  it('begin a conversation or dictation in this chat', async () => {
    await show('VoiceButtons', { id: 't', isEmpty: true });
    expect(await axeViolations(view!.container)).toEqual([]);
    await click('voice-talk');
    await click('voice-dictate');
    expect([startTalk.mock.calls, dictation.startDictation.mock.calls]).toEqual([[['t']], [['t']]]);
    await view!.rerender(react.createElement(parts.VoiceButtons, { id: 't', isEmpty: false }));
    expect([q('voice-talk').disabled, q('voice-dictate').disabled]).toEqual([true, false]);
  });

  it('end the conversation of this chat, but not with the second of two clicks that began it', async () => {
    await show('VoiceButtons', { id: 't', isEmpty: true });
    await pause();
    await click('voice-talk');
    await act(async () => voice.setState({ talk: 't' }));
    expect(['aria-label', 'aria-pressed'].map((name) => q('voice-talk').getAttribute(name))).toEqual(['Zakończ rozmowę', 'true']);
    await click('voice-talk');
    expect(endTalk).not.toHaveBeenCalled();
    await pause();
    await view!.rerender(react.createElement(parts.VoiceButtons, { id: 't', isEmpty: false }));
    await click('voice-talk');
    expect([startTalk.mock.calls.length, endTalk.mock.calls.length, q('voice-dictate').disabled]).toEqual([1, 1, true]);
  });

  it('put in what was dictated with the button of the microphone', async () => {
    const mic = async () => { await show('VoiceButtons', { id: 't', isEmpty: true }); return q('voice-dictate'); };
    const before = await mic();
    before.focus();
    await pause();
    line.useDictation.setState({ phase: 'recording' });
    await act(async () => voice.setState({ dictation: 't' }));
    expect([q('voice-insert') === before, document.activeElement === before, q('voice-insert').getAttribute('aria-label'), q('voice-talk').disabled]).toEqual([true, true, 'Wstaw tekst', true]);
    await click('voice-insert');
    expect(dictation.finishDictation.mock.calls).toEqual([['t', 'write']]);
    await act(async () => line.useDictation.setState({ phase: 'writing' }));
    expect(q('voice-insert').disabled).toBe(true);
  });

  it('keep their places in every state, and what comes stands before them', async () => {
    const props = (isEmpty: boolean) => ({ id: 't', isEmpty, children: react.createElement('i', { 'data-testid': 'ring' }) });
    const order = () => [...view!.container.querySelectorAll('[data-testid]')].map((el) => el.getAttribute('data-testid'));
    await show('VoiceButtons', props(true));
    const ring = q('ring');
    const three = ['ring', 'voice-talk', 'voice-dictate'];
    expect(order()).toEqual(three);
    await view!.rerender(react.createElement(react.Fragment, null, react.createElement(parts.VoiceButtons, props(false)), react.createElement(parts.ConfirmHost)));
    expect([order(), q('ring') === ring]).toEqual([three, true]);
    for (const talk of ['t', 'other']) {
      await act(async () => voice.setState({ talk }));
      expect(order()).toEqual(three);
    }
    await act(async () => voice.setState({ talk: null, loading: { key: 't', use: 'dictation' } }));
    await have({ 'parakeet-ultra': { state: 'loading', done: 1 } });
    expect([order().slice(-3), order()[0]]).toEqual([three, 'voice-load']);
  });

  it('have no conversation in a group, and no dictation while one runs', async () => {
    threads.noteThread({ id: 'g', channelId: 'c', status: 'idle' });
    await show('VoiceButtons', { id: 'g', isEmpty: true });
    expect([q('voice-talk'), q('voice-dictate').disabled]).toEqual([null, false]);
    await act(async () => voice.setState({ talk: 'x' }));
    await view!.rerender(react.createElement(parts.VoiceButtons, { id: 't', isEmpty: true }));
    expect([q('voice-talk').disabled, q('voice-dictate').disabled, q('voice-dictate').getAttribute('aria-label')]).toEqual([true, true, 'Najpierw zakończ rozmowę głosową.']);
  });

  it('wait beside the download, which can be cancelled', async () => {
    voice.setState({ loading: { key: 't', use: 'dictation' } });
    await have({ 'parakeet-ultra': { state: 'loading', done: 210_400_000 } });
    await show('VoiceButtons', { id: 't', isEmpty: true });
    expect(text('voice-load')).toContain('Pobieram głos: 210 z 672 MB');
    const said = () => q('voice-load').querySelector('[role=status]')!.textContent!.replaceAll('\u00a0', ' ');
    expect(said()).toBe('Pobieram głos: 210 z 672 MB');
    await have({ 'parakeet-ultra': { state: 'loading', done: 300e6 } });
    // A screen reader is not told every step.
    expect([text('voice-load')!.includes('300 z 672 MB'), said()]).toEqual([true, 'Pobieram głos: 210 z 672 MB']);
    expect([q('voice-talk').disabled, q('voice-dictate').disabled]).toEqual([true, true]);
    expect(await axeViolations(view!.container)).toEqual([]);
    await have({ 'parakeet-ultra': { state: 'checking', done: 671607441 } });
    expect(text('voice-load')).toContain('Sprawdzam pliki');
    await have({ 'parakeet-ultra': { state: 'ready', done: 671607441 } });
    expect(text('voice-load')).toContain('Przygotowuję głos');
    await have({ 'parakeet-ultra': { state: 'loading', done: 1 } });
    await click('voice-load-cancel');
    expect([api.cancelFetch.mock.calls, voice.getState().loading]).toEqual([[['parakeet-ultra']], null]);
    expect(q('voice-dictate').disabled).toBe(false);
  });

  it('say one number for the two models of a conversation', async () => {
    voice.setState({ loading: { key: 't', use: 'talk' } });
    await have({ 'parakeet-ultra': { state: 'loading', done: 100e6 }, 'supertonic-3': { state: 'waiting', done: 20e6 }, 'parakeet-redux': { state: 'loading', done: 5e6 } });
    await show('VoiceButtons', { id: 't', isEmpty: true });
    expect(text('voice-load')).toContain('120 z 817 MB');
  });

  it('show no line for models that are only read from the disk', async () => {
    vi.useFakeTimers();
    voice.setState({ loading: { key: 't', use: 'dictation' } });
    await have({ 'parakeet-ultra': { state: 'ready' } });
    await show('VoiceButtons', { id: 't', isEmpty: true });
    expect([q('voice-load'), q('voice-dictate').disabled]).toEqual([null, true]);
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(text('voice-load')).toContain('Przygotowuję głos');
    vi.useRealTimers();
  });
});

describe('the line of dictation', () => {
  it('shows how loud and how long it is and in which language, and drops it', async () => {
    line.useDictation.setState({ phase: 'recording', levels: Array(24).fill(0.5), seconds: 67, secondsLeft: null });
    await show('DictationBar', { id: 't' });
    expect([document.querySelectorAll('.voice-wave rect').length, document.querySelector('.voice-dictation__time')!.textContent, q('voice-dictation').querySelector('[role=status]')!.textContent]).toEqual([24, '1:07', 'Słucham']);
    expect(await axeViolations(view!.container)).toEqual([]);
    expect([...view!.container.querySelectorAll('button')].map((b) => b.dataset.testid)).toEqual(['voice-language', 'voice-cancel']);
    await click('voice-cancel');
    expect(dictation.cancelDictation.mock.calls).toEqual([['t']]);
  });
});

describe('the language the user speaks', () => {
  const now = () => [q('voice-language').textContent, q('voice-language').getAttribute('aria-label')];

  it('stands in two letters where one speaks, and changes there', async () => {
    await act(async () => status.setState({ status: { isThere: true, packs: packs(), languages: ['uk', 'pl-PL'] } }));
    await show('DictationBar', { id: 't' });
    expect(now()).toEqual(['PL', 'Język mowy: Polski']);
    await click('voice-language');
    expect([...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].map((row) => row.textContent)).toEqual(['Automatycznie', 'English', 'Polski', 'Deutsch', 'Español', 'Français', 'Português']);
    await click('voice-language-auto');
    expect([settings(), now()]).toEqual([{ language: 'auto' }, ['Auto', 'Język mowy: Automatycznie']]);
  });

  it('opens its row in the main window from the small chat, which writes no settings', async () => {
    const before = host.chatHost();
    host.setChatHost({ ...before, isSmall: true });
    await show('DictationBar', { id: 't' });
    await click('voice-language');
    host.setChatHost(before);
    expect([openAttention.mock.calls, document.querySelector('[role="menu"]'), settings()]).toEqual([[[{ kind: 'settings', row: 'voice-language' }]], null, {}]);
    (await load('openNotice')).openNotice({ kind: 'settings', row: 'voice-language' });
    expect(store.getUi()).toMatchObject({ settingsActive: true, settingsSection: { section: 'voice', row: 'voice-language' } });
  });

  it('is the first row of the section', async () => {
    await act(async () => status.setState({ status: { isThere: true, packs: packs(), languages: ['pl-PL'] } }));
    await show('VoiceSection');
    const row = () => view!.container.querySelector('.setting-row')!.textContent;
    expect(row()).toContain('Język mowyW tym języku unimux słucha.');
    await click('settings-voice-language');
    await click('select-option-auto');
    expect([settings(), row()!.includes('Rozpoznaje język sam.')]).toEqual([{ language: 'auto' }, true]);
  });
});

describe('the line under the field', () => {
  const says = async (note: object) => { await act(async () => trouble.noteVoice({ key: 't', ...note })); };

  it('says of the first download that nothing leaves the computer, in the chat that asked', async () => {
    voice.setState({ loading: { key: 't', use: 'dictation' } });
    await have({ 'parakeet-ultra': { state: 'loading', done: 210e6 } });
    await show('VoiceNote', { id: 't' });
    // The words are for a narrow composer, which has no room for them (voiceApp.css).
    const words = () => document.querySelector('.voice-first__words')?.textContent!.replaceAll('\u00a0', ' ');
    expect(words()).toBe('Pobieram głos: 210 z 672 MB');
    await have({ 'parakeet-ultra': { state: 'checking', done: 672e6 } });
    expect(words()).toBe('Sprawdzam pliki');
    expect(q('voice-hint').querySelector('[role=status]')!.textContent).toBe('Głos działa na tym komputerze. Nagrania nigdzie nie trafiają.');
    await view!.rerender(react.createElement(parts.VoiceNote, { id: 'other' }));
    expect(q('voice-hint')).toBeNull();
  });

  it('names what went wrong and the way on', async () => {
    await show('VoiceNote', { id: 't' });
    await says({ why: 'disk', bytes: 671607441 });
    expect(text('voice-problem')).toContain('Głos potrzebuje 672 MB.');
    await says({ why: 'damaged' });
    expect(text('voice-retry')).toBe('Pobierz jeszcze raz');
    await click('voice-retry');
    await says({ why: 'network', use: 'talk' });
    await click('voice-retry');
    expect([dictation.startDictation.mock.calls, startTalk.mock.calls]).toEqual([[['t']], [['t']]]);
    await says({ why: 'micDenied' });
    await click('voice-settings');
    expect(api.openMicrophoneSettings).toHaveBeenCalledTimes(1);
    await says({ why: 'noEngine' });
    expect([q('voice-retry'), text('voice-problem')]).toEqual([null, 'Tej wersji unimuxa brakuje części, która obsługuje głos.']);
    await says({ why: 'doubtful' });
    expect([text('voice-hint'), q('voice-problem')]).toEqual(['Nie mam pewności, czy dobrze słyszę. Tekst jest w polu czatu.', null]);
    await says({ why: 'micSilent', name: 'Desk' });
    expect(text('voice-hint')).toBe('Z mikrofonu „Desk” nic nie słychać. Sprawdź, czy nie jest wyciszony.');
  });

  it('counts the last seconds', async () => {
    voice.setState({ dictation: 't' });
    line.useDictation.setState({ secondsLeft: 12 });
    await show('VoiceNote', { id: 't' });
    expect(text('voice-hint')).toBe('Nagranie zatrzyma się za 12 s');
    line.useDictation.setState({ secondsLeft: null });
  });
});

describe('Settings > Głos', () => {
  it('shows each model with what it costs and what can be done with it', async () => {
    status.setState({ status: { isThere: true, packs: packs({ 'parakeet-ultra': { state: 'ready', done: 671607441 }, 'supertonic-3': { state: 'loading', done: 45e6 } }) } });
    await show('VoiceSection');
    expect(await axeViolations(view!.container)).toEqual([]);
    expect(text('voice-model-parakeet-ultra')).toContain('Na dysku 672 MB.');
    expect(text('voice-model-parakeet-ultra')).toContain('Gotowy');
    expect(text('voice-model-supertonic-3')).toContain('30%');
    await click('voice-stop-supertonic-3');
    // The middle model is only there for who has it.
    expect(q('voice-model-parakeet-redux')).toBeNull();
    await have({ 'parakeet-redux': { done: 5 } });
    await click('voice-fetch-parakeet-redux');
    expect([api.cancelFetch.mock.calls, api.fetch.mock.calls]).toEqual([[['supertonic-3']], [['parakeet-redux']]]);
    await click('voice-licence-supertonic-3');
    expect(openExternal.mock.calls[0][0]).toContain('Supertone/supertonic-3');
  });

  it('offers the two best voices first, and says how much is still to come', async () => {
    status.setState({ status: { isThere: true, packs: packs({ 'supertonic-3': { fault: 'disk', done: 45_295_768 } }) } });
    await show('VoiceSection');
    const speakers = [...document.querySelectorAll('.voice-speaker')].map((row) => [row.querySelector('.voice-name')!.textContent, row.querySelector('input')!.checked]);
    expect(speakers).toEqual([['Kobiecy 1Zalecany', true], ['Męski 1Zalecany', false], ['Kobiecy 2', false], ['Męski 2', false]]);
    expect(text('voice-model-supertonic-3')).toContain('Głos potrzebuje 100 MB.');
  });

  it('downloads nothing for a choice', async () => {
    await show('VoiceSection');
    await click('voice-hear-quick');
    await click('voice-speaker-m2');
    expect([settings(), api.fetch.mock.calls]).toEqual([{ hearModel: 'quick', speaker: 'm2' }, []]);
  });

  it('chooses the small model for Polish by itself, with the files of the language, and leaves the choice of the user', async () => {
    const chosen = () => [...document.querySelectorAll<HTMLInputElement>('input[name="voice-hear-model"]')].map((one) => one.checked);
    const speaks = (language: string, more = {}) => act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, voice: { language, ...more } } })));
    await show('VoiceSection');
    await speaks('pl');
    expect([chosen(), text('voice-model-quick')!.includes('Na dysku 32 MB.')]).toEqual([[true, false], true]);
    await speaks('en');
    expect([chosen(), text('voice-model-quick')!.includes('Na dysku 33 MB.')]).toEqual([[false, true], true]);
    await speaks('pl', { hearModel: 'parakeet-ultra' });
    expect(chosen()).toEqual([false, true]);
  });

  it('asks before it removes a model', async () => {
    status.setState({ status: { isThere: true, packs: packs({ 'parakeet-ultra': { state: 'ready' } }) } });
    await show('VoiceSection');
    await click('voice-remove-parakeet-ultra');
    expect(document.body.textContent).toContain('Usunąć z dysku Parakeet TDT 0.6B Ultra?');
    await click('confirm-cancel');
    expect(api.remove).not.toHaveBeenCalled();
    await click('voice-remove-parakeet-ultra');
    await click('confirm-ok');
    expect(api.remove.mock.calls).toEqual([['parakeet-ultra']]);
  });

  it('says why a download failed', async () => {
    status.setState({ status: { isThere: true, packs: packs({ 'parakeet-ultra': { fault: 'damaged' } }) } });
    await show('VoiceSection');
    expect([text('voice-fetch-parakeet-ultra'), text('voice-model-parakeet-ultra')!.includes('Pobrany plik jest uszkodzony.')]).toEqual(['Pobierz jeszcze raz', true]);
    await have({ 'parakeet-ultra': { fault: 'network' } });
    expect([text('voice-fetch-parakeet-ultra'), text('voice-model-parakeet-ultra')!.includes('Sprawdź internet')]).toEqual(['Spróbuj ponownie', true]);
  });

  it('loads a voice before it plays it', async () => {
    api.sample.mockResolvedValueOnce({ ok: false, fault: 'missing' });
    await show('VoiceSection');
    await click('voice-sample-f2');
    expect([api.fetch.mock.calls, api.sample.mock.calls, sound.play.mock.calls.length]).toEqual([[['supertonic-3']], [['f2'], ['f2']], 1]);
  });

  it('has the key only for holding, and the silence only for speaking on', async () => {
    await show('VoiceSection');
    expect([Boolean(q('settings-talk-key')), Boolean(q('settings-pause'))]).toEqual([true, false]);
    await act(async () => ([...q('settings-talk-mode').querySelectorAll('button')].at(-1) as HTMLElement).click());
    expect([settings().mode, Boolean(q('settings-talk-key')), Boolean(q('settings-pause')), text('settings-pause')]).toEqual(['free', false, true, '0,8 s1,2 s2 s']);
  });

  it('reads the microphones when the user opens the list, and closes the microphone at once', async () => {
    await show('VoiceSection');
    expect(api.open).not.toHaveBeenCalled();
    await click('settings-microphone');
    await vi.waitFor(() => expect(q('select-popup')).not.toBeNull());
    expect([...q('select-popup').querySelectorAll('[role=option]')].map((o) => o.textContent)).toEqual(['Systemowy', 'Desk', 'Headset']);
    expect([api.open.mock.calls, sound.stop.mock.calls.length, api.close.mock.calls]).toEqual([[['microphones', 'auto']], 1, [[1]]]);
    await click('select-option-b');
    expect(settings().microphone).toEqual({ id: 'b', label: 'Headset' });
  });

  it('says why there is no list', async () => {
    const { MicError } = await load('agent/voice/mic');
    sound.open.mockRejectedValue(new MicError('micDenied'));
    await show('VoiceSection');
    await click('settings-microphone');
    await vi.waitFor(() => expect(q('voice-mic-settings')).not.toBeNull());
    expect(view!.container.textContent).toContain('Windows nie pozwala używać mikrofonu.');
  });

  it('is one sentence in a build without the program that hears', async () => {
    status.setState({ status: { isThere: false, packs: packs() } });
    await show('VoiceSection');
    expect([text('voice-missing'), q('voice-model-parakeet-ultra')]).toEqual(['Tej wersji unimuxa brakuje części, która obsługuje głos.', null]);
  });
});
