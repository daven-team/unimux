// @vitest-environment jsdom
import { act } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderView } from '../src/shared/providers';
import { defaultState, normalizeState, updateProviderPrefs, updateSettings } from '../src/shared/state';
import { axeViolations, blur, mount, typeInto } from './helpers/dom';

const v = (id: string, displayName: string, patch: Partial<ProviderView> = {}): ProviderView =>
  ({ id, displayName, status: 'connected', enabled: true, signedIn: null, agentReady: false, installMethods: [], runningSessions: 0, ...patch });

const VIEWS: ProviderView[] = [
  v('claude', 'Claude Code', { version: '2.1.0', latest: '2.2.0', newer: true }),
  v('codex', 'Codex'),
  v('gemini', 'Gemini', { status: 'updateRequired', blocked: { provider: 'gemini', versions: '<1.0.0', reason: 'loses edits', since: '2026-12-01' } }),
];

const list = vi.fn<() => Promise<ProviderView[]>>();
const setSecret = vi.fn<(id: string, name: string, value: string | null) => Promise<{ ok: boolean; error?: string }>>();
const latest = vi.fn<(id?: string, force?: boolean) => Promise<object>>(async () => ({}));
const secretNames = vi.fn<(id: string) => Promise<string[]>>();
const diagnostics = vi.fn<(id: string) => Promise<string>>();
const cliRecheck = vi.fn<(id: string) => Promise<object>>();
const cliOpenDocs = vi.fn<(id: string) => void>();
const clipboardWrite = vi.fn<(text: string) => void>();
const getUsage = vi.fn<() => Promise<object>>();
const mc: Record<string, unknown> = {
  platform: 'win32',
  providers: { list, latest, setSecret, secretNames, diagnostics },
  cliRecheck, cliOpenDocs, clipboardWrite, getUsage,
  features: () => Promise.resolve({ providers: true }),
  applyStateEdit: () => new Promise(() => undefined),
  on: () => () => undefined,
};

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let page: any; let store: any; let ui: any; let h: any; let Fragment: any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  Element.prototype.scrollIntoView ??= () => undefined;
  await (await import(/* @vite-ignore */ `${base}features`)).loadFeatures();
  page = await import(/* @vite-ignore */ `${base}providers/ProvidersSection`);
  store = await import(/* @vite-ignore */ `${base}store`);
  ui = await import(/* @vite-ignore */ `${base}ui`);
  ({ createElement: h, Fragment } = await import('react'));
}, 60000);

const settings = () => store.getS().settings;
const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const find = (id: string) => all(id).at(-1)!;
const click = (id: string) => act(async () => find(id).click());
const fill = async (id: string, value: string) => typeInto(find(id) as HTMLInputElement, value);
/** Focus leaves the last variable's row. */
const leaveRow = () => blur(find('provider-env-value'));
/** The page with its confirms, and the detail page of `id` open. */
const openDetail = async (id: string) => {
  const mounted = await mount(h(Fragment, null, h(page.default), h(ui.ConfirmHost)));
  await click(`provider-open-${id}`);
  return mounted;
};

beforeEach(() => {
  delete mc.chat;
  list.mockReset().mockResolvedValue(VIEWS);
  setSecret.mockReset().mockResolvedValue({ ok: true });
  secretNames.mockReset().mockResolvedValue([]);
  diagnostics.mockReset().mockResolvedValue('unimux: 1.3.0');
  cliRecheck.mockReset().mockResolvedValue({});
  getUsage.mockReset().mockResolvedValue({ providers: [] });
  cliOpenDocs.mockReset();
  clipboardWrite.mockReset();
  ui.clearToasts();
  store.useStore.setState({ s: updateSettings(defaultState('win32'), { language: 'pl' }) });
});

