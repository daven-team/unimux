// @vitest-environment jsdom
// The sign-in, install, agent question, conversation search and changelog dialogs, the help card, the language screen and the
// start and fallback screens on the design system (1.3.0): their hooks, keyboard, focus and layers.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: (_, name) => () => (name === 'readScreen' ? null : { cols: 80, rows: 24 }) }),
}));

// Computed paths keep tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
const load = (file: string) => import(/* @vite-ignore */ `${base}${file}`);
const hit = (id: string, title: string) => ({
  cli: 'claude', id, cwd: 'C:/p', title, titleMarks: [], startedAt: 1, updatedAt: 1, file: `${id}.jsonl`, messages: 1, hits: 1,
  snippets: [{ role: 'user', index: 0, text: 'the palette', marks: [[4, 11]], before: false, after: false }],
});
const mc = {
  startLogin: vi.fn(), cancelLogin: vi.fn(), makeMainAccount: vi.fn(), installOptions: vi.fn(), startInstall: vi.fn(), cancelInstall: vi.fn(),
  getChangelog: vi.fn(), answerConfirm: vi.fn(async () => true), search: vi.fn(), openExternal: vi.fn(),
  searchProject: vi.fn(), replaceInProject: vi.fn(),
};
const handlers = new Map<string, Set<(payload: unknown) => void>>();
const emit = (channel: string, payload: unknown) => act(async () => { for (const fn of handlers.get(channel) ?? []) fn(payload); });
let h: any; let store: any; let mcp: any;
let Modals: any; let McpAppDialog: any; let LanguageSetup: any; let GridView: any; let boundary: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  const answers: Record<string, unknown> = {
    ...mc, platform: 'win32', getUsage: async () => ({ providers: [] }), installCurrent: async () => null,
    on: (channel: string, fn: (payload: unknown) => void) => {
      if (!handlers.has(channel)) handlers.set(channel, new Set());
      handlers.get(channel)!.add(fn);
      return () => handlers.get(channel)!.delete(fn);
    },
    applyStateEdit: async (edit: { id: string }) => ({ revision: 1, editId: edit.id }), loadSnapshot: () => new Promise(() => undefined),
    conversations: { search: mc.search, transcript: async () => ({ ok: true, capped: false, messages: [{ role: 'user', text: 'the palette', ts: 1, cut: false }] }) },
    mcpApp: { answerConfirm: mc.answerConfirm, answerSecret: async () => true },
  };
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
  h = (await import('react')).createElement;
  store = await load('store');
  mcp = await load('mcpDialogs');
  ({ Modals } = await load('components/Modals'));
  ({ McpAppDialog } = await load('components/McpAppDialog'));
  ({ LanguageSetup } = await load('components/LanguageSetup'));
  ({ GridView } = await load('components/GridView'));
  boundary = await load('components/ErrorBoundary');
  store.useStore.setState((st: any) => ({ s: { ...st.s, settings: { ...st.s.settings, language: 'pl' } } }));
}, 60000);

beforeEach(() => {
  for (const fn of Object.values(mc)) fn.mockClear();
  mc.startLogin.mockResolvedValue({ ok: true, sessionId: 's1', ptyId: 'login:s1' });
  mc.installOptions.mockResolvedValue({ cli: 'claude', options: [{ method: 'native', command: 'irm x' }, { method: 'npm', command: 'npm i -g y' }] });
  mc.startInstall.mockResolvedValue({ ok: true, sessionId: 'i1', ptyId: 'install:i1' });
  mc.getChangelog.mockResolvedValue({ entries: [{ version: '1.2.9', date: '2026-12-10', notes: '### Added\n- **Bold** `code`' }], stale: false });
  mc.search.mockResolvedValue({ hits: [hit('a', 'First'), hit('b', 'Second')], total: 2, conversations: 2, projects: [], indexing: null, tookMs: 3 });
});

afterEach(async () => {
  await act(async () => { store.setUi({ dialog: null, modal: null, install: null }); });
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = '';
});

