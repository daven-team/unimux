// @vitest-environment jsdom
// A side question in the right panel: what is asked and answered there, and that it is forgotten only after a question.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (file: string) => import(/* @vite-ignore */ `${src}${file}`);
let h: any; let store: any; let right: any; let RightPanel: any; let ConfirmHost: any; let openAside: any; let aside: any;
let mounted: Mounted;
let id = '';
let count = 0;
const askAside = vi.fn(); const stopAside = vi.fn(); const closeAside = vi.fn();
/** Answers the question under way. */
let settle: (result: object) => void;

const wait = (ms = 40) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const run = async (change: () => unknown) => { await act(async () => { await change(); }); await wait(); };
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const click = (testId: string) => run(() => q(testId)!.click());
const field = () => q('chat-aside-field') as HTMLTextAreaElement;
const answer = (result: object) => run(() => settle(result));
const bubbles = () => [...document.querySelectorAll('.chat-user__text')].map((el) => el.textContent);
const answers = () => [...document.querySelectorAll('.chat-markdown')].map((el) => el.textContent!.trim());

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  for (const name of ['ResizeObserver', 'IntersectionObserver']) vi.stubGlobal(name, class { observe() {} unobserve() {} disconnect() {} });
  const chat = { askAside, stopAside, closeAside };
  const answersOf: Record<string, unknown> = { platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), chat };
  vi.stubGlobal('mc', new Proxy(answersOf, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  h = (await import('react')).createElement;
  store = await load('store');
  right = await load('shell/rightPanelStore');
  ({ RightPanel } = await load('shell/RightPanel'));
  ({ ConfirmHost } = await load('ui/ConfirmDialog'));
  await load('agent/mainHost');
  await load('agent/aside/AsidePanel');
  ({ openAside } = await load('agent/aside/openAside'));
  aside = await load('agent/aside/asideStore');
  store.setUi({ mcpInfo: { running: true } });
  store.update((s: any) => ({ ...s, activeProjectId: 'p', projects: [{ id: 'p', name: 'P', path: 'C:/p', color: '#888', tabs: [], activeTabId: null, archive: [] }], settings: { ...s.settings, language: 'pl', appMode: 'agent' } }));
}, 60000);

beforeEach(async () => {
  id = `s${++count}`;
  askAside.mockReset().mockImplementation(() => new Promise((done) => { settle = done; }));
  for (const f of [stopAside, closeAside]) f.mockReset().mockResolvedValue({ ok: true });
  right.useRightPanel.setState({ tab: null, details: {}, hidden: null, available: 1400 });
  right.setChatOpen(true, id);
  mounted = await mount(h('div', null, h(RightPanel), h(ConfirmHost)));
});
afterEach(() => mounted.unmount());