describe('provider detail page', () => {
  it('opens from a deep link, once', async () => {
    const { openSettings } = await import(/* @vite-ignore */ `${base}settings/openSettings`);
    await act(async () => openSettings('providers', { provider: 'gemini' }));
    let mounted = await mount(h(page.default));
    expect(find('provider-detail-gemini')).toBeTruthy();
    await click('provider-back');
    expect(document.activeElement).toBe(find('provider-open-gemini'));
    await act(async () => openSettings('providers', { provider: 'codex' }));
    expect(find('provider-detail-codex')).toBeTruthy();
    await mounted.unmount();
    mounted = await mount(h(page.default));
    expect(find('provider-row-codex')).toBeTruthy();
    await mounted.unmount();
  });

  it('opens from the chevron, checks again, opens the docs, copies the diagnostics and goes back', async () => {
    const { container, unmount } = await openDetail('gemini');
    const detail = find('provider-detail-gemini');
    expect(detail.textContent).toContain('Wymagana aktualizacja');
    expect(detail.textContent).toContain('Ta wersja jest zablokowana: loses edits. Tryb terminala działa, a tryb agenta wróci po aktualizacji.');
    expect(document.activeElement).toBe(find('provider-back'));
    expect(await axeViolations(container)).toEqual([]);
    await click('provider-check');
    expect(cliRecheck).toHaveBeenCalledWith('gemini');
    expect(latest).toHaveBeenCalledWith('gemini', true);
    expect(list).toHaveBeenCalledTimes(2);
    cliRecheck.mockRejectedValueOnce(new Error('closed'));
    await click('provider-check');
    expect((find('provider-check') as HTMLButtonElement).disabled).toBe(false);
    await click('provider-docs');
    expect(cliOpenDocs).toHaveBeenCalledWith('gemini');
    await click('provider-diagnostics');
    expect(clipboardWrite).toHaveBeenCalledWith('unimux: 1.3.0');
    expect(ui.toastRows().map((t: { text: string }) => t.text)).toEqual(['Nie udało się sprawdzić dostawcy.', 'Skopiowano diagnostykę']);
    await click('provider-back');
    expect(all('provider-detail-gemini')).toEqual([]);
    expect(document.activeElement).toBe(find('provider-open-gemini'));
    await unmount();
  });

  it('returns the focus to the row once, never when a search mounts that row again', async () => {
    const { unmount } = await openDetail('gemini');
    await click('provider-back');
    expect(document.activeElement).toBe(find('provider-open-gemini'));
    const search = find('provider-search').closest('input') ?? find('provider-search').querySelector('input')!;
    await act(async () => search.focus());
    await typeInto(search, 'codex');
    expect(all('provider-row-gemini')).toEqual([]);
    await typeInto(search, '');
    expect(all('provider-row-gemini')).toHaveLength(1);
    expect(document.activeElement).toBe(search);
    await unmount();
  });

  it('offers the Codex account switch only while the switcher can switch Codex accounts', async () => {
    const { container, unmount } = await openDetail('codex');
    const toggle = () => find('provider-account-switch') as HTMLButtonElement;
    const setSwitch = (patch: object) => act(async () => store.update((s: any) => updateSettings(s, { accountSwitch: { ...s.settings.accountSwitch, ...patch } })));
    const shown = () => [toggle().disabled, toggle().getAttribute('aria-checked'), find('provider-accounts').textContent!.includes('Przełączaj na')];
    const note = () => document.getElementById(toggle().getAttribute('aria-describedby') ?? '')?.textContent;
    // The default: the switcher itself is off, also with a Codex choice saved earlier.
    expect(toggle().getAttribute('aria-label')).toBe('Przełączaj konto Codex automatycznie');
    expect(shown()).toEqual([true, 'false', false]);
    expect(note()).toContain('Najpierw włącz automatyczne przełączanie konta na stronie dostawcy Claude Code.');
    expect(await axeViolations(container)).toEqual([]);
    await setSwitch({ codex: true });
    expect(shown()).toEqual([true, 'false', false]);
    await setSwitch({ enabled: true });
    expect([shown(), note()]).toEqual([[false, 'true', true], undefined]);
    await click('provider-account-switch');
    expect(settings().accountSwitch).toMatchObject({ enabled: true, codex: false });
    expect(shown()).toEqual([false, 'false', false]);
    const { fiveHour, sevenDay } = settings().accountSwitch;
    await setSwitch({ codex: true, fiveHour: { ...fiveHour, enabled: false }, sevenDay: { ...sevenDay, enabled: false } });
    expect(shown()).toEqual([true, 'false', false]);
    expect(note()).toContain('Najpierw włącz próg limitu');
    await unmount();
  });

  it('names a newer version and marks the update also while a sign-in is needed, never an older one', async () => {
    const update = () => find('provider-update-codex').className.includes('ui-button--primary');
    list.mockResolvedValue([v('codex', 'Codex', { status: 'signInNeeded', signedIn: false, version: '0.161.0-alpha.3', latest: '0.180.0', newer: true, updatable: true })]);
    let mounted = await openDetail('codex');
    expect([find('provider-detail-codex').textContent!.includes('Najnowsza: 0.180.0'), update()]).toEqual([true, true]);
    await mounted.unmount();
    list.mockResolvedValue([v('codex', 'Codex', { version: '0.181.0-alpha.3', latest: '0.180.0', updatable: true })]);
    mounted = await openDetail('codex');
    expect([find('provider-detail-codex').textContent!.includes('Najnowsza'), update()]).toEqual([false, false]);
    await mounted.unmount();
    list.mockResolvedValue([v('codex', 'Codex', { latest: '0.180.0', updatable: true })]);
    mounted = await openDetail('codex');
    expect(find('provider-detail-codex').textContent).toContain('Najnowsza: 0.180.0');
    await mounted.unmount();
  });

  it('does not call a provider connected while nobody knows of a sign-in', async () => {
    list.mockResolvedValue([v('grok', 'Grok')]);
    const { unmount } = await openDetail('grok');
    const head = find('provider-detail-grok').querySelector('header')!.textContent;
    expect(head).toContain('Zainstalowany');
    expect(head).not.toContain('Połączony');
    await unmount();
  });

  it('installs a missing Claude Code and looks for it again, though it counts as off', async () => {
    list.mockResolvedValue([v('claude', 'Claude Code', { status: 'notInstalled', enabled: false })]);
    const { unmount } = await openDetail('claude');
    expect((find('provider-check') as HTMLButtonElement).disabled).toBe(false);
    await click('provider-install-claude');
    expect(store.getUi().install).toEqual({ cli: 'claude', locked: false });
    store.setUi({ install: null });
    await unmount();
  });

  it('shows the accounts of Claude and Codex only', async () => {
    store.update((s: any) => updateSettings(s, { showAiUsage: true }));
    getUsage.mockResolvedValue({ providers: [
      { accountId: 'a', provider: 'claude', status: 'ok', email: 'main@example.com', plan: 'Max', active: true, windows: [], fetchedAt: 0, source: 'api' },
      { accountId: 'b', provider: 'codex', status: 'ok', email: 'other@example.com', active: true, windows: [], fetchedAt: 0, source: 'api' },
    ] });
    const claude = await openDetail('claude');
    const accounts = find('provider-accounts').textContent!;
    expect(accounts).toContain('main@example.com');
    expect(accounts).not.toContain('other@example.com');
    expect(find('provider-detail-claude').textContent).toContain('Najnowsza: 2.2.0');
    expect(await axeViolations(claude.container)).toEqual([]);
    await click('provider-account-add');
    expect(store.getUi().modal).toEqual({ kind: 'auth', provider: 'claude', target: { type: 'new' } });
    await claude.unmount();
    const gemini = await openDetail('gemini');
    expect(all('provider-accounts')).toEqual([]);
    await gemini.unmount();
  });

  it('writes the updates, the program path and the default model, and clears them', async () => {
    const { unmount } = await openDetail('gemini');
    await click('provider-updates-cli');
    await fill('provider-binary-path', 'gemini.cmd');
    await blur(find('provider-binary-path'));
    expect(find('provider-detail-gemini').textContent).toContain('Podaj pełną ścieżkę do programu');
    expect(settings().providers.gemini).toEqual({ updatesBy: 'cli' });
    await fill('provider-binary-path', 'C:\\tools\\gemini.cmd');
    await blur(find('provider-binary-path'));
    await fill('provider-model', 'gemini-3-pro');
    await blur(find('provider-model'));
    expect(settings().providers.gemini).toEqual({ updatesBy: 'cli', binaryPath: 'C:\\tools\\gemini.cmd', defaultModel: 'gemini-3-pro' });
    await fill('provider-binary-path', '');
    await blur(find('provider-binary-path'));
    expect(settings().providers.gemini).toEqual({ updatesBy: 'cli', defaultModel: 'gemini-3-pro' });
    await unmount();
  });

  it('shows "no choice" once, and keeps a long window hidden over a restart', async () => {
    const models = [{ id: 'default', label: 'Default' }, { id: 'opus', label: 'Opus' }, { id: 'opus[1m]', label: 'Opus (1M context)' }];
    mc.chat = { models: () => Promise.resolve({ source: 'live', models }) };
    const { container, unmount } = await openDetail('claude');
    const boxes = [...container.querySelectorAll<HTMLElement>('.providers-models [role="checkbox"]')];
    expect(container.querySelector('.providers-models')!.textContent).toBe('OpusOpus (1M context)');
    await click('provider-model');
    expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(['Domyślny model dostawcy', 'Opus', 'Opus (1M context)']);
    await act(async () => (document.querySelectorAll('[role="option"]')[0] as HTMLElement).click());
    await act(async () => boxes[1].click());
    expect(normalizeState(JSON.parse(JSON.stringify(store.getS())))!.settings.providers!.claude.hiddenModels).toEqual(['opus[1m]']);
    await unmount();
  });

  it('lists the reported models and hides the unchecked ones', async () => {
    mc.chat = { models: () => Promise.resolve({ source: 'live', models: [{ id: 'm1', label: 'Model 1' }, { id: 'm2', label: 'Model 2' }] }) };
    const { container, unmount } = await openDetail('gemini');
    const boxes = [...container.querySelectorAll<HTMLElement>('[role="group"] [role="checkbox"]')];
    await act(async () => boxes[1].click());
    expect(settings().providers.gemini.hiddenModels).toEqual(['m2']);
    await click('provider-model');
    expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(['Domyślny model dostawcy', 'Model 1']);
    await act(async () => (document.querySelectorAll('[role="option"]')[1] as HTMLElement).click());
    expect(settings().providers.gemini.defaultModel).toBe('m1');
    await act(async () => boxes[1].click());
    expect(settings().providers.gemini).toEqual({ defaultModel: 'm1' });
    await unmount();
  });
});

