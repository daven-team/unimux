// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderView } from '../src/shared/providers';
import { defaultState, setProviderEnabled, updateProviderPrefs, updateSettings } from '../src/shared/state';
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
/** What a forced look answers: a lookup that failed leaves the time of an earlier one. */
const looked = (id: string, version: string | null, checkedAt = Date.now(), source = 'npm:x') => latest.mockResolvedValueOnce({ [id]: { version, checkedAt, source } });
const IN_A_WHILE = 60_000;
const onDisk = vi.fn<() => Promise<string[]>>();
const signOut = vi.fn<(id: string) => Promise<{ ok: boolean }>>();
const secretNames = vi.fn<(id: string) => Promise<string[]>>();
const diagnostics = vi.fn<(id: string) => Promise<string>>();
const cliRecheck = vi.fn<(id: string) => Promise<object>>();
const cliOpenDocs = vi.fn<(id: string) => void>();
const clipboardWrite = vi.fn<(text: string) => void>();
const getUsage = vi.fn<() => Promise<object>>();
const handlers = new Map<string, Set<(arg: unknown) => void>>();
const emit = (channel: string, arg: unknown = {}) => act(async () => { for (const cb of [...(handlers.get(channel) ?? [])]) cb(arg); });
const mc: Record<string, unknown> = {
  platform: 'win32',
  providers: { list, latest, onDisk, signOut, setSecret, secretNames, diagnostics },
  cliRecheck, cliOpenDocs, clipboardWrite, getUsage,
  swapPending: () => Promise.resolve(false),
  features: () => Promise.resolve({ providers: true }),
  applyStateEdit: () => new Promise(() => undefined),
  on: (channel: string, cb: (arg: unknown) => void) => {
    if (!handlers.has(channel)) handlers.set(channel, new Set());
    handlers.get(channel)!.add(cb);
    return () => { handlers.get(channel)!.delete(cb); };
  },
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
  const mounted = await mount(h(Fragment, null, h(page.default), h(ui.ConfirmHost), h(ui.ContextMenuHost)));
  await click(`provider-open-${id}`);
  return mounted;
};
/** Picks from the "..." of the page. */
const pick = async (id: string) => {
  await click('provider-more');
  const item = find(id);
  await act(async () => item.click());
};
/** The rows of the page, each with its words and its button. */
const rows = () => [...document.querySelectorAll<HTMLElement>('.provider-page .provider-line')].map((line) => [line.dataset.testid, line.textContent]);
/** Opens "Zaawansowane". */
const openAdvanced = () => click('provider-advanced');