const tid = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
const click = (el: Element | null) => act(async () => { (el as HTMLElement).click(); });
const show = async (element: unknown) => { mounted = await mount(element as never); };
const open = async (state: Record<string, unknown>) => {
  mounted ??= await mount(h(Modals));
  await act(async () => { store.setUi(state); });
};
const isDialog = (id: string) => [tid(id)!.getAttribute('role'), tid(id)!.getAttribute('aria-modal')];

describe('the sign-in dialog', () => {
  const signIn = (provider = 'claude') => open({ modal: { kind: 'auth', provider, target: { type: 'main' } } });

  it('opens on the dialog itself, follows the sign-in and closes on Esc', async () => {
    await signIn();
    // An Enter still held from the button that opened it must not press Cancel.
    expect([isDialog('dialog-auth'), document.activeElement === tid('dialog-auth')]).toEqual([['dialog', 'true'], true]);
    for (const part of ['title', 'close', 'foot', 'cancel']) expect(tid(`dialog-auth-${part}`), part).not.toBeNull();
    expect([tid('auth-terminal'), tid('dialog-auth-status')!.dataset.state]).toEqual([null, 'wait']);
    expect(await axeViolations(tid('dialog-auth')!)).toEqual([]);
    await emit('auth:state', { sessionId: 's1', status: 'mismatch', email: 'a@x', expected: 'b@x' });
    expect([tid('dialog-auth-status')!.dataset.state, tid('dialog-auth-status')!.textContent]).toEqual(['bad', 'Zalogowano jako a@x, a ta karta należy do b@x. Nic nie zmieniono.']);
    expect(tid('dialog-auth-add-new')).not.toBeNull();
    await press(document.activeElement!, 'Escape');
    expect([store.getUi().modal, mc.cancelLogin.mock.calls]).toEqual([null, [['s1']]]);
  });

  it('a missing CLI shows no terminal and offers the install', async () => {
    mc.startLogin.mockResolvedValue({ ok: false, error: 'cliMissing' });
    await signIn('codex');
    expect([tid('auth-terminal'), tid('command-details')]).toEqual([null, null]);
    await click(tid('dialog-auth-install'));
    expect([store.getUi().modal, store.getUi().install?.cli]).toEqual([null, 'codex']);
  });
});

describe('the install dialog', () => {
  it('chooses a method, runs it, and only a confirmed stop ends a running install', async () => {
    await open({ install: { cli: 'claude', locked: false } });
    expect([isDialog('dialog-install'), document.activeElement === tid('dialog-install')]).toEqual([['dialog', 'true'], true]);
    const radios = all('[data-testid="dialog-install"] input[type="radio"]') as HTMLInputElement[];
    expect(radios.map((r) => r.checked)).toEqual([true, false]);
    expect(await axeViolations(tid('dialog-install')!)).toEqual([]);
    await click(tid('dialog-install-install'));
    expect(mc.startInstall).toHaveBeenCalledWith({ cli: 'claude', method: 'native' });
    expect([tid('auth-terminal'), store.getUi().install.locked]).toEqual([null, true]);
    await press(tid('dialog-install')!, 'Escape');
    expect([!!tid('dialog-install'), store.getUi().dialog]).toEqual([true, null]);
    // The X stays and asks, like the stop button; a refusal lets the install run on.
    await click(tid('dialog-install-close'));
    expect(tid('dialog-confirm')).not.toBeNull();
    await click(tid('confirm-cancel'));
    expect([!!tid('dialog-install'), mc.cancelInstall.mock.calls.length]).toEqual([true, 0]);
    await click(tid('dialog-install-stop'));
    expect(tid('dialog-confirm')).not.toBeNull();
    await click(document.querySelector('[data-value="stop"]'));
    expect([mc.cancelInstall.mock.calls[0], store.getUi().install]).toEqual([['i1'], null]);
  });

  it('names the reason of a failed install and closes on Esc again', async () => {
    await open({ install: { cli: 'claude', locked: false } });
    await click(tid('dialog-install-install'));
    await emit('install:state', { sessionId: 'i1', status: 'failed', reason: 'network' });
    expect(tid('dialog-install')!.querySelector('[role="alert"]')!.textContent).toContain('Instalacja nie powiodła się');
    expect([!!tid('dialog-install-retry'), !!tid('dialog-install-choose-another')]).toEqual([true, true]);
    await press(tid('dialog-install')!, 'Escape');
    expect(store.getUi().install).toBeNull();
  });
});