describe('provider environment', () => {
  it('saves plain variables in the settings and shows why a name is refused', async () => {
    const { container, unmount } = await openDetail('gemini');
    await click('provider-env-add');
    await fill('provider-env-name', 'PATH');
    await fill('provider-env-value', 'x');
    await leaveRow();
    expect(container.textContent).toContain('Tej zmiennej nie można ustawić');
    expect(settings().providers?.gemini?.env).toBeUndefined();
    await fill('provider-env-name', 'GEMINI_LOG');
    await leaveRow();
    expect(settings().providers.gemini.env).toEqual([{ name: 'GEMINI_LOG', value: 'x' }]);
    expect(await axeViolations(container)).toEqual([]);
    await click('provider-env-remove');
    expect(settings().providers.gemini).toEqual({});
    await unmount();
  });

  it('never writes a secret to the settings and forgets its value once it is stored', async () => {
    const seen: string[] = [];
    const stop = store.useStore.subscribe((st: any) => seen.push(JSON.stringify(st.s.settings)));
    const { container, unmount } = await openDetail('gemini');
    await click('provider-env-add');
    await fill('provider-env-name', 'GEMINI_API_KEY');
    await fill('provider-env-value', 'top-secret');
    // From the value to the checkbox of the same row: not saved as a plain variable on the way.
    const value = find('provider-env-value');
    await act(async () => { value.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: find('provider-env-secret') })); });
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    await act(async () => { find('provider-env-secret').dispatchEvent(press); });
    expect(press.defaultPrevented).toBe(true);
    let answer: (a: { ok: boolean }) => void = () => undefined;
    setSecret.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await click('provider-env-secret');
    expect(setSecret).toHaveBeenCalledWith('gemini', 'GEMINI_API_KEY', 'top-secret');
    await act(async () => answer({ ok: true }));
    const stored = find('provider-env-value') as HTMLInputElement;
    expect([stored.value, stored.type, stored.placeholder]).toEqual(['', 'password', 'ustawiono']);
    expect((find('provider-env-name') as HTMLInputElement).readOnly).toBe(true);
    expect(container.innerHTML).not.toContain('top-secret');
    expect(seen.join()).not.toContain('top-secret');
    // A new value replaces the stored one; removing the row removes the secret.
    await fill('provider-env-value', 'second');
    await leaveRow();
    expect(setSecret).toHaveBeenLastCalledWith('gemini', 'GEMINI_API_KEY', 'second');
    await click('provider-env-remove');
    expect(setSecret).toHaveBeenLastCalledWith('gemini', 'GEMINI_API_KEY', null);
    expect(all('provider-env-row')).toEqual([]);
    stop();
    await unmount();
  });

  it('keeps the row and says so when the vault refuses', async () => {
    secretNames.mockResolvedValue(['GEMINI_API_KEY']);
    setSecret.mockResolvedValue({ ok: false, error: 'vault' });
    const { container, unmount } = await openDetail('gemini');
    expect((find('provider-env-value') as HTMLInputElement).placeholder).toBe('ustawiono');
    await click('provider-env-remove');
    expect(container.textContent).toContain('Nie udało się usunąć sekretu. Spróbuj ponownie.');
    await fill('provider-env-value', 'next');
    await leaveRow();
    expect(container.textContent).toContain('Nie udało się zapisać sekretu. Spróbuj ponownie.');
    expect((find('provider-env-value') as HTMLInputElement).value).toBe('');
    await unmount();
  });

  it('lists the earlier secrets once the vault can be read again', async () => {
    const UNREAD = 'Nie udało się odczytać listy sekretów.';
    secretNames.mockRejectedValueOnce(new Error('unread')).mockResolvedValue(['GEMINI_API_KEY', 'GEMINI_NEW']);
    setSecret.mockResolvedValueOnce({ ok: false, error: 'unread' });
    const { container, unmount } = await openDetail('gemini');
    expect(container.textContent).toContain(UNREAD);
    await click('provider-env-add');
    await fill('provider-env-name', 'GEMINI_NEW');
    await click('provider-env-secret');
    await fill('provider-env-value', 's3cret');
    const reads = secretNames.mock.calls.length;
    await leaveRow();
    // Not saved: the vault is still out of reach.
    expect(container.textContent).toContain(UNREAD);
    expect(secretNames.mock.calls.length).toBe(reads);
    await fill('provider-env-value', 's3cret');
    await leaveRow();
    expect(container.textContent).not.toContain(UNREAD);
    expect(all('provider-env-name').map((el) => (el as HTMLInputElement).value).sort()).toEqual(['GEMINI_API_KEY', 'GEMINI_NEW']);
    expect(all('provider-env-value').map((el) => (el as HTMLInputElement).placeholder)).toEqual(['ustawiono', 'ustawiono']);
    await unmount();
  });

  it('keeps a saved plain variable that the vault refuses to take over', async () => {
    store.update((s: any) => updateProviderPrefs(s, 'gemini', { env: [{ name: 'A', value: '1' }] }));
    setSecret.mockRejectedValue(new Error('closed'));
    const { unmount } = await openDetail('gemini');
    await click('provider-env-secret');
    expect(settings().providers.gemini.env).toEqual([{ name: 'A', value: '1' }]);
    expect(find('provider-env-secret').getAttribute('aria-checked')).toBe('false');
    setSecret.mockResolvedValue({ ok: true });
    await click('provider-env-secret');
    expect(settings().providers.gemini).toEqual({});
    await unmount();
  });

  it('adds the gateway preset of Codex with its note', async () => {
    const { container, unmount } = await openDetail('codex');
    expect(container.textContent).toContain('Codex łączy się z bramką przez ustawienia -c, które unimux dodaje sam.');
    expect(all('provider-env-preset-anthropicGateway')).toEqual([]);
    await click('provider-env-preset-openaiGateway');
    expect(all('provider-env-name').map((el) => (el as HTMLInputElement).value)).toEqual(['OPENAI_BASE_URL', 'OPENAI_API_KEY']);
    expect(all('provider-env-value').map((el) => (el as HTMLInputElement).type)).toEqual(['text', 'password']);
    await unmount();
  });
});

