// @vitest-environment jsdom
// How full the conversation is: the ring in the composer, its card, and what the chat says of a summary.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatWire } from '../src/renderer/src/agent/wire';
import type { ContextUse, ThreadEvent } from '../src/shared/chatEvents';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (file: string) => import(/* @vite-ignore */ `${src}${file}`);
let h: any; let store: any; let ui: any; let Composer: any; let ConfirmHost: any; let NoticeRow: any; let RowThread: any;
let mounted: Mounted;
let id = '';
let count = 0;
let seq = 0;
const listeners: Record<string, (change: unknown) => void> = {};
const compact = vi.fn(); const askAside = vi.fn(); const archive = vi.fn(async () => ({ ok: true }));

const caps = { steer: true, interrupt: true, resume: true, fork: true, models: true, approvals: true, usage: true, limits: true, setMode: false };
const thread = (more: object = {}) => ({ id, agentRef: 'builtin:claude', projectId: 'p', cwd: 'C:/p', title: 'Prices', provider: 'claude', model: null, permission: 'ask', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false, ...more });
const tell = (more: object) => act(async () => { listeners['chat:threads']({ upserts: [thread(more)], removed: [] }); });
const push = (...events: ThreadEvent[]) => act(async () => {
  chatWire().push({ seq: ++seq, threads: [{ threadId: id, events }] });
  await new Promise((done) => setTimeout(done, 40));
});
const full = (context: ContextUse | null) => push({ type: 'context', context });
const answered: ThreadEvent[] = [
  { type: 'turnStarted', turnId: 't', origin: 'user' },
  { type: 'itemCompleted', item: { id: 'a', turnId: 't', kind: 'agentMessage', text: 'Yes.', startedAt: 1, endedAt: 2 } as never },
  { type: 'turnEnded', turnId: 't', status: { status: 'completed' }, durationMs: 1 },
];
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const click = (testId: string) => act(async () => { q(testId)!.click(); await new Promise((done) => setTimeout(done, 40)); });
const words = () => [...q('chat-context-card')!.querySelectorAll('strong, span:not([class]), p')].map((el) => el.textContent);
const isDisabled = (testId: string) => (q(testId) as HTMLButtonElement).disabled;

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const answers: Record<string, unknown> = {
    platform: 'win32', applyStateEdit: () => new Promise(() => undefined),
    on: (channel: string, cb: (change: unknown) => void) => { listeners[channel] = cb; return () => undefined; },
    chat: { compact, askAside, archive, visible: async () => undefined, list: async () => [], read: async (threadId: string) => ({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false, wireSeq: 0 } }) },
  };
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  h = (await import('react')).createElement;
  store = await load('store');
  ui = await load('agent/agentUi');
  ({ Composer } = await load('agent/Composer'));
  ({ ConfirmHost } = await load('ui/ConfirmDialog'));
  ({ NoticeRow } = await load('agent/cards/NoticeRow'));
  ({ RowThread } = await load('agent/cards/threadContext'));
  await load('agent/mainHost');
  await (await load('agent/threadIndex')).initThreadIndex();
  store.setUi({ mcpInfo: { running: true } });
  store.update((s: any) => ({ ...s, activeProjectId: 'p', projects: [{ id: 'p', name: 'P', path: 'C:/p', color: '#888', tabs: [], activeTabId: null, archive: [] }], settings: { ...s.settings, language: 'pl', appMode: 'agent', agentModeNoticeSeen: true } }));
}, 60000);

beforeEach(async () => {
  id = `x${++count}`;
  compact.mockReset().mockResolvedValue({ ok: true });
  await tell({});
  await act(async () => { await chatWire().setVisible(id); });
  mounted = await mount(h('div', null, h(Composer, { threadId: id, draft: null, onFirstSend: async () => id }), h(ConfirmHost)));
});
afterEach(() => mounted.unmount());

