// @vitest-environment jsdom
import { act } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupProviders, STATUS_LABEL_KEYS, withProviderChoices, type ProviderView } from '../src/shared/providers';
import { BUILTIN_PROVIDER_IDS } from '../src/shared/providers.gen';
import { defaultState, setProviderEnabled, updateSettings } from '../src/shared/state';
import { axeViolations, mount, typeInto } from './helpers/dom';

const v = (id: string, enabled: boolean, status: ProviderView['status'], displayName = id): ProviderView =>
  ({ id, displayName, status, enabled, signedIn: null, agentReady: false, installMethods: [], runningSessions: 0 });

const list = vi.fn<() => Promise<ProviderView[]>>();
const onDisk = vi.fn<() => Promise<string[]>>();
const update = vi.fn<(id: string) => Promise<object>>();
const models = vi.fn<(id: string) => Promise<object>>();
const getUsage = vi.fn<() => Promise<object>>();
const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
const emit = (channel: string, arg: unknown = {}) => act(async () => { for (const cb of handlers.get(channel) ?? []) cb(arg); });

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let icons: any; let context: any; let page: any; let accounts: any; let ui: any; let store: any; let registry: any; let h: any;
beforeAll(async () => {
  vi.stubGlobal('mc', {
    platform: 'win32',
    providers: { list, onDisk, update, latest: async () => ({}), secretNames: async () => [] },
    chat: { models },
    getUsage,
    installCurrent: async () => null,
    applyStateEdit: () => new Promise(() => undefined),
    on: (channel: string, cb: (...args: unknown[]) => void) => {
      if (!handlers.has(channel)) handlers.set(channel, new Set());
      handlers.get(channel)!.add(cb);
      return () => handlers.get(channel)!.delete(cb);
    },
  });
  // jsdom has no layout, so no scrollIntoView (the open Select calls it).
  Element.prototype.scrollIntoView ??= () => undefined;
  icons = await import(/* @vite-ignore */ `${base}components/ProviderIcons`);
  page = await import(/* @vite-ignore */ `${base}providers/ProvidersSection`);
  store = await import(/* @vite-ignore */ `${base}store`);
  context = (await import(/* @vite-ignore */ `${base}components/SettingRow`)).SettingsSectionContext;
  accounts = await import(/* @vite-ignore */ `${base}components/AccountsSettings`);
  ui = await import(/* @vite-ignore */ `${base}ui`);
  registry = await import(/* @vite-ignore */ `${base}settings/registry`);
  h = (await import('react')).createElement;
});

describe('providers page model', () => {
  it('keeps those in use apart from those to add, the ones on this disk first, and searches only the latter', () => {
    const views = [v('claude', true, 'connected', 'Claude Code'), v('qwen', false, 'disabled', 'Qwen Code'), v('gemini', false, 'disabled', 'Gemini'), v('custom-x', false, 'disabled', 'Mine'), v('kimi', true, 'notInstalled', 'Kimi')];
    const ids = ({ inUse, toAdd }: ReturnType<typeof groupProviders>) => [inUse.map((x) => x.id), toAdd.map((x) => x.id)];
    expect(ids(groupProviders(views))).toEqual([['claude', 'kimi'], ['custom-x', 'qwen', 'gemini']]);
    expect(ids(groupProviders(views, ['gemini', 'claude']))).toEqual([['claude', 'kimi'], ['gemini', 'custom-x', 'qwen']]);
    expect(ids(groupProviders(views, [], ' QWEN '))).toEqual([['claude', 'kimi'], ['qwen']]);
  });
  it('has a label for every status and an icon for every builtin', () => {
    expect(Object.keys(STATUS_LABEL_KEYS)).toHaveLength(8);
    expect([...icons.PROVIDER_ICON_IDS].sort()).toEqual([...BUILTIN_PROVIDER_IDS].sort());
  });
  it('shows a choice that was just made before the next list arrives', () => {
    const views = [v('claude', true, 'connected'), v('gemini', false, 'disabled'), v('kimi', true, 'notInstalled')];
    const shown = withProviderChoices(views, { claude: { enabled: false }, gemini: { enabled: true }, kimi: { enabled: true } });
    expect(shown.map((x) => [x.enabled, x.status])).toEqual([[false, 'disabled'], [true, 'connecting'], [true, 'notInstalled']]);
    expect(withProviderChoices(views, undefined)).toEqual(views);
  });
});