describe('a side question', () => {
  it('opens with the focus in its field and asks with Enter; the answer stands under the question', async () => {
    await run(() => openAside(id));
    expect([q('right-panel-title')!.textContent, document.activeElement === field(), askAside.mock.calls]).toEqual(['Pytanie poboczne', true, []]);
    await typeInto(field(), ' what is this? ');
    await press(field(), 'Enter', { shiftKey: true });
    expect(askAside).not.toHaveBeenCalled();
    await press(field(), 'Enter');
    await wait();
    expect([askAside.mock.calls, bubbles(), field().value, q('chat-aside-wait') !== null]).toEqual([[[id, 'what is this?']], ['what is this?'], '', true]);
    expect(await axeViolations(q('right-panel')!)).toEqual([]);
    await answer({ ok: true, answer: 'A **file**.' });
    expect([answers(), q('chat-aside-wait'), q('chat-aside-send') !== null]).toEqual([['A file.'], null, true]);
    expect(await axeViolations(q('right-panel')!)).toEqual([]);
  });

  it('asks at once what came with the command, and keeps a second question in the field meanwhile', async () => {
    await run(() => openAside(id, 'first'));
    expect(askAside.mock.calls).toEqual([[id, 'first']]);
    await run(() => openAside(id, 'second'));
    expect([askAside.mock.calls.length, bubbles(), field().value]).toEqual([1, ['first'], 'second']);
    // One at a time: Enter waits as the button does.
    await press(field(), 'Enter');
    expect([askAside.mock.calls.length, field().value]).toEqual([1, 'second']);
    await answer({ ok: true, answer: 'one' });
    await press(field(), 'Enter');
    await wait();
    expect([askAside.mock.calls.length, bubbles(), field().value]).toEqual([2, ['first', 'second'], '']);
  });

  it('stops the answer, and says so', async () => {
    await run(() => openAside(id, 'first'));
    await click('chat-aside-stop');
    expect(stopAside.mock.calls).toEqual([[id]]);
    await answer({ ok: false, code: 'refused' });
    expect([q('chat-aside')!.textContent!.includes('Zatrzymano'), q('chat-aside-problem'), document.activeElement === field()]).toEqual([true, null, true]);
  });

  it('says why there is no answer, and asks again', async () => {
    await run(() => openAside(id, 'first'));
    await answer({ ok: false, code: 'refused', message: 'no side questions' });
    expect(q('chat-aside-problem')!.textContent).toContain('Nie udało się odpowiedzieć na to pytanie.');
    await click('chat-aside-again');
    expect([askAside.mock.calls.length, bubbles(), q('chat-aside-problem')]).toEqual([2, ['first'], null]);
    // One that tells more than that says it itself.
    await answer({ ok: false, code: 'capReached' });
    expect(q('chat-aside-problem')!.textContent).toContain('Osiągnięto limit aktywnych sesji');
  });

  it('closes at once while nothing would be lost', async () => {
    await run(() => openAside(id));
    await click('right-panel-close');
    expect([q('right-panel'), q('dialog-confirm'), closeAside.mock.calls]).toEqual([null, null, [[id]]]);
  });

  it('asks before it forgets an answer or a typed text', async () => {
    await run(() => openAside(id, 'first'));
    await answer({ ok: true, answer: 'one' });
    await press(field(), 'Escape');
    await wait();
    expect(q('dialog-confirm')!.textContent).toContain('Odpowiedzi stąd nie zostaną zapisane.');
    await click('confirm-cancel');
    expect([answers(), closeAside.mock.calls]).toEqual([['one'], []]);
    await click('right-panel-close');
    await click('confirm-ok');
    expect([q('right-panel'), closeAside.mock.calls, aside.asideOf(id).pairs]).toEqual([null, [[id]], []]);
    // Opened again it begins anew.
    await run(() => openAside(id));
    expect(bubbles()).toEqual([]);
    await typeInto(field(), 'a text');
    await click('right-panel-close');
    expect(q('dialog-confirm')!.textContent).toContain('Wpisany tekst zniknie.');
    await click('confirm-ok');
    expect(q('right-panel')).toBeNull();
  });

  it('drops an answer that comes after it was closed, and asks anew only once the old one is forgotten', async () => {
    let forget: (result: object) => void = () => undefined;
    closeAside.mockImplementation(() => new Promise((done) => { forget = done; }));
    await run(() => openAside(id, 'first'));
    const late = settle;
    await click('right-panel-close');
    await run(() => openAside(id, 'second'));
    expect(askAside.mock.calls).toEqual([[id, 'first']]);
    await run(() => forget({ ok: true }));
    expect(askAside.mock.calls).toEqual([[id, 'first'], [id, 'second']]);
    await run(() => late({ ok: true, answer: 'too late' }));
    expect([bubbles(), answers()]).toEqual([['second'], []]);
  });

  it('belongs to its chat: another chat does not show it, and it is there again after the way back', async () => {
    await run(() => openAside(id, 'first'));
    await run(() => right.setChatOpen(true, 'other'));
    expect(q('chat-aside')).toBeNull();
    await answer({ ok: true, answer: 'one' });
    await run(() => right.setChatOpen(true, id));
    expect([bubbles(), answers(), closeAside.mock.calls]).toEqual([['first'], ['one'], []]);
  });

  it('sends no question that is too long, and says so', async () => {
    await run(() => openAside(id, 'x'.repeat(8001)));
    expect([askAside.mock.calls.length, field().value.length, (q('chat-aside-send') as HTMLButtonElement).disabled]).toEqual([0, 8001, true]);
    expect(q('chat-aside')!.querySelector('[role="alert"]')!.textContent).toMatch(/^Pytanie może mieć najwyżej 8.?000 znaków\.$/);
  });
});