describe('the ring of the context', () => {
  it('is there only with numbers: those of the session, before them the ones that were kept', async () => {
    expect(q('chat-context')).toBeNull();
    await tell({ context: { used: 100_000, window: 200_000 } });
    expect(q('chat-context')!.getAttribute('aria-label')).toBe('Kontekst, zapełniono 50%');
    await full({ used: 15_400, window: 200_000 });
    expect(q('chat-context')!.getAttribute('aria-label')).toBe('Kontekst, zapełniono 8%');
    // The session says that it does not know any more: the kept number is an old one.
    await full(null);
    expect(q('chat-context')).toBeNull();
    await full({ used: 0, window: 0 });
    expect(q('chat-context')).toBeNull();
  });

  it('says in its card where the agent makes room by itself, only when that is known', async () => {
    await full({ used: 15_400, window: 200_000, compactAt: 167_000 });
    await click('chat-context');
    expect(words()).toEqual(['Kontekst', 'Zapełniono 8%', '15,4\u00a0tys. z 200\u00a0tys. tokenów', 'Kontekst jest kompaktowany automatycznie przy 84%.']);
    const tick = () => q('chat-context-card')!.querySelector<HTMLElement>('.ui-meter__pace');
    expect(tick()!.style.left).toBe('84%');
    expect(await axeViolations(q('chat-context-card')!)).toEqual([]);
    await full({ used: 15_400, window: 200_000 });
    expect([words().length, tick()]).toEqual([3, null]);
  });

  it('warns when it is nearly full and nobody knows of a point, and stays calm where the agent makes room itself', async () => {
    const tone = () => /ui-ring--(neutral|warning)/.exec(q('chat-context')!.innerHTML)![1];
    await full({ used: 89, window: 100 });
    expect(tone()).toBe('neutral');
    await full({ used: 90, window: 100 });
    expect(tone()).toBe('warning');
    await full({ used: 95, window: 100, compactAt: 97 });
    expect(tone()).toBe('neutral');
  });

  it('compacts by its row, not before an answer and not while the agent works', async () => {
    await full({ used: 1, window: 2 });
    await click('chat-context');
    expect([isDisabled('chat-context-compact'), isDisabled('chat-context-new')]).toEqual([true, false]);
    await push(...answered);
    expect(isDisabled('chat-context-compact')).toBe(false);
    await push({ type: 'turnStarted', turnId: 'u', origin: 'user' });
    expect(isDisabled('chat-context-compact')).toBe(true);
    await push({ type: 'turnEnded', turnId: 'u', status: { status: 'completed' }, durationMs: 1 });
    await click('chat-context-compact');
    expect([compact.mock.calls, q('chat-context-card'), document.activeElement]).toEqual([[[id]], null, q('chat-composer')]);
  });

  it('has no row for what the agent cannot do, and none at all in a group', async () => {
    await full({ used: 1, window: 2 });
    await push({ type: 'sessionReady', providerSessionId: 's', model: null, cwd: 'C:/p', capabilities: { ...caps, compact: false } as never });
    await click('chat-context');
    expect([q('chat-context-compact'), q('chat-context-new') !== null]).toEqual([null, true]);
    // A chat never becomes one of a group: this is another composer, which opens its own card.
    await tell({ channelId: 'g' });
    await click('chat-context');
    expect([q('chat-context-compact'), q('chat-context-new'), q('chat-context-card') !== null]).toEqual([null, null, true]);
    // The card itself has the focus then, and Tab leaves it too.
    expect(q('chat-context-card')!.contains(document.activeElement)).toBe(true);
    await press(document.activeElement!, 'Tab');
    expect([q('chat-context-card'), document.activeElement]).toEqual([null, q('chat-context')]);
  });

  it('offers no summary and no side question in the archive, and says why to who types the command', async () => {
    await push(...answered);
    await full({ used: 1, window: 2 });
    await tell({ archived: true });
    await click('chat-context');
    expect([q('chat-context-compact'), q('chat-context-new') !== null]).toEqual([null, true]);
    await press(document.activeElement!, 'Escape');
    const { changeContent, contentOf } = await load('agent/composerContent');
    const { toastRows } = await load('ui/Toast');
    for (const command of ['/compact', '/btw what is this?']) {
      await act(async () => changeContent(id, { text: command }));
      await press(q('chat-composer')!, 'Enter');
      expect([contentOf(id).text, toastRows().at(-1)?.text]).toEqual([command, 'Ten czat jest w archiwum. Najpierw go przywróć.']);
    }
    expect([compact.mock.calls, askAside.mock.calls]).toEqual([[], []]);
    await act(async () => changeContent(id, { text: '' }));
  });

  it('is left by Tab for the ring, and the arrows go round its rows', async () => {
    await push(...answered);
    await full({ used: 1, window: 2 });
    const at = () => (document.activeElement as HTMLElement).dataset.testid;
    const key = (name: string, init = {}) => press(document.activeElement!, name, init);
    // The card takes the focus a frame after it is there.
    const open = async () => { await click('chat-context'); await vi.waitFor(() => expect(at()).toBe('chat-context-compact')); };
    await open();
    const way = [at()];
    for (const name of ['ArrowDown', 'ArrowDown', 'ArrowUp']) { await key(name); way.push(at()); }
    expect(way).toEqual(['chat-context-compact', 'chat-context-new', 'chat-context-compact', 'chat-context-new']);
    await key('Tab');
    expect([q('chat-context-card'), at()]).toEqual([null, 'chat-context']);
    await open();
    await key('Tab', { shiftKey: true });
    expect([q('chat-context-card'), at()]).toEqual([null, 'chat-context']);
    // The focus went to the page with a row that cannot be used any more.
    await open();
    await act(async () => (document.activeElement as HTMLElement).blur());
    await press(document.body, 'Escape');
    expect([q('chat-context-card'), at()]).toEqual([null, 'chat-context']);
  });

  it('says in words why it could not begin', async () => {
    const toasts: string[] = [];
    const { toastRows } = await load('ui/Toast');
    const last = () => toastRows().at(-1)?.text;
    for (const refusal of [{ code: 'busy' }, { code: 'failed', message: 'no such session' }]) {
      compact.mockResolvedValueOnce({ ok: false, ...refusal });
      await act(async () => { await (await load('agent/context/compactChat')).compactChat(id); });
      toasts.push(last());
    }
    expect(toasts).toEqual(['Agent jest zajęty', 'Nie udało się skompaktować rozmowy: no such session']);
  });

  it('gives the focus to its first row, and back to the ring with Esc', async () => {
    await full({ used: 1, window: 2 });
    await click('chat-context');
    // The focus comes with the next picture of the page.
    await vi.waitFor(() => expect(document.activeElement).toBe(q('chat-context-new')));
    await press(document.activeElement!, 'Escape');
    expect([q('chat-context-card'), document.activeElement]).toEqual([null, q('chat-context')]);
  });

  it('asks before it starts the main chat over, not before a new thread, and leaves the text in the old one', async () => {
    await full({ used: 1, window: 2 });
    const { changeContent, contentOf } = await load('agent/composerContent');
    await act(async () => changeContent(id, { text: 'not sent' }));
    await click('chat-context');
    expect(q('chat-context-new')!.textContent).toBe('Nowy wątek');
    await click('chat-context-new');
    expect(ui.useAgentUi.getState().draft).toMatchObject({ agentRef: 'builtin:claude', projectId: 'p' });
    await act(async () => ui.openThread(id));
    await tell({ isMain: true });
    await click('chat-context');
    await click('chat-context-new');
    expect(q('dialog-confirm')!.textContent).toContain('Zacząć główny czat od nowa?');
    await click('confirm-cancel');
    expect(ui.useAgentUi.getState().draft).toBeNull();
    await click('chat-context');
    await click('chat-context-new');
    await click('confirm-ok');
    expect(ui.useAgentUi.getState().draft).toMatchObject({ agentRef: 'builtin:claude', projectId: 'p' });
    expect(archive.mock.calls).toEqual([[id, true]]);
    expect(contentOf(id).text).toBe('not sent');
  });
});

describe('what the chat says of a summary', () => {
  const row = async (key: string, params: Record<string, string> = {}, level = 'info') => {
    const one = await mount(h(RowThread.Provider, { value: id }, h(NoticeRow, { entry: { kind: 'notice', id: 'notice:1', level, key, params } })));
    const text = one.container.textContent;
    await one.unmount();
    return text;
  };
  it('has the numbers as the ring says them, the reason, and never a key', async () => {
    expect(await row('chat.compacted', { before: '167000', after: '18130' })).toBe('Skompaktowano rozmowę: 167\u00a0tys. -> 18,1\u00a0tys. tokenów');
    expect(await row('chat.compacted.plain')).toBe('Skompaktowano rozmowę.');
    expect(await row('chat.compact.nothing')).toBe('Nie ma jeszcze czego kompaktować.');
    expect(await row('chat.compact.failed', { reason: 'too short' }, 'warning')).toContain('Nie udało się skompaktować rozmowy: too short');
    expect(await row('chat.compact.failed', { reason: 'Agent jest zajęty' }, 'warning')).toContain('Nie udało się skompaktować rozmowy: Agent jest zajęty');
  });
});