describe('providers page', () => {
  const find = (root: Element, id: string) => root.querySelector(`[data-testid="${id}"]`) as HTMLElement;
  const ids = (root: Element, group: string) => [...root.querySelectorAll(`[data-settings-row="providers.${group}"] [data-testid^="provider-row-"]`)].map((r) => r.getAttribute('data-testid')!.slice('provider-row-'.length));
  const settings = () => store.getS().settings;
  const VIEWS: ProviderView[] = [
    { ...v('claude', true, 'connected', 'Claude Code'), signedIn: true, version: '2.1.0', runningSessions: 2 },
    v('codex', true, 'signInNeeded', 'Codex'),
    v('gemini', false, 'disabled', 'Gemini'),
  ];

  /** The section as Settings draws it. */
  const show = () => mount(h(context.Provider, { value: 'providers' }, h(page.default)));
  const row = (root: Element, id: string) => find(root, `provider-row-${id}`);
  const buttons = (root: Element, id: string) => [...row(root, id).querySelectorAll('button')].map((b) => b.dataset.testid).filter((t) => t !== `provider-open-${id}`);

  beforeEach(() => {
    handlers.clear();
    list.mockReset().mockResolvedValue(VIEWS);
    onDisk.mockReset().mockResolvedValue([]);
    update.mockReset().mockResolvedValue({ ok: false, error: 'running' });
    models.mockReset().mockResolvedValue({ source: 'live', models: [] });
    getUsage.mockReset().mockResolvedValue({ providers: [] });
    ui.clearToasts();
    store.useStore.setState({ s: updateSettings(defaultState('win32'), { language: 'pl' }) });
    store.setUi({ install: null, modal: null });
  });

  it('a row says what is to be done and has one button for it, and is quiet while all is well', async () => {
    getUsage.mockResolvedValue({ providers: [
      { accountId: 'a', provider: 'claude', status: 'ok', email: 'main@example.com', active: true, windows: [], fetchedAt: 0, source: 'api' },
      { accountId: 'b', provider: 'claude', status: 'ok', email: 'second@example.com', managed: true, windows: [], fetchedAt: 0, source: 'api' },
    ] });
    list.mockResolvedValue([
      VIEWS[0], VIEWS[1],
      { ...v('opencode', true, 'updateAvailable', 'OpenCode'), version: '2.6.7', latest: '2.6.9', newer: true, updatable: true, runningSessions: 1 },
      v('kimi', true, 'notInstalled', 'Kimi'), { ...v('grok', true, 'connected', 'Grok'), version: '0.1.0' }, v('gemini', false, 'disabled', 'Gemini'),
    ]);
    const { container, unmount } = await show();
    expect([ids(container, 'connected'), ids(container, 'others')]).toEqual([['claude', 'codex', 'opencode', 'kimi', 'grok'], ['gemini']]);
    expect(['claude', 'codex', 'opencode', 'kimi', 'grok'].map((id) => [row(container, id).textContent, buttons(container, id)])).toEqual([
      ['Claude Codemain@example.com', []],
      ['CodexWymaga logowaniaZaloguj się', ['provider-signin-codex']],
      ['OpenCode2.6.7 do 2.6.9Aktualizuj', ['provider-update-opencode']],
      ['KimiNie znaleziono programuZainstaluj', ['provider-install-kimi']],
      ['Grok', []],
    ]);
    expect(container.querySelectorAll('[role="switch"]')).toHaveLength(0);
    // One update waits: its own button is enough.
    expect(find(container, 'provider-update-all')).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    await act(async () => find(container, 'provider-signin-codex').click());
    expect(store.getUi().modal).toEqual({ kind: 'auth', provider: 'codex', target: { type: 'main' } });
    await act(async () => store.setUi({ modal: null }));
    // The sessions hold the program: it is said here, the page of the provider stays closed.
    await act(async () => find(container, 'provider-update-opencode').click());
    expect(ui.toastRows().map((t: { text: string }) => t.text)).toEqual(['Zatrzymaj działające sesje OpenCode (1), aby zaktualizować.']);
    await act(async () => find(container, 'provider-install-kimi').click());
    expect(store.getUi().install).toMatchObject({ cli: 'kimi' });
    await unmount();
    // The lists of the models and the sign-ins are followed for the whole window.
    expect(['cli:changed', 'providers:versions', 'providers:updateSkipped', 'install:state', 'state:changed'].filter((channel) => handlers.get(channel)?.size)).toEqual([]);
  });

  it('a program that is on this disk comes first with "Użyj", which puts it in use and keeps the keyboard at it', async () => {
    list.mockResolvedValue([VIEWS[0], v('grok', false, 'disabled', 'Grok'), VIEWS[2]]);
    onDisk.mockResolvedValue(['claude', 'gemini']);
    const { container, unmount } = await show();
    expect(ids(container, 'others')).toEqual(['gemini', 'grok']);
    expect([buttons(container, 'gemini'), buttons(container, 'grok')]).toEqual([['provider-use-gemini'], []]);
    expect(settings().providers).toBeUndefined();
    await act(async () => find(container, 'provider-use-gemini').click());
    expect(settings().providers.gemini.enabled).toBe(true);
    expect(store.getS().profiles.some((p: { cli: string }) => p.cli === 'gemini')).toBe(true);
    expect([ids(container, 'connected'), ids(container, 'others')]).toEqual([['claude', 'gemini'], ['grok']]);
    expect(document.activeElement).toBe(find(container, 'provider-open-gemini'));
    await unmount();
  });

  it('works also when nobody can look at the disk', async () => {
    onDisk.mockRejectedValue(new Error('unknown channel'));
    const { container, unmount } = await show();
    expect([ids(container, 'others'), buttons(container, 'gemini')]).toEqual([['gemini'], []]);
    await unmount();
  });

  it('the keyboard finds the row after a sign-in that took its button away', async () => {
    const { container, unmount } = await show();
    await act(async () => { find(container, 'provider-signin-codex').focus(); find(container, 'provider-signin-codex').click(); });
    list.mockResolvedValue([VIEWS[0], { ...v('codex', true, 'connected', 'Codex'), signedIn: true }, VIEWS[2]]);
    await emit('auth:state', { sessionId: 's', status: 'success' });
    await act(async () => store.setUi({ modal: null }));
    expect(find(container, 'provider-signin-codex')).toBeNull();
    expect(document.activeElement).toBe(find(container, 'provider-open-codex'));
    await unmount();
  });

  it('reads the list again on its events, after a saved choice, and ignores an older answer', async () => {
    const { container, unmount } = await show();
    expect(list).toHaveBeenCalledTimes(1);
    for (const channel of ['cli:changed', 'providers:versions', 'providers:signin']) await emit(channel);
    expect(list).toHaveBeenCalledTimes(4);
    await emit('state:changed');
    expect(list).toHaveBeenCalledTimes(4);
    let answerOld: (views: ProviderView[]) => void = () => undefined;
    list.mockReturnValueOnce(new Promise((resolve) => { answerOld = resolve; }));
    await act(async () => store.update((s: any) => setProviderEnabled(s, 'gemini', true)));
    expect(list).toHaveBeenCalledTimes(5);
    list.mockResolvedValue([...VIEWS.slice(0, 2), { ...v('gemini', true, 'connected', 'Gemini'), signedIn: true }]);
    await emit('state:changed');
    await emit('state:changed');
    expect(list).toHaveBeenCalledTimes(6);
    await act(async () => answerOld(VIEWS));
    expect(find(container, 'provider-row-gemini').textContent).toBe('Gemini');
    await unmount();
  });

  it('follows a finished sign-in also while the limits are off and send nothing', async () => {
    const { container, unmount } = await show();
    const codex = () => find(container, 'provider-row-codex').textContent;
    expect(codex()).toContain('Wymaga logowania');
    const read = list.mock.calls.length;
    list.mockResolvedValue([VIEWS[0], { ...v('codex', true, 'connected', 'Codex'), signedIn: true }, VIEWS[2]]);
    for (const status of ['waiting', 'failed']) await emit('auth:state', { sessionId: 's', status });
    expect(list).toHaveBeenCalledTimes(read);
    await emit('auth:state', { sessionId: 's', status: 'success' });
    expect(codex()).toBe('Codex');
    await unmount();
  });

  it('follows a sign-in and a sign-out of an account, not every new reading of its limits', async () => {
    const { container, unmount } = await show();
    const codex = () => find(container, 'provider-row-codex').textContent;
    const usage = (status: string, usedPercent = 1) => emit('usage:state', { providers: [{ accountId: 'a', provider: 'codex', status, windows: [{ id: '5h', usedPercent, resetsAt: 0 }] }] });
    await usage('signedOut');
    expect(codex()).toContain('Wymaga logowania');
    const read = list.mock.calls.length;
    list.mockResolvedValue([VIEWS[0], { ...v('codex', true, 'connected', 'Codex'), signedIn: true }, VIEWS[2]]);
    await usage('ok');
    expect(codex()).toBe('Codex');
    await usage('ok', 50);
    await usage('stale', 50);
    expect(list).toHaveBeenCalledTimes(read + 1);
    list.mockResolvedValue(VIEWS);
    await usage('signedOut');
    expect(codex()).toContain('Wymaga logowania');
    await unmount();
  });

  it('shows the loading, empty, no match and failed states', async () => {
    let answer: (views: ProviderView[]) => void = () => undefined;
    list.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const { container, unmount } = await show();
    expect(container.querySelector('.ui-skeleton')).not.toBeNull();
    const more = ['qwen', 'kimi', 'grok', 'pi'].map((id) => v(id, false, 'disabled'));
    await act(async () => answer([VIEWS[2], ...more]));
    expect(container.querySelector('.ui-skeleton')).toBeNull();
    expect(container.textContent).toContain('Nie ma tu jeszcze żadnego dostawcy');
    // Nothing a new chat could start with.
    expect(find(container, 'provider-default-model')).toBeNull();
    const search = container.querySelector('input[role="searchbox"]') as HTMLInputElement;
    await typeInto(search, 'gem');
    expect(ids(container, 'others')).toEqual(['gemini']);
    await typeInto(search, 'zzz');
    expect(container.textContent).toContain('Brak wyników dla „zzz”');
    await unmount();
    list.mockRejectedValueOnce(new Error('closed'));
    const failed = await show();
    expect(failed.container.textContent).toContain('Nie udało się wczytać dostawców.');
    await act(async () => (failed.container.querySelector('.ui-empty-state button') as HTMLElement).click());
    expect(ids(failed.container, 'connected')).toEqual(['claude', 'codex']);
    await failed.unmount();
  });

  it('new agents and chats: one choice writes the provider, its model and its effort', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    list.mockResolvedValue([{ ...VIEWS[0], agentReady: true }, { ...v('codex', true, 'connected', 'Codex'), signedIn: true, version: '1.0.0', agentReady: true }, VIEWS[2]]);
    models.mockImplementation(async (id) => ({ source: 'live', models: id === 'codex' ? [{ id: 'gpt-6', label: 'GPT-6', efforts: ['low', 'high'], defaultEffort: 'low' }] : [{ id: 'opus', label: 'Opus' }] }));
    // The setting of the field that did nothing stays as it is.
    store.update((s: any) => updateSettings(s, { defaultModel: 'old' }));
    const { container, unmount } = await show();
    const line = find(container, 'settings-row-providers.default');
    expect(line.textContent).toContain('Nowi agenci i czatyClaude Code');
    const pick = async (id: string) => act(async () => (document.querySelector(`[data-testid="${id}"]`) as HTMLElement).click());
    await act(async () => find(container, 'provider-default-model').click());
    // Only those in use are offered.
    expect([...document.querySelectorAll('[data-provider]')].map((tab) => tab.getAttribute('data-provider'))).toEqual(['claude', 'codex']);
    await pick('model-provider-codex');
    await pick('model-option-gpt-6');
    expect(settings()).toMatchObject({ defaultProvider: 'codex', defaultModel: 'old', providers: { codex: { defaultModel: 'gpt-6' } } });
    expect(settings().providers.claude).toBeUndefined();
    expect(store.getS().profiles.some((p: { cli: string }) => p.cli === 'codex')).toBe(true);
    expect(line.textContent).toContain('Codex');
    expect(line.textContent).toContain('GPT-6');
    await unmount();
  });

  it('is a Settings section whose rows the page renders', async () => {
    const section = registry.SETTINGS_SECTIONS.find((s: { id: string }) => s.id === 'providers');
    expect([section.titleKey, section.icon, section.group]).toEqual(['Dostawcy i konta', 'plug', 'app']);
    // The two Codex rows of the switcher show only while it covers Codex.
    store.update((s: any) => updateSettings(s, { accountSwitch: { ...s.settings.accountSwitch, codex: true } }));
    // The list, and the page its last row opens.
    const { container, unmount } = await mount(h(context.Provider, { value: 'providers' }, h(page.default), h(accounts.AccountsSettings)));
    const rendered = [...container.querySelectorAll('[data-settings-row]')].map((el) => el.getAttribute('data-settings-row'));
    for (const row of rendered) expect(find(container, `settings-row-${row}`), row!).not.toBeNull();
    expect(rendered.sort()).toEqual(section.rows.map((r: { id: string }) => `providers.${r.id}`).sort());
    await unmount();
  });
});