describe('the question of an agent', () => {
  const ask = (id: string) => act(async () => mcp.receiveDialog('confirm', { id, cell: 'gone', cellName: 'Builder', actionKey: 'usunąć folder projektów {target} (projekty zostają)', target: 'web' }));

  it('opens on Deny, goes on with the next one and gives the keyboard back', async () => {
    const outside = document.body.appendChild(document.createElement('button'));
    outside.focus();
    await show(h(McpAppDialog));
    await ask('q1');
    await ask('q2');
    expect([isDialog('dialog-mcp-app'), document.activeElement === tid('dialog-mcp-app-deny')]).toEqual([['dialog', 'true'], true]);
    expect(tid('dialog-mcp-app')!.textContent).toContain('Builder');
    expect(await axeViolations(tid('dialog-mcp-app')!)).toEqual([]);
    await press(document.activeElement!, 'Escape');
    expect([mc.answerConfirm.mock.calls, document.activeElement === tid('dialog-mcp-app-deny')]).toEqual([[['q1', false]], true]);
    // The second click of two is no answer to the question that came up under the first.
    await click(tid('dialog-mcp-app-allow'));
    expect(mc.answerConfirm.mock.calls).toHaveLength(1);
    const now = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now + 600);
    await click(tid('dialog-mcp-app-allow'));
    clock.mockRestore();
    expect([mc.answerConfirm.mock.calls[1], tid('dialog-mcp-app'), document.activeElement === outside]).toEqual([['q2', true], null, true]);
  });

  it('has the buttons of the question where they are not the usual ones', async () => {
    await show(h(McpAppDialog));
    await act(async () => mcp.receiveDialog('confirm', { id: 'p', cell: 'c', cellName: 'Dev', actionKey: 'Wznowić automatyzacje?', target: '', buttons: { allow: 'Wznów', deny: 'Nie teraz' } }));
    expect([tid('dialog-mcp-app-deny')!.textContent, tid('dialog-mcp-app-allow')!.textContent, document.activeElement === tid('dialog-mcp-app-deny')]).toEqual(['Nie teraz', 'Wznów', true]);
    await press(document.activeElement!, 'Escape');
    expect(mc.answerConfirm.mock.calls).toEqual([['p', false]]);
  });

  it('is the top layer over an open dialog', async () => {
    await show(h('div', null, h(Modals), h(McpAppDialog)));
    await act(async () => { store.setUi({ modal: { kind: 'changelog' } }); });
    await ask('q3');
    await press(document.activeElement!, 'Escape');
    expect([mc.answerConfirm.mock.calls, tid('dialog-mcp-app'), !!tid('dialog-changelog')]).toEqual([[['q3', false]], null, true]);
  });
});