afterEach(() => { document.body.innerHTML = ''; });
beforeEach(() => {
  handlers.clear();
  mc.chat = { models: async () => ({ source: 'live', models: [] }) };
  latest.mockReset().mockResolvedValue({});
  onDisk.mockReset().mockResolvedValue([]);
  signOut.mockReset().mockResolvedValue({ ok: true });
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
  store.setUi({ install: null, modal: null });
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

  it('opens from the chevron, names what is blocked with the one button, and has the rest in its menu', async () => {
    list.mockResolvedValue([v('gemini', 'Gemini', { status: 'updateRequired', version: '0.9.0', updatable: true, blocked: { provider: 'gemini', versions: '<1.0.0', reason: 'loses edits', since: '2026-12-01' } })]);
    const { container, unmount } = await openDetail('gemini');
    const note = container.querySelector('.ui-callout')!;
    expect(note.textContent).toBe('Ta wersja jest zablokowana: loses edits. Tryb terminala działa, a tryb agenta wróci po aktualizacji.Zaktualizuj');
    expect(all('provider-update-gemini')).toHaveLength(1);
    expect(document.activeElement).toBe(find('provider-back'));
    expect(await axeViolations(container)).toEqual([]);
    cliRecheck.mockClear();
    await click('provider-check');
    expect(cliRecheck).toHaveBeenCalledWith('gemini');
    expect(latest).toHaveBeenCalledWith('gemini', true);
    cliRecheck.mockRejectedValueOnce(new Error('closed'));
    await click('provider-check');
    expect((find('provider-check') as HTMLButtonElement).disabled).toBe(false);
    await pick('provider-docs');
    expect(cliOpenDocs).toHaveBeenCalledWith('gemini');
    await pick('provider-diagnostics');
    expect(clipboardWrite).toHaveBeenCalledWith('unimux: 1.3.0');
    expect(ui.toastRows().map((t: { text: string }) => t.text)).toEqual(['Nie udało się sprawdzić dostawcy.', 'Skopiowano']);
    await click('provider-back');
    expect(all('provider-detail-gemini')).toEqual([]);
    expect(document.activeElement).toBe(find('provider-open-gemini'));
    await unmount();
  });

  it('returns the focus to the row once, never when a search mounts that row again', async () => {
    list.mockResolvedValue([VIEWS[1], ...['gemini', 'qwen', 'kimi', 'grok', 'pi'].map((id) => v(id, id, { status: 'disabled', enabled: false }))]);
    const { unmount } = await openDetail('gemini');
    await click('provider-back');
    expect(document.activeElement).toBe(find('provider-open-gemini'));
    const search = find('provider-search').closest('input') ?? find('provider-search').querySelector('input')!;
    await act(async () => search.focus());
    await typeInto(search, 'qwen');
    expect(all('provider-row-gemini')).toEqual([]);
    await typeInto(search, '');
    expect(all('provider-row-gemini')).toHaveLength(1);
    expect(document.activeElement).toBe(search);
    await unmount();
  });

  it('leads to the switching of the accounts, which has one place in Settings', async () => {
    const before = settings().accountSwitch;
    const { unmount } = await openDetail('codex');
    expect(all('provider-account-switch')).toEqual([]);
    await click('provider-account-switching');
    expect(store.getUi().settingsSection).toMatchObject({ section: 'providers', focus: 'settings-switch-enabled' });
    expect(settings().accountSwitch).toEqual(before);
    await unmount();
  });

  it('offers an update only when there is a newer version, and says so when there is none', async () => {
    const codex = (patch: Partial<ProviderView>) => list.mockResolvedValue([v('codex', 'Codex', { updatable: true, signedIn: true, ...patch })]);
    const version = () => find('provider-version').textContent;
    codex({ status: 'signInNeeded', signedIn: false, version: '0.161.0', latest: '0.180.0', newer: true });
    let mounted = await openDetail('codex');
    expect(version()).toBe('Wersja0.161.0Zaktualizuj do 0.180.0');
    await mounted.unmount();
    codex({ version: '0.181.0', latest: '0.180.0' });
    mounted = await openDetail('codex');
    expect([version(), all('provider-update-codex')]).toEqual(['Wersja0.181.0Sprawdź', []]);
    // Offline: the version of an earlier look proves nothing.
    looked('codex', '0.180.0', 1);
    await click('provider-check');
    expect(version()).toBe('Wersja0.181.0Nie udało się sprawdzić, czy jest nowszaSprawdź');
    looked('codex', '0.180.0', Date.now() + IN_A_WHILE);
    await click('provider-check');
    expect(version()).toBe('Wersja0.181.0To najnowsza wersjaSprawdź');
    looked('codex', null, 0);
    await click('provider-check');
    expect(version()).toBe('Wersja0.181.0Nie udało się sprawdzić, czy jest nowszaSprawdź');
    await mounted.unmount();
    codex({ latest: '0.180.0' });
    mounted = await openDetail('codex');
    expect(version()).toBe('WersjaNieznanaZaktualizuj do 0.180.0');
    await mounted.unmount();
  });

  it('says nothing before the look is over, and no failure where nobody publishes the newest version', async () => {
    list.mockResolvedValue([v('codex', 'Codex', { version: '1.0.0', signedIn: true })]);
    const version = () => find('provider-version').textContent;
    let mounted = await openDetail('codex');
    let answer: (found: object) => void = () => undefined;
    latest.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await click('provider-check');
    expect(version()).toBe('Wersja1.0.0Sprawdź');
    await act(async () => answer({ codex: { version: '1.0.0', checkedAt: Date.now() + IN_A_WHILE, source: 'npm:x' } }));
    expect(version()).toBe('Wersja1.0.0To najnowsza wersjaSprawdź');
    await mounted.unmount();
    store.update((s: any) => updateSettings(s, { customProviders: [{ id: 'custom-mine', name: 'Mine', command: 'mine', args: [], env: [], mode: 'cli' }] }));
    for (const [id, words] of [['cursor', 'Wersja1.0.0'], ['custom-mine', 'ProgramZainstalowany']]) {
      list.mockResolvedValue([v(id, id, id === 'cursor' ? { version: '1.0.0' } : {})]);
      mounted = await openDetail(id);
      looked(id, null, 0, 'none');
      await click('provider-check');
      expect(version()).toBe(`${words}SprawdzonoSprawdź`);
      await mounted.unmount();
    }
  });

  it('a page has four rows and what few people need closed below them', async () => {
    list.mockResolvedValue([v('grok', 'Grok', { version: '0.1.0', signedIn: true })]);
    store.update((s: any) => updateProviderPrefs(s, 'grok', { binaryPath: 'C:\\grok.exe', env: [{ name: 'A', value: '1' }] }));
    const { container, unmount } = await openDetail('grok');
    expect(rows()).toEqual([
      ['provider-account', 'KontoZalogowano'], ['provider-model-row', 'ModelModelModel domyślny'],
      ['provider-key-row', 'Klucz APIBrak kluczaDodaj klucz'], ['provider-version', 'Wersja0.1.0Sprawdź'],
    ]);
    expect([find('provider-advanced').textContent, find('provider-advanced').parentElement!.textContent]).toEqual(['Zaawansowane', 'Zaawansowaneustawiono 2']);
    expect([...all('provider-env'), ...all('provider-binary-path')]).toEqual([]);
    await openAdvanced();
    expect(all('provider-env')).toHaveLength(1);
    expect(await axeViolations(container)).toEqual([]);
    await unmount();
  });

  it('a program that is not there has one thing to do: its page shows no account, no model and no error', async () => {
    for (const [id, name] of [['claude', 'Claude Code'], ['gemini', 'Gemini']]) {
      list.mockResolvedValue([v(id, name, { status: id === 'claude' ? 'notInstalled' : 'disabled', enabled: false, signedIn: false })]);
      const { container, unmount } = await openDetail(id);
      expect(rows()).toEqual([['provider-version', 'WersjaNie zainstalowanoSprawdź ponownieZainstaluj']]);
      expect(container.querySelectorAll('.ui-button--primary')).toHaveLength(1);
      expect([...all('provider-account-add'), ...all('provider-model'), ...container.querySelectorAll('.ui-callout, [role="alert"]')]).toEqual([]);
      expect(cliRecheck).not.toHaveBeenCalled();
      await unmount();
    }
  });

  it('says "not installed" only when somebody looked', async () => {
    let answer: (ids: string[]) => void = () => undefined;
    const unread = () => onDisk.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    unread();
    list.mockResolvedValue([v('gemini', 'Gemini', { status: 'disabled', enabled: false })]);
    let mounted = await openDetail('gemini');
    expect(rows()).toEqual([['provider-version', 'WersjaSprawdzam…']]);
    await act(async () => answer([]));
    expect(rows()).toEqual([['provider-version', 'WersjaNie zainstalowanoSprawdź ponownieZainstaluj']]);
    await mounted.unmount();
    onDisk.mockRejectedValueOnce(new Error('closed'));
    mounted = await openDetail('gemini');
    expect(rows()).toEqual([['provider-version', 'WersjaNie udało się sprawdzić dostawcy.Sprawdź ponownieZainstaluj']]);
    await mounted.unmount();
    // In use: the search decides, whatever the disk says, and the rows are there from the start.
    for (const found of [null, []]) {
      if (found === null) unread();
      list.mockResolvedValue([v('claude', 'Claude Code', { status: 'connecting' })]);
      mounted = await openDetail('claude');
      expect(rows().map(([id]) => id)).toEqual(['provider-accounts', 'provider-model-row', 'provider-key-row', 'provider-version']);
      expect(find('provider-version').textContent).toBe('WersjaSprawdzam…');
      await mounted.unmount();
    }
  });

  it('a program that only the shell of the user knows is found by a check and used without an install', async () => {
    list.mockResolvedValue([v('gemini', 'Gemini', { status: 'disabled', enabled: false })]);
    const { unmount } = await openDetail('gemini');
    cliRecheck.mockResolvedValueOnce({ gemini: { cli: 'gemini', state: 'missing', checkedAt: 1 } });
    await click('provider-check');
    expect(ui.toastRows().map((t: { text: string }) => t.text)).toEqual(['Nadal nie znaleziono: Gemini']);
    expect(find('provider-version').textContent).toContain('Nie zainstalowano');
    cliRecheck.mockResolvedValueOnce({ gemini: { cli: 'gemini', state: 'found', checkedAt: 1 } });
    await act(async () => { find('provider-check').focus(); find('provider-check').click(); });
    expect(rows()).toEqual([['provider-version', 'WersjaJest na tym komputerzeUżyj']]);
    expect(document.activeElement).toBe(find('provider-use-gemini'));
    expect([settings().providers, latest.mock.calls]).toEqual([undefined, []]);
    await unmount();
    list.mockResolvedValue([v('claude', 'Claude Code', { status: 'notInstalled' })]);
    const missing = await openDetail('claude');
    cliRecheck.mockResolvedValueOnce({ claude: { cli: 'claude', state: 'missing', checkedAt: 1 } });
    await click('provider-check');
    expect(ui.toastRows().at(-1).text).toBe('Nadal nie znaleziono: Claude Code');
    await missing.unmount();
  });

  it('an install turns the provider on first, and off again when nothing came of it', async () => {
    const off = v('gemini', 'Gemini', { status: 'disabled', enabled: false });
    list.mockResolvedValue([off]);
    const { unmount } = await openDetail('gemini');
    await click('provider-install-gemini');
    // The app installs only what is on: the window waits for the state to be saved.
    expect([settings().providers.gemini.enabled, store.getUi().install]).toEqual([true, null]);
    await emit('state:changed');
    expect(store.getUi().install).toEqual({ cli: 'gemini', locked: false });
    list.mockResolvedValue([{ ...off, enabled: true, status: 'notInstalled' }]);
    await act(async () => store.setUi({ install: null }));
    expect(settings().providers.gemini).toEqual({});
    list.mockResolvedValue([off]);
    await emit('cli:changed');
    await click('provider-install-gemini');
    await emit('state:changed');
    list.mockResolvedValue([{ ...off, enabled: true, status: 'connected', version: '1.0.0' }]);
    await act(async () => store.setUi({ install: null }));
    expect(settings().providers.gemini.enabled).toBe(true);
    await unmount();
    // One the user had put aside goes back there, Codex too.
    store.update((s: any) => setProviderEnabled(s, 'codex', false));
    list.mockResolvedValue([v('codex', 'Codex', { status: 'disabled', enabled: false })]);
    const codex = await openDetail('codex');
    await click('provider-install-codex');
    await emit('state:changed');
    list.mockResolvedValue([v('codex', 'Codex', { status: 'notInstalled' })]);
    await act(async () => store.setUi({ install: null }));
    expect(settings().providers.codex.enabled).toBe(false);
    await codex.unmount();
  });

  it('a found program is used with one click, and turned off it keeps all that is of it', async () => {
    list.mockResolvedValue([v('gemini', 'Gemini', { status: 'disabled', enabled: false })]);
    onDisk.mockResolvedValue(['gemini']);
    const { unmount } = await openDetail('gemini');
    expect(rows()).toEqual([['provider-version', 'WersjaJest na tym komputerzeUżyj']]);
    await click('provider-use-gemini');
    expect(settings().providers.gemini.enabled).toBe(true);
    list.mockResolvedValue([v('gemini', 'Gemini', { version: '1.0.0', signedIn: true, runningSessions: 1 })]);
    await emit('cli:changed');
    await click('provider-more');
    // Its sessions run: it cannot be turned off, and it says why.
    expect(find('provider-off-gemini').getAttribute('aria-disabled') ?? String((find('provider-off-gemini') as HTMLButtonElement).disabled)).toBe('true');
    expect(find('provider-off-gemini').textContent).toContain('Zatrzymaj sesje tego dostawcy, aby go wyłączyć.');
    await click('provider-more');
    list.mockResolvedValue([v('gemini', 'Gemini', { version: '1.0.0', signedIn: true })]);
    await emit('cli:changed');
    store.update((s: any) => updateSettings(updateProviderPrefs(s, 'gemini', { defaultModel: 'pro' }), { agentMode: { ...s.settings.agentMode, lastChoice: { 'user:a': { provider: 'gemini', model: 'pro', effort: null, at: 1 } } } }));
    const before = store.getS();
    await pick('provider-off-gemini');
    // The cells, the profiles, the choices of its chats and its settings stay as they were.
    expect(store.getS()).toEqual(setProviderEnabled(before, 'gemini', false));
    expect(store.getS()).toEqual({ ...before, settings: { ...before.settings, providers: { gemini: { enabled: false, defaultModel: 'pro' } } } });
    expect(all('provider-use-gemini')).toHaveLength(1);
    await unmount();
  });

  it('asks the program who is signed in when its page opens, once', async () => {
    list.mockResolvedValue([v('cursor', 'Cursor', { version: '1.0.0' })]);
    cliRecheck.mockImplementation(async () => { list.mockResolvedValue([v('cursor', 'Cursor', { version: '1.0.0', signedIn: true })]); return {}; });
    const { unmount } = await openDetail('cursor');
    expect(cliRecheck.mock.calls).toEqual([['cursor']]);
    expect(find('provider-account').textContent).toBe('KontoZalogowanoWyloguj');
    await emit('cli:changed');
    expect(cliRecheck).toHaveBeenCalledTimes(1);
    await click('provider-signout-cursor');
    await click('confirm-ok');
    expect(signOut).toHaveBeenCalledWith('cursor');
    await unmount();
  });

  it('says that nobody knows whether somebody is signed in, with a quiet way to sign in', async () => {
    let answer: (statuses: object) => void = () => undefined;
    cliRecheck.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    list.mockResolvedValue([v('kimi', 'Kimi', { version: '2.6.9' })]);
    const { unmount } = await openDetail('kimi');
    expect(find('provider-account').textContent).toBe('KontoSprawdzam…Zaloguj się');
    await act(async () => answer({}));
    expect(find('provider-account').textContent).toBe('KontoStan logowania nieznanyZaloguj się');
    expect(find('provider-signin-kimi').className).toContain('ui-button--ghost');
    await unmount();
  });

  it('says that OpenCode works without an account, and has its sign-in as a quiet offer', async () => {
    list.mockResolvedValue([v('opencode', 'OpenCode', { version: '2.6.7' })]);
    const { unmount } = await openDetail('opencode');
    expect(find('provider-account').textContent).toBe('KontoDarmowe modele działają bez kontaZaloguj się');
    expect(find('provider-signin-opencode').className).toContain('ui-button--ghost');
    await unmount();
  });

  it('has one filled button also when a blocked version waits for a sign-in too', async () => {
    for (const id of ['claude', 'grok']) {
      list.mockResolvedValue([v(id, id, { status: 'updateRequired', version: '0.9.0', updatable: true, signedIn: false, blocked: { provider: id, versions: '<1.0.0', reason: 'loses edits', since: '2026-12-01' } })]);
      const { container, unmount } = await openDetail(id);
      expect(all(`provider-signin-${id}`)).toHaveLength(1);
      expect([...container.querySelectorAll<HTMLElement>('.ui-button--primary')].map((b) => b.dataset.testid), id).toEqual([`provider-update-${id}`]);
      await unmount();
    }
  });

  it('offers the sign-in without the key, which has its row, and gives the keyboard back after it', async () => {
    list.mockResolvedValue([v('grok', 'Grok', { status: 'signInNeeded', signedIn: false, version: '0.1.0' })]);
    const { unmount } = await openDetail('grok');
    expect(find('provider-account').textContent).toBe('KontoNie zalogowanoZaloguj się');
    await act(async () => { find('provider-signin-grok').focus(); find('provider-signin-grok').click(); });
    expect(document.body.textContent).not.toMatch(/Logowanie.*Klucz API$/);
    const [first] = document.querySelectorAll<HTMLElement>('[data-testid^="provider-signin-method-"]');
    await act(async () => first.click());
    expect(store.getUi().modal).toMatchObject({ kind: 'providerSignIn', provider: 'grok' });
    list.mockResolvedValue([v('grok', 'Grok', { signedIn: true, version: '0.1.0' })]);
    await emit('providers:signin', { provider: 'grok', phase: 'done' });
    await act(async () => store.setUi({ modal: null }));
    expect(all('provider-signin-grok')).toEqual([]);
    expect(document.activeElement).toBe(find('provider-back'));
    await unmount();
  });

  it('saves an API key once, never shows it again, and removes it', async () => {
    list.mockResolvedValue([v('claude', 'Claude Code', { version: '2.1.0', signedIn: true })]);
    const { container, unmount } = await openDetail('claude');
    await click('provider-api-key-add');
    const field = find('provider-api-key') as HTMLInputElement;
    expect([field.type, document.activeElement === field]).toEqual(['password', true]);
    await fill('provider-api-key', ' sk-secret ');
    setSecret.mockResolvedValueOnce({ ok: false, error: 'vault' });
    await click('provider-api-key-save');
    expect(find('provider-key-row').textContent).toContain('Nie udało się zapisać klucza. Spróbuj ponownie.');
    secretNames.mockResolvedValue(['ANTHROPIC_API_KEY', 'OTHER']);
    await click('provider-api-key-save');
    expect(setSecret).toHaveBeenLastCalledWith('claude', 'ANTHROPIC_API_KEY', 'sk-secret');
    expect(find('provider-key-row').textContent).toBe('Klucz APIKlucz działa zamiast konta. Płacisz według cennika API.Usuń klucz');
    expect(document.activeElement).toBe(find('provider-api-key-remove'));
    expect(container.innerHTML).not.toContain('sk-secret');
    expect(JSON.stringify(store.getS())).not.toContain('sk-secret');
    // The key has its row: the environment lists the others.
    await openAdvanced();
    expect(all('provider-env-name').map((el) => (el as HTMLInputElement).value)).toEqual(['OTHER']);
    await click('provider-api-key-remove');
    secretNames.mockResolvedValue(['OTHER']);
    await click('confirm-ok');
    expect(setSecret).toHaveBeenLastCalledWith('claude', 'ANTHROPIC_API_KEY', null);
    expect(find('provider-key-row').textContent).toBe('Klucz APIBrak kluczaDodaj klucz');
    await unmount();
  });

  it('has no row for a key where the program takes none', async () => {
    for (const id of ['codex', 'opencode']) {
      list.mockResolvedValue([v(id, id, { version: '1.0.0' })]);
      const { unmount } = await openDetail(id);
      expect([all('provider-key-row'), all('provider-model')].map((found) => found.length), id).toEqual([0, 1]);
      await unmount();
    }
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
    expect(await axeViolations(claude.container)).toEqual([]);
    await click('provider-account-add');
    expect(store.getUi().modal).toEqual({ kind: 'auth', provider: 'claude', target: { type: 'new' } });
    await claude.unmount();
    const gemini = await openDetail('gemini');
    expect(all('provider-accounts')).toEqual([]);
    await gemini.unmount();
  });

  it('says what is left on each account, which one is in use, and gives the others one button', async () => {
    store.update((s: any) => updateSettings(s, { showAiUsage: true }));
    const in2h = Math.floor(Date.now() / 1000) + 7200;
    const account = (accountId: string, patch: object) => ({ accountId, provider: 'claude', status: 'ok', email: `${accountId.slice(7)}@example.com`, managed: true, windows: [], fetchedAt: Date.now(), source: 'live', ...patch });
    getUsage.mockResolvedValue({ providers: [
      account('claude:main', { active: true, managed: false, plan: 'Max', windows: [{ id: '5h', usedPercent: 82, resetsAt: in2h }, { id: '7d', usedPercent: 40, resetsAt: in2h }] }),
      account('claude:other', { windows: [{ id: '5h', usedPercent: 5, resetsAt: in2h }] }),
      account('claude:ended', { status: 'expired' }),
      account('claude:unread', { status: 'error', error: 'http-500', source: 'cache', plan: 'Max' }),
      account('claude:lapsed', { status: 'lapsed' }),
    ] });
    const { container, unmount } = await openDetail('claude');
    const words = (id: string) => find(`provider-account-claude:${id}`).textContent;
    expect([words('main'), words('other'), words('ended'), words('unread'), words('lapsed')]).toEqual(['main@example.comZostało 18% · Maxw użyciu', 'other@example.comZostało 95%Przełącz', 'ended@example.comLogowanie wygasłoZaloguj ponownie', 'unread@example.com? · MaxPrzełącz', 'lapsed@example.comSubskrypcja wygasłaUsuń konto']);
    expect(await axeViolations(container)).toEqual([]);
    await click('provider-account-use-claude:other');
    expect(store.getUi().dialog.title).toBe('Przełączyć na other@example.com?');
    await act(async () => store.getUi().dialog.onChoose(null));
    await click('provider-account-menu-claude:other');
    expect([...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent)).toEqual(['Skopiuj diagnostykę', 'Usuń konto']);
    await unmount();
  });

  it('a newcomer signs in to the main account, not to a second one', async () => {
    list.mockResolvedValue([v('claude', 'Claude Code', { status: 'signInNeeded', signedIn: false, version: '2.1.0' })]);
    const { unmount } = await openDetail('claude');
    expect(find('provider-account').textContent).toBe('KontoNie zalogowanoZaloguj się');
    expect(all('provider-account-add')).toEqual([]);
    await click('provider-signin-claude');
    expect(store.getUi().modal).toEqual({ kind: 'auth', provider: 'claude', target: { type: 'main' } });
    await unmount();
  });

  it('signed out with a saved account there is one row and one way to sign in', async () => {
    store.update((s: any) => updateSettings(s, { showAiUsage: true }));
    getUsage.mockResolvedValue({ providers: [{ accountId: 'b', provider: 'codex', status: 'ok', email: 'ola@example.com', managed: true, windows: [], fetchedAt: 0, source: 'api' }] });
    list.mockResolvedValue([v('codex', 'Codex', { status: 'signInNeeded', signedIn: false, version: '1.0.0' })]);
    const { unmount } = await openDetail('codex');
    expect(find('provider-account').textContent).toBe('KontoNie zalogowanoZapisane konta: ola@example.comZaloguj się');
    expect([...all('provider-accounts'), ...all('provider-account-add')]).toEqual([]);
    await unmount();
  });

  it('writes the updates and the program path, and clears them', async () => {
    const { unmount } = await openDetail('gemini');
    await openAdvanced();
    await click('provider-updates-cli');
    await fill('provider-binary-path', 'gemini.cmd');
    await blur(find('provider-binary-path'));
    expect(find('provider-detail-gemini').textContent).toContain('Podaj pełną ścieżkę do programu');
    expect(settings().providers.gemini).toEqual({ updatesBy: 'cli' });
    await fill('provider-binary-path', 'C:\\tools\\gemini.cmd');
    await blur(find('provider-binary-path'));
    expect(settings().providers.gemini).toEqual({ updatesBy: 'cli', binaryPath: 'C:\\tools\\gemini.cmd' });
    await fill('provider-binary-path', '');
    await blur(find('provider-binary-path'));
    expect(settings().providers.gemini).toEqual({ updatesBy: 'cli' });
    await unmount();
  });

  it('writes the model and the effort, and keeps the hidden models of an earlier version', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    list.mockResolvedValue([v('claude', 'Claude Code', { version: '2.1.0', signedIn: true, agentReady: true })]);
    mc.chat = { models: async () => ({ source: 'live', models: [{ id: 'default', label: 'Default' }, { id: 'opus', label: 'Opus', efforts: ['low', 'high'], defaultEffort: 'low' }, { id: 'sonnet', label: 'Sonnet' }] }) };
    store.update((s: any) => updateProviderPrefs(s, 'claude', { hiddenModels: ['opus'] }));
    const { unmount } = await openDetail('claude');
    await click('provider-model');
    const options = () => [...document.querySelectorAll('[data-testid^="model-option-"]')].map((o) => [(o as HTMLElement).dataset.testid, o.textContent, o.getAttribute('aria-selected')]);
    // Hidden once, it is there again; "Default" is no model, the first row is the choice of none.
    expect(options()).toEqual([['model-option-default', 'Model domyślny', 'true'], ['model-option-opus', 'Opus', 'false'], ['model-option-sonnet', 'Sonnet', 'false']]);
    await click('model-option-opus');
    expect(settings().providers.claude).toEqual({ hiddenModels: ['opus'], defaultModel: 'opus' });
    expect(settings().defaultProvider).toBeUndefined();
    store.update((s: any) => updateProviderPrefs(s, 'claude', { defaultEffort: 'high' }));
    // The way back to what the provider takes by itself.
    await click('model-option-default');
    expect(settings().providers.claude).toEqual({ hiddenModels: ['opus'] });
    await unmount();
  });
});