describe('own providers', () => {
  it('adds a custom command, opens its page, edits it and removes it with its secrets', async () => {
    const { unmount } = await mount(h(Fragment, null, h(page.default), h(ui.ConfirmHost)));
    await click('provider-add-custom');
    expect(await axeViolations(find('dialog-provider-custom'))).toEqual([]);
    await click('provider-form-save');
    expect(find('dialog-provider-custom').textContent).toContain('Podaj nazwę');
    expect(settings().customProviders ?? []).toEqual([]);
    await fill('provider-form-name', 'My CLI');
    await fill('provider-form-command', 'mycli');
    await fill('provider-form-args', '--fast\n\n--log file one.txt');
    await click('provider-form-save');
    expect(settings().customProviders).toEqual([{ id: 'custom-my-cli', name: 'My CLI', command: 'mycli', args: ['--fast', '--log file one.txt'], env: [], mode: 'cli' }]);
    expect(find('provider-detail-custom-my-cli').textContent).toContain('My CLI');
    expect([...all('provider-docs'), ...all('provider-binary-path')]).toEqual([]);
    await click('provider-check');
    expect(cliRecheck).toHaveBeenCalledWith('custom-my-cli');
    await click('provider-edit');
    await fill('provider-form-command', 'mycli2');
    await click('provider-form-save');
    expect(settings().customProviders.map((c: any) => c.command)).toEqual(['mycli2']);

    secretNames.mockResolvedValue(['TOKEN']);
    setSecret.mockResolvedValueOnce({ ok: false, error: 'vault' });
    await click('provider-remove');
    await click('confirm-ok');
    expect(settings().customProviders).toHaveLength(1);
    setSecret.mockImplementation(async () => {
      expect(settings().customProviders).toHaveLength(1);
      return { ok: true };
    });
    await click('provider-remove');
    await click('confirm-ok');
    expect(setSecret).toHaveBeenLastCalledWith('custom-my-cli', 'TOKEN', null);
    expect(settings().customProviders).toEqual([]);
    expect(all('provider-detail-custom-my-cli')).toEqual([]);
    await unmount();
  });

  it('adds an endpoint whose key is then entered as a secret', async () => {
    const { unmount } = await mount(h(Fragment, null, h(page.default), h(ui.ConfirmHost)));
    await click('provider-add-endpoint');
    await fill('provider-form-name', 'Local');
    await fill('provider-form-url', 'gw.example/v1');
    await fill('provider-form-model', 'qwen3-coder');
    await click('provider-form-save');
    expect(find('dialog-provider-endpoint').textContent).toContain('Podaj adres http lub https');
    await fill('provider-form-url', 'http://127.0.0.1:8080/v1');
    await click('provider-form-save');
    expect(settings().endpoints).toEqual([{ id: 'endpoint-local', name: 'Local', baseUrl: 'http://127.0.0.1:8080/v1', api: 'openai', model: 'qwen3-coder', runsIn: 'opencode', secretEnv: ['ENDPOINT_API_KEY'] }]);
    expect(find('provider-detail-endpoint-local').textContent).toContain('Działa w: OpenCode');
    expect((find('provider-env-name') as HTMLInputElement).value).toBe('ENDPOINT_API_KEY');
    await fill('provider-env-value', 'k');
    await leaveRow();
    expect(setSecret).toHaveBeenCalledWith('endpoint-local', 'ENDPOINT_API_KEY', 'k');
    await unmount();
  });
});