describe('the conversation search', () => {
  it('keeps the focus in the query while the arrows move the selection, and Esc closes it with a query typed in', async () => {
    await open({ modal: { kind: 'conversations' } });
    await vi.waitFor(() => expect(all('[role="option"]')).toHaveLength(2));
    const query = tid('conv-query') as HTMLInputElement;
    expect([isDialog('dialog-conversation-search'), document.activeElement === query]).toEqual([['dialog', 'true'], true]);
    await vi.waitFor(() => expect(tid('conv-msg')).not.toBeNull());
    expect(await axeViolations(tid('dialog-conversation-search')!)).toEqual([]);
    const selected = () => all('[role="option"][aria-selected="true"]').map((o) => o.dataset.testid);
    expect(selected()).toEqual(['conv-search-result-0']);
    await press(query, 'ArrowDown');
    expect([selected(), query.getAttribute('aria-activedescendant'), document.activeElement === query]).toEqual([['conv-search-result-1'], tid('conv-search-result-1')!.id, true]);
    await typeInto(query, 'palette');
    await press(query, 'Escape');
    expect(store.getUi().modal).toBeNull();
  });

  it('leaves Settings under it for a conversation that is taken up, not for one that cannot be', async () => {
    const { resumeConversation } = await load('conversationSearch');
    const before = store.getS().projects;
    const cell = { id: 'c', profileId: 'claude', session: { cli: 'claude', id: 'here' } };
    const tab = { id: 't', name: 'T', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, cells: [cell] };
    store.useStore.setState((st: any) => ({ s: { ...st.s, projects: [{ id: 'p', name: 'P', path: 'C:/p', color: '#888', archive: [], activeTabId: 't', tabs: [tab] }] } }));
    store.setUi({ settingsActive: true });
    await act(async () => { await resumeConversation({ ...hit('gone', 'Gone'), cwd: '' }, 'newCell'); });
    expect(store.getUi().settingsActive).toBe(true);
    await act(async () => { await resumeConversation({ ...hit('here', 'Here') }, 'newCell'); });
    expect(store.getUi().settingsActive).toBe(false);
    store.useStore.setState((st: any) => ({ s: { ...st.s, projects: before } }));
  });
});