describe('provider environment', () => {
  it('saves plain variables in the settings and shows why a name is refused', async () => {
    const { container, unmount } = await openDetail('gemini');
    await openAdvanced();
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
    await openAdvanced();
    await click('provider-env-add');
    await fill('provider-env-name', 'GEMINI_TOKEN');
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
    expect(setSecret).toHaveBeenCalledWith('gemini', 'GEMINI_TOKEN', 'top-secret');
    await act(async () => answer({ ok: true }));
    const stored = find('provider-env-value') as HTMLInputElement;
    expect([stored.value, stored.type, stored.placeholder]).toEqual(['', 'password', 'ustawiono']);
    expect((find('provider-env-name') as HTMLInputElement).readOnly).toBe(true);
    expect(container.innerHTML).not.toContain('top-secret');
    expect(seen.join()).not.toContain('top-secret');
    // A new value replaces the stored one; removing the row removes the secret.
    await fill('provider-env-value', 'second');
    await leaveRow();
    expect(setSecret).toHaveBeenLastCalledWith('gemini', 'GEMINI_TOKEN', 'second');
    await click('provider-env-remove');
    expect(setSecret).toHaveBeenLastCalledWith('gemini', 'GEMINI_TOKEN', null);
    expect(all('provider-env-row')).toEqual([]);
    stop();
    await unmount();
  });

  it('keeps the row and says so when the vault refuses', async () => {
    secretNames.mockResolvedValue(['GEMINI_TOKEN']);
    setSecret.mockResolvedValue({ ok: false, error: 'vault' });
    const { container, unmount } = await openDetail('gemini');
    await openAdvanced();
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
    secretNames.mockRejectedValueOnce(new Error('unread')).mockRejectedValueOnce(new Error('unread')).mockResolvedValue(['GEMINI_TOKEN', 'GEMINI_NEW']);
    setSecret.mockResolvedValueOnce({ ok: false, error: 'unread' });
    const { container, unmount } = await openDetail('gemini');
    await openAdvanced();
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
    expect(all('provider-env-name').map((el) => (el as HTMLInputElement).value).sort()).toEqual(['GEMINI_NEW', 'GEMINI_TOKEN']);
    expect(all('provider-env-value').map((el) => (el as HTMLInputElement).placeholder)).toEqual(['ustawiono', 'ustawiono']);
    await unmount();
  });

  it('keeps a saved plain variable that the vault refuses to take over', async () => {
    store.update((s: any) => updateProviderPrefs(s, 'gemini', { env: [{ name: 'A', value: '1' }] }));
    setSecret.mockRejectedValue(new Error('closed'));
    const { unmount } = await openDetail('gemini');
    await openAdvanced();
    await click('provider-env-secret');
    expect(settings().providers.gemini.env).toEqual([{ name: 'A', value: '1' }]);
    expect(find('provider-env-secret').getAttribute('aria-checked')).toBe('false');
    setSecret.mockResolvedValue({ ok: true });
    await click('provider-env-secret');
    expect(settings().providers.gemini).toEqual({});
    await unmount();
  });

  it('says that a saved key goes to the gateway too, and removes it there', async () => {
    secretNames.mockResolvedValue(['ANTHROPIC_API_KEY']);
    const { container, unmount } = await openDetail('claude');
    const names = () => all('provider-env-name').map((el) => (el as HTMLInputElement).value);
    await openAdvanced();
    expect(all('provider-env-key')).toEqual([]);
    await click('provider-env-preset-anthropicGateway');
    // No empty twin that says the key is not used.
    expect(names()).toEqual(['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN']);
    expect(find('provider-env-key').textContent).toContain('Do bramki trafi też zapisany klucz API.');
    const [url] = all('provider-env-value') as HTMLInputElement[];
    await typeInto(url, 'https://gw.example');
    await blur(url);
    expect(find('provider-key-row').textContent).toBe('Klucz APIKlucz trafia do bramki ustawionej w „Zaawansowane”.Usuń klucz');
    expect(await axeViolations(container)).toEqual([]);
    await click('provider-env-key-remove');
    secretNames.mockResolvedValue([]);
    await click('confirm-ok');
    expect(setSecret.mock.calls).toEqual([['claude', 'ANTHROPIC_API_KEY', null]]);
    expect([names(), all('provider-env-key')]).toEqual([['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'], []]);
    expect(settings().providers.claude.env).toEqual([{ name: 'ANTHROPIC_BASE_URL', value: 'https://gw.example' }, { name: 'ANTHROPIC_API_KEY', value: '' }]);
    await unmount();
  });

  it('leaves an empty key for a gateway whose address is a secret, so none of the system goes there', async () => {
    secretNames.mockResolvedValue(['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL']);
    const { unmount } = await openDetail('claude');
    await click('provider-api-key-remove');
    secretNames.mockResolvedValue(['ANTHROPIC_BASE_URL']);
    await click('confirm-ok');
    expect(settings().providers.claude.env).toEqual([{ name: 'ANTHROPIC_API_KEY', value: '' }]);
    await unmount();
  });

  it('a key added while a gateway is set says where it goes and takes the place of the empty one', async () => {
    const url = { name: 'ANTHROPIC_BASE_URL', value: 'https://gw.example' };
    const twin = { name: 'ANTHROPIC_API_KEY', value: '' };
    store.update((s: any) => updateProviderPrefs(s, 'claude', { env: [url, twin] }));
    const { unmount } = await openDetail('claude');
    await openAdvanced();
    await click('provider-api-key-add');
    expect(find('provider-key-row').textContent).toContain('Klucz trafia do bramki ustawionej w „Zaawansowane”.');
    await fill('provider-api-key', 'sk');
    secretNames.mockResolvedValue(['ANTHROPIC_API_KEY']);
    await click('provider-api-key-save');
    expect(settings().providers.claude.env).toEqual([url]);
    expect(all('provider-env-name').map((el) => (el as HTMLInputElement).value)).toEqual(['ANTHROPIC_BASE_URL']);
    await click('provider-env-add');
    await fill('provider-env-name', 'ANTHROPIC_API_KEY');
    await leaveRow();
    expect(find('provider-env').textContent).toContain('Ta zmienna już jest na liście');
    await click('provider-api-key-remove');
    secretNames.mockResolvedValue([]);
    await click('confirm-ok');
    expect(settings().providers.claude.env).toEqual([url, twin]);
    await unmount();
  });

  it('adds the gateway preset of Codex with its note', async () => {
    const { container, unmount } = await openDetail('codex');
    await openAdvanced();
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
    const { unmount } = await mount(h(Fragment, null, h(page.default), h(ui.ConfirmHost), h(ui.ContextMenuHost)));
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
    list.mockResolvedValue([v('custom-my-cli', 'My CLI')]);
    await emit('cli:changed');
    await click('provider-check');
    expect(cliRecheck).toHaveBeenCalledWith('custom-my-cli');
    await pick('provider-edit');
    await fill('provider-form-command', 'mycli2');
    await click('provider-form-save');
    expect(settings().customProviders.map((c: any) => c.command)).toEqual(['mycli2']);

    secretNames.mockResolvedValue(['TOKEN']);
    setSecret.mockResolvedValueOnce({ ok: false, error: 'vault' });
    await pick('provider-remove');
    await click('confirm-ok');
    expect(settings().customProviders).toHaveLength(1);
    setSecret.mockImplementation(async () => {
      expect(settings().customProviders).toHaveLength(1);
      return { ok: true };
    });
    await pick('provider-remove');
    await click('confirm-ok');
    expect(setSecret).toHaveBeenLastCalledWith('custom-my-cli', 'TOKEN', null);
    expect(settings().customProviders).toEqual([]);
    expect(all('provider-detail-custom-my-cli')).toEqual([]);
    await unmount();
  });

  it('adds an API address whose key is then added on its page', async () => {
    const { unmount } = await mount(h(Fragment, null, h(page.default), h(ui.ConfirmHost), h(ui.ContextMenuHost)));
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
    expect(rows().slice(0, 2)).toEqual([['provider-model-row', 'Modelqwen3-coder'], ['provider-key-row', 'Klucz APIBrak kluczaDodaj klucz']]);
    await click('provider-api-key-add');
    await fill('provider-api-key', 'k');
    secretNames.mockResolvedValue(['ENDPOINT_API_KEY']);
    await click('provider-api-key-save');
    expect(find('provider-key-row').textContent).toBe('Klucz APIKlucz zapisanyUsuń klucz');
    expect(setSecret).toHaveBeenCalledWith('endpoint-local', 'ENDPOINT_API_KEY', 'k');
    await unmount();
  });
});
