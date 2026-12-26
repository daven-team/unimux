// @vitest-environment jsdom
import { act } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupProviders, statusBadge, statusTone, STATUS_LABEL_KEYS, withProviderChoices, type ProviderView } from '../src/shared/providers';
import { BUILTIN_PROVIDER_IDS } from '../src/shared/providers.gen';
import { defaultState, setProviderEnabled, updateSettings } from '../src/shared/state';
import { axeViolations, blur, mount, typeInto } from './helpers/dom';

const v = (id: string, enabled: boolean, status: ProviderView['status'], displayName = id): ProviderView =>
  ({ id, displayName, status, enabled, signedIn: null, agentReady: false, installMethods: [], runningSessions: 0 });

const list = vi.fn<() => Promise<ProviderView[]>>();
const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
const emit = (channel: string, arg: unknown = {}) => act(async () => { for (const cb of handlers.get(channel) ?? []) cb(arg); });

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let icons: any; let context: any; let page: any; let store: any; let registry: any; let h: any;
beforeAll(async () => {
  vi.stubGlobal('mc', {
    platform: 'win32',
    providers: { list },
    // The accounts below the list read the limits panel's state.
    getUsage: () => new Promise(() => undefined),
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
  registry = await import(/* @vite-ignore */ `${base}settings/registry`);
  h = (await import('react')).createElement;
});

describe('providers page model', () => {
  it('splits connected and other providers and searches both', () => {
    const views = [v('claude', true, 'connected', 'Claude Code'), v('gemini', true, 'signInNeeded', 'Gemini'), v('qwen', false, 'disabled', 'Qwen Code'), v('kimi', true, 'notInstalled', 'Kimi')];
    const all = groupProviders(views, '');
    expect(all.connected.map((x) => x.id)).toEqual(['claude', 'gemini']);
    expect(all.others.map((x) => x.id)).toEqual(['qwen', 'kimi']);
    expect(groupProviders(views, ' QWEN ').others.map((x) => x.id)).toEqual(['qwen']);
    expect(groupProviders(views, 'zzz')).toEqual({ connected: [], others: [] });
  });
  it('has a tone and a label for every status and an icon for every builtin', () => {
    for (const k of Object.keys(STATUS_LABEL_KEYS) as ProviderView['status'][]) expect(statusTone(k)).toBeTruthy();
    expect(Object.keys(STATUS_LABEL_KEYS)).toHaveLength(8);
    expect([...icons.PROVIDER_ICON_IDS].sort()).toEqual([...BUILTIN_PROVIDER_IDS].sort());
  });
  it('says "connected" only of a sign-in it knows of, or where there is none', () => {
    const customs = [{ id: 'custom-in' as const, name: 'In', command: 'in', args: [], env: [], mode: 'cli' as const, loginCommand: 'in login' }];
    const badge = (id: string, signedIn: boolean | null, status: ProviderView['status'] = 'connected') => statusBadge({ ...v(id, true, status), signedIn }, customs);
    expect(badge('grok', null)).toEqual({ tone: 'neutral', label: 'Zainstalowany' });
    expect(badge('custom-in', null)).toEqual({ tone: 'neutral', label: 'Zainstalowany' });
    for (const [id, signedIn] of [['grok', true], ['custom-out', null], ['endpoint-lab', null]] as const) expect(badge(id, signedIn)).toEqual({ tone: 'ok', label: 'Połączony' });
    expect(badge('grok', false, 'signInNeeded')).toEqual({ tone: 'warning', label: 'Wymaga logowania' });
    expect(badge('grok', null, 'updateAvailable').label).toBe('Dostępna aktualizacja');
  });
  it('shows a switch that was just used before the next list arrives', () => {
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

  beforeEach(() => {
    handlers.clear();
    list.mockReset().mockResolvedValue(VIEWS);
    store.useStore.setState({ s: updateSettings(defaultState('win32'), { language: 'pl' }) });
  });

  it('lists the providers in two groups with their status and version', async () => {
    const { container, unmount } = await mount(h(page.default));
    expect([ids(container, 'connected'), ids(container, 'others')]).toEqual([['claude', 'codex'], ['gemini']]);
    const claude = find(container, 'provider-row-claude');
    expect(claude.textContent).toContain('Połączony');
    expect(claude.textContent).toContain('2.1.0');
    expect(await axeViolations(container)).toEqual([]);
    await unmount();
    expect([...handlers.values()].every((set) => set.size === 0)).toBe(true);
  });

  it('turns a provider on through the state and keeps one with running sessions on', async () => {
    const { container, unmount } = await mount(h(page.default));
    const claude = find(container, 'provider-enable-claude') as HTMLButtonElement;
    expect(claude.disabled).toBe(true);
    expect(claude.closest('[title]')!.getAttribute('title')).toBe('Zatrzymaj sesje tego dostawcy, aby go wyłączyć.');
    const gemini = find(container, 'provider-enable-gemini');
    expect(gemini.getAttribute('aria-label')).toBe('Włącz Gemini');
    await act(async () => gemini.click());
    expect(settings().providers.gemini.enabled).toBe(true);
    expect(store.getS().profiles.some((p: { cli: string }) => p.cli === 'gemini')).toBe(true);
    // The list still answers with the old row: the switch and the status follow the choice.
    expect(ids(container, 'connected')).toEqual(['claude', 'codex', 'gemini']);
    expect(find(container, 'provider-row-gemini').textContent).toContain('Łączenie');
    await unmount();
  });

  it('reads the list again on its events, after a saved switch, and ignores an older answer', async () => {
    const { container, unmount } = await mount(h(page.default));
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
    expect(find(container, 'provider-row-gemini').textContent).toContain('Połączony');
    await unmount();
  });

  it('follows a finished sign-in also while the limits are off and send nothing', async () => {
    const { container, unmount } = await mount(h(page.default));
    const codex = () => find(container, 'provider-row-codex').textContent;
    expect(codex()).toContain('Wymaga logowania');
    const read = list.mock.calls.length;
    list.mockResolvedValue([VIEWS[0], { ...v('codex', true, 'connected', 'Codex'), signedIn: true }, VIEWS[2]]);
    for (const status of ['waiting', 'failed']) await emit('auth:state', { sessionId: 's', status });
    expect(list).toHaveBeenCalledTimes(read);
    await emit('auth:state', { sessionId: 's', status: 'success' });
    expect(codex()).toContain('Połączony');
    await unmount();
  });

  it('follows a sign-in and a sign-out of an account, not every new reading of its limits', async () => {
    const { container, unmount } = await mount(h(page.default));
    const codex = () => find(container, 'provider-row-codex').textContent;
    const usage = (status: string, usedPercent = 1) => emit('usage:state', { providers: [{ accountId: 'a', provider: 'codex', status, windows: [{ id: '5h', usedPercent, resetsAt: 0 }] }] });
    await usage('signedOut');
    expect(codex()).toContain('Wymaga logowania');
    const read = list.mock.calls.length;
    list.mockResolvedValue([VIEWS[0], { ...v('codex', true, 'connected', 'Codex'), signedIn: true }, VIEWS[2]]);
    await usage('ok');
    expect(codex()).toContain('Połączony');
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
    const { container, unmount } = await mount(h(page.default));
    expect(container.querySelector('.ui-skeleton')).not.toBeNull();
    await act(async () => answer([VIEWS[2]]));
    expect(container.querySelector('.ui-skeleton')).toBeNull();
    expect(container.textContent).toContain('Nie ma tu jeszcze żadnego dostawcy');
    await typeInto(container.querySelector('input[role="searchbox"]') as HTMLInputElement, 'zzz');
    expect(container.textContent).toContain('Brak wyników dla „zzz”');
    expect(container.textContent).not.toContain('Nie ma tu jeszcze');
    await unmount();
    list.mockRejectedValueOnce(new Error('closed'));
    const failed = await mount(h(page.default));
    expect(failed.container.textContent).toContain('Nie udało się wczytać dostawców.');
    await act(async () => (failed.container.querySelector('.ui-empty-state button') as HTMLElement).click());
    expect(ids(failed.container, 'connected')).toEqual(['claude', 'codex']);
    await failed.unmount();
  });

  it('writes the default provider and a valid default model', async () => {
    const { container, unmount } = await mount(h(page.default));
    const card = container.querySelector('[data-settings-row="providers.default"]')!;
    await act(async () => (find(card, 'provider-default-select')).click());
    const options = [...document.querySelectorAll('[role="option"]')] as HTMLElement[];
    expect(options.map((o) => o.textContent)).toEqual(['Claude Code', 'Codex']);
    await act(async () => options[1].click());
    expect(settings().defaultProvider).toBe('codex');
    const model = find(card, 'provider-default-model') as HTMLInputElement;
    await typeInto(model, 'not a model');
    await blur(model);
    expect(settings().defaultModel).toBeUndefined();
    expect(card.textContent).toContain('Nieprawidłowa nazwa modelu');
    await typeInto(model, ' gpt-5 ');
    await blur(model);
    expect(settings().defaultModel).toBe('gpt-5');
    expect(model.value).toBe('gpt-5');
    await typeInto(model, '');
    await blur(model);
    expect('defaultModel' in settings()).toBe(false);
    await unmount();
  });

  it('is a Settings section whose rows the page renders', async () => {
    const section = registry.SETTINGS_SECTIONS.find((s: { id: string }) => s.id === 'providers');
    expect([section.titleKey, section.icon, section.group]).toEqual(['Dostawcy i konta', 'plug', 'app']);
    // The two Codex rows of the switcher show only while it covers Codex.
    store.update((s: any) => updateSettings(s, { accountSwitch: { ...s.settings.accountSwitch, codex: true } }));
    const { container, unmount } = await mount(h(context.Provider, { value: 'providers' }, h(page.default)));
    const rendered = [...container.querySelectorAll('[data-settings-row]')].map((el) => el.getAttribute('data-settings-row'));
    for (const row of rendered) expect(find(container, `settings-row-${row}`), row!).not.toBeNull();
    expect(rendered.sort()).toEqual(section.rows.map((r: { id: string }) => `providers.${r.id}`).sort());
    await unmount();
  });
});