describe('the conversation search and its answers', () => {
  const answers: { answer: (total: number) => Promise<void>; fail: () => Promise<void> }[] = [];
  const status = () => tid('conv-status')!.textContent;
  const choose = async (label: string, value: string) => { await click(document.querySelector(`[aria-label="${label}"]`)); await click(tid(`select-option-${value}`)); };
  beforeEach(async () => {
    answers.length = 0;
    await open({ modal: { kind: 'conversations' } });
    await vi.waitFor(() => expect(status()).toBe('Rozmowy: 2 z 2'));
    mc.search.mockImplementation(() => new Promise((resolve, reject) => {
      answers.push({
        answer: (total) => act(async () => resolve({ hits: total ? [hit('a', 'First')] : [], total, conversations: 2, projects: [], indexing: null, tookMs: 3 })),
        fail: () => act(async () => reject(new Error('no index'))),
      });
    }));
  });
  const asked = (count: number) => vi.waitFor(() => expect(answers).toHaveLength(count));

  it('a new period does not stand over the count of the old one, while typing says nothing new before the answer', async () => {
    await typeInto(tid('conv-query') as HTMLInputElement, 'pal');
    expect(status()).toBe('Rozmowy: 2 z 2');
    await asked(1);
    await answers[0].answer(1);
    expect(status()).toBe('Rozmowy: 1 z 2');
    await choose('Okres', '7d');
    expect([status(), all('[role="option"].conv-hit').length]).toEqual(['Wczytywanie\u2026', 1]);
    // The days of the period are counted from now: a letter typed later is no other period.
    await asked(2);
    await answers[1].answer(0);
    expect([status(), tid('conv-search')!.textContent]).toEqual(['Rozmowy: 0 z 2', expect.stringContaining('Żadna rozmowa nie pasuje do zapytania.')]);
    await typeInto(tid('conv-query') as HTMLInputElement, 'pale');
    expect(status()).toBe('Rozmowy: 0 z 2');
    await choose('Okres', '30d');
    expect([status(), tid('conv-search')!.textContent]).toEqual(['Wczytywanie\u2026', expect.not.stringContaining('Żadna rozmowa')]);
  });
  it('nothing acts on the conversations of the filters before', async () => {
    const query = tid('conv-query') as HTMLInputElement;
    const body = tid('conv-search')!;
    const isHidden = () => [body.hasAttribute('inert'), body.hasAttribute('data-waiting'), query.getAttribute('aria-expanded'), query.hasAttribute('aria-activedescendant')];
    expect(isHidden()).toEqual([false, false, 'true', true]);
    await choose('Okres', '7d');
    expect(isHidden()).toEqual([true, true, 'false', false]);
    // A conversation that was resumed closes the search.
    await press(query, 'Enter');
    await press(query, 'Enter', { ctrlKey: true });
    await act(async () => { tid('conv-search-result-0')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    await click(tid('conv-resume'));
    expect(store.getUi().modal).toEqual({ kind: 'conversations' });
    await asked(1);
    await answers[0].answer(1);
    expect(isHidden()).toEqual([false, false, 'true', true]);
    // The words are another matter: their old results stay in sight while one types.
    await typeInto(query, 'pal');
    expect(isHidden()).toEqual([false, false, 'true', true]);
    const css = readFileSync('src/renderer/src/components/conversationSearch.css', 'utf8');
    expect(css).toContain('.conv-body[data-waiting] > * > * { visibility: hidden; }');
  });
  it('a search that broke off says so, without the results of another one', async () => {
    await choose('Okres', '7d');
    await asked(1);
    await answers[0].fail();
    expect([status(), all('.conv-hit').length]).toEqual(['Wyszukiwanie nie powiodło się: no index', 0]);
    expect(tid('conv-search')!.textContent).not.toMatch(/Żadna rozmowa|Nie znaleziono/);
  });
});

describe('find and replace', () => {
  const match = (line: number) => ({ line, column: 1, text: 'foobar', preview: 'foobar', matchStart: 0, matchLength: 6 });
  const three = { ok: true, matches: 3, scanned: 2, skipped: 1, truncated: false, files: [{ path: 'a.ts', matches: [match(1), match(2)] }, { path: 'b.ts', matches: [match(1)] }] };
  const none = { ...three, matches: 0, files: [], skipped: 0 };
  const answers: ((result: unknown) => Promise<void>)[] = [];
  const asked = (count: number) => vi.waitFor(() => expect(answers).toHaveLength(count));
  const buttons = () => ['find-replace-all', 'find-file-replace', 'find-match-replace'].map((id) => tid(id) as HTMLButtonElement);
  const state = () => [tid('find-status')!.textContent, buttons()[0].textContent, ...buttons().map((b) => b.disabled)];
  const found = ['Znaleziono 3 w 2 plikach \u00b7 Pominięto 1 plików (binarne lub duże).', 'Zamień wszystko (3)', false, false, false];
  const searching = ['Wyszukiwanie\u2026', 'Zamień wszystko', true, true, true];
  beforeEach(async () => {
    answers.length = 0;
    mc.searchProject.mockImplementation(() => new Promise((resolve) => { answers.push((result) => act(async () => resolve(result))); }));
    mc.replaceInProject.mockResolvedValue({ ok: true, replaced: 1, files: [{ path: 'a.ts', replaced: 1 }] });
    await act(async () => store.useStore.setState((st: any) => ({ s: { ...st.s, projects: [{ id: 'p', name: 'web', path: 'C:/p', color: '#888', tabs: [], archive: [], activeTabId: null }] } })));
    await open({ modal: { kind: 'search', projectId: 'p' } });
    await typeInto(tid('find-query') as HTMLInputElement, 'foobar');
    await asked(1);
    await answers[0](three);
    expect(state()).toEqual(found);
  });
  afterEach(async () => {
    await typeInto(tid('find-query') as HTMLInputElement, '');
    await act(async () => store.useStore.setState((st: any) => ({ s: { ...st.s, projects: [] } })));
  });
  const pressAll = async () => { for (const b of buttons()) await click(b); };

  it('replaces nothing by the count of other words or filters', async () => {
    await typeInto(tid('find-query') as HTMLInputElement, 'o');
    expect(state()).toEqual(searching);
    await pressAll();
    await asked(2);
    expect(state()).toEqual(searching);
    await pressAll();
    expect([mc.replaceInProject.mock.calls, tid('dialog-confirm')]).toEqual([[], null]);
    await answers[1](three);
    expect(state()).toEqual(found);
    await click(tid('find-toggle-case'));
    expect(state()).toEqual(searching);
    await asked(3);
    await answers[2](none);
    expect(tid('find-status')!.textContent).toBe('Brak wyników');
    // The window remembers it for the next time.
    await click(tid('find-toggle-case'));
  });
  it('replaces with the options the shown result was found with', async () => {
    await click(buttons()[0]);
    expect(tid('dialog-confirm')!.textContent).toContain('Zamienić 3 wystąpień w 2 plikach?');
    await click(document.querySelector('[data-value="replace"]'));
    expect(mc.replaceInProject.mock.calls).toEqual([['p', { options: expect.objectContaining({ query: 'foobar', caseSensitive: false }), replacement: '', scope: { kind: 'all' } }]]);
  });
  it('waits for the new search after a replace, so the same count is never replaced twice', async () => {
    await click(buttons()[1]);
    expect(mc.replaceInProject.mock.calls.map(([, request]) => request.scope)).toEqual([{ kind: 'file', path: 'a.ts' }]);
    expect(state()).toEqual(searching);
    await pressAll();
    expect(mc.replaceInProject).toHaveBeenCalledTimes(1);
    await asked(2);
    await answers[1](none);
    expect(tid('find-status')!.textContent).toBe('Brak wyników');
  });
});

describe("what's new", () => {
  it('shows the notes and loads them again', async () => {
    await open({ modal: { kind: 'changelog' } });
    await vi.waitFor(() => expect(tid('dialog-changelog')!.textContent).toContain('v1.2.9'));
    expect([tid('dialog-changelog')!.querySelector('strong')!.textContent, isDialog('dialog-changelog')]).toEqual(['Bold', ['dialog', 'true']]);
    expect(await axeViolations(tid('dialog-changelog')!)).toEqual([]);
    await vi.waitFor(() => expect((tid('dialog-changelog-refresh') as HTMLButtonElement).disabled).toBe(false));
    await click(tid('dialog-changelog-refresh'));
    expect(mc.getChangelog.mock.calls).toEqual([[false], [true]]);
    await click(tid('dialog-changelog-open-github'));
    expect(mc.openExternal).toHaveBeenCalled();
  });

  it('says when the list could not be loaded', async () => {
    mc.getChangelog.mockResolvedValue({ entries: [], stale: false, error: 'offline' });
    await open({ modal: { kind: 'changelog' } });
    await vi.waitFor(() => expect(tid('dialog-changelog')!.querySelector('[role="alert"]')?.textContent).toContain('Nie udało się pobrać listy zmian.'));
  });
});

describe('the first and the last screens', () => {
  it('the language screen starts on the language', async () => {
    await show(h(LanguageSetup));
    expect([!!tid('language-setup'), document.activeElement?.id]).toEqual([true, 'setup-language']);
    expect(await axeViolations(tid('language-setup')!)).toEqual([]);
  });

  it('the start screen without a project offers one', async () => {
    store.useStore.setState((st: any) => ({ s: { ...st.s, projects: [], activeProjectId: null } }));
    await show(h(GridView));
    expect(tid('start-screen')!.querySelector('button')!.textContent).toBe('Otwórz folder');
    expect(await axeViolations(tid('start-screen')!)).toEqual([]);
  });

  it('the window that failed to draw offers a reload', async () => {
    const retry = vi.fn();
    await show(h(boundary.WindowFallback, { message: 'Broken', retry }));
    expect([tid('window-fallback')!.getAttribute('role'), tid('window-fallback')!.textContent]).toEqual(['alert', 'BrokenSpróbuj ponownieWczytaj okno ponownie']);
    await click(tid('window-fallback')!.querySelector('button'));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
