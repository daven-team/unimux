// @vitest-environment jsdom
// Sign-in and sign-out of the providers beyond Claude and Codex (PR-4c): the buttons of the detail page and the window.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstallState } from '../src/shared/cliInstall';
import type { ProviderSignInStart, ProviderSignInState, ProviderView } from '../src/shared/providers';
import { providerSignInMethods } from '../src/shared/providers';
import { defaultState, updateSettings } from '../src/shared/state';
import { axeViolations, mount, typeInto, type Mounted } from './helpers/dom';

const signIn = vi.fn<(id: string, method: number) => Promise<ProviderSignInStart>>();
const cancelSignIn = vi.fn<(session: string) => void>();
const signOut = vi.fn<(id: string) => Promise<{ ok: boolean; error?: string }>>();
const setSecret = vi.fn<(id: string, name: string, value: string | null) => Promise<{ ok: boolean }>>();
const secretNames = vi.fn<(id: string) => Promise<string[]>>();
const list = vi.fn<() => Promise<ProviderView[]>>();
const onChecked = vi.fn(async () => undefined);
const listeners = new Map<string, Set<(arg: never) => void>>();

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let h: any; let Fragment: any; let store: any; let ui: any; let terminals: any; let ProviderDetail: any; let Modals: any; let openProviderSignIn: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  const mc: Record<string, unknown> = {
    platform: 'win32', getUsage: async () => ({ providers: [] }), applyStateEdit: () => new Promise(() => undefined),
    on: (channel: string, cb: (arg: never) => void) => {
      const set = listeners.get(channel) ?? new Set();
      listeners.set(channel, set.add(cb));
      return () => set.delete(cb);
    },
    installOptions: async () => ({ cli: 'qwen', options: [{ method: 'npm', command: 'npm x' }] }), installCurrent: async () => null,
    startInstall: async () => ({ ok: true, sessionId: 'i', ptyId: 'install:i' }), cancelInstall: () => undefined,
    providers: { signIn, cancelSignIn, signOut, setSecret, secretNames, list },
  };
  vi.stubGlobal('mc', new Proxy(mc, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  ({ createElement: h, Fragment } = await import('react'));
  store = await import(/* @vite-ignore */ `${base}store`);
  ui = await import(/* @vite-ignore */ `${base}ui`);
  ({ terminals } = await import(/* @vite-ignore */ `${base}terminals/TerminalManager`));
  ({ Modals } = await import(/* @vite-ignore */ `${base}components/Modals`));
  ({ ProviderDetail } = await import(/* @vite-ignore */ `${base}providers/ProviderDetail`));
  ({ openProviderSignIn } = await import(/* @vite-ignore */ `${base}providers/signIn`));
  for (const name of ['ensure', 'attach', 'detach', 'focus', 'dispose']) vi.spyOn(terminals, name).mockImplementation(() => undefined);
}, 60000);

beforeEach(() => {
  signIn.mockReset().mockResolvedValue({ ok: true, sessionId: 's', ptyId: 'auth:qwen:s' });
  cancelSignIn.mockReset();
  signOut.mockReset().mockResolvedValue({ ok: true });
  setSecret.mockReset().mockResolvedValue({ ok: true });
  secretNames.mockReset().mockResolvedValue([]);
  list.mockReset().mockResolvedValue([]);
  onChecked.mockClear();
  terminals.dispose.mockClear();
  ui.clearToasts();
  store.useStore.setState({ s: updateSettings(defaultState('win32'), {
    language: 'pl',
    customProviders: [{ id: 'custom-gw', name: 'GW', command: 'gw', args: [], env: [], mode: 'cli', loginCommand: 'gw login' }],
    endpoints: [{ id: 'endpoint-lab', name: 'Lab', baseUrl: 'http://127.0.0.1:1/v1', api: 'openai', model: 'm', runsIn: 'opencode', secretEnv: ['K'] }],
  }) });
  store.setUi({ install: null, modal: null });
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.useRealTimers();
});

const tid = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null) => act(async () => (el as HTMLElement).click());
const emit = (channel: string, arg: unknown) => act(async () => { for (const cb of [...(listeners.get(channel) ?? [])]) cb(arg as never); });
const phase = (state: Partial<ProviderSignInState>) => emit('providers:signin', { sessionId: 's', provider: 'qwen', phase: 'running', ...state });
const toasts = () => ui.toastRows().map((t: { text: string }) => t.text);
const detail = async (id: string, patch: Partial<ProviderView> = {}) => {
  await mounted?.unmount();
  const view: ProviderView = { id, displayName: id, status: 'connected', enabled: true, signedIn: null, agentReady: false, installMethods: [], runningSessions: 0, ...patch };
  mounted = await mount(h(Fragment, null, h(ProviderDetail, { view, onBack: () => undefined, onChecked }), h(Modals), h(ui.ConfirmHost), h(ui.ContextMenuHost)));
};
const dialog = async (id: string, method?: number) => {
  mounted = await mount(h(Modals));
  await act(async () => openProviderSignIn(id, method));
};

describe('the buttons of the detail page', () => {
  it('a provider with one method signs in at once, one with several asks in a menu', async () => {
    await detail('qwen', { signedIn: false, status: 'signInNeeded' });
    expect(tid('provider-signin-qwen')!.textContent).toBe('Zaloguj się');
    await click(tid('provider-signin-qwen'));
    expect(signIn.mock.calls).toEqual([['qwen', 0]]);
    await act(async () => store.closeModal());
    expect(onChecked).toHaveBeenCalled();
    await detail('grok', { signedIn: true });
    expect(tid('provider-signin-grok')).toBeNull();
    await click(tid('provider-more'));
    expect(tid('provider-signin-grok')!.textContent).toBe('Zaloguj ponownie');
    await click(tid('provider-signin-grok'));
    // The key has a row of its own on the page.
    expect([0, 1, 2].map((i) => tid(`provider-signin-method-${i}`)?.textContent)).toEqual(['Logowanie w przeglądarce', 'Logowanie kodem w przeglądarce', undefined]);
    await click(tid('provider-signin-method-1'));
    expect(signIn).toHaveBeenLastCalledWith('grok', 1);
  });

  it('are left out where there is nothing to sign in to', async () => {
    const shown = (id: string) => [!!tid(`provider-signin-${id}`), !!tid(`provider-signout-${id}`)];
    await detail('qwen', { status: 'notInstalled' });
    expect(shown('qwen')).toEqual([false, false]);
    await detail('qwen', { enabled: false, status: 'disabled' });
    expect(shown('qwen')).toEqual([false, false]);
    await detail('endpoint-lab', { signedIn: true });
    expect(shown('endpoint-lab')).toEqual([false, false]);
    await detail('custom-gw');
    expect(shown('custom-gw')).toEqual([true, false]);
    await detail('opencode');
    expect(shown('opencode')).toEqual([true, false]);
    await detail('cursor', { signedIn: false });
    expect(shown('cursor')).toEqual([true, false]);
    await detail('claude', { signedIn: true });
    expect(shown('claude')).toEqual([false, false]);
    await detail('claude', { signedIn: false });
    await act(async () => { tid('provider-signin-claude')!.click(); });
    expect(store.getUi().modal).toEqual({ kind: 'auth', provider: 'claude', target: { type: 'main' } });
  });

  it('signs out only after a confirmation, and a stored key takes the place of the account', async () => {
    await detail('cursor', { signedIn: true });
    await click(tid('provider-signout-cursor'));
    expect(document.body.textContent).toContain('Wylogować z cursor?');
    expect(document.body.textContent).toContain('To samo logowanie działa w terminalu');
    await click(tid('confirm-cancel'));
    expect(signOut).not.toHaveBeenCalled();
    await click(tid('provider-signout-cursor'));
    await click(tid('confirm-ok'));
    expect(signOut).toHaveBeenCalledWith('cursor');
    expect(toasts()).toEqual(['Wylogowano z cursor']);

    secretNames.mockResolvedValue(['XAI_API_KEY']);
    await detail('grok', { signedIn: true });
    expect(tid('provider-account')!.textContent).toBe('KontoNieużywane');
    expect(tid('provider-key-row')!.textContent).toContain('Klucz działa zamiast konta.');
    secretNames.mockResolvedValue([]);
    signOut.mockResolvedValue({ ok: false, error: 'failed' });
    await detail('cursor', { signedIn: true });
    await click(tid('provider-signout-cursor'));
    await click(tid('confirm-ok'));
    expect(toasts()).toContain('Nie udało się wylogować z cursor');
  });
});

describe('the sign-in window', () => {
  it('of a program that signs in inside itself shows its terminal, the hint and the result, then closes', async () => {
    vi.useFakeTimers();
    await dialog('qwen', 0);
    expect(terminals.ensure).toHaveBeenLastCalledWith('auth:qwen:s', { fontSize: 13, agent: false, cols: 100, rows: 28 });
    expect(tid('provider-signin-terminal')).not.toBeNull();
    expect(tid('dialog-provider-signin')!.textContent).toContain('Wpisz /auth w terminalu');
    await phase({ sessionId: 'other', phase: 'failed' });
    expect(tid('provider-signin-status')!.dataset.phase).toBe('running');
    await phase({ phase: 'done' });
    expect(tid('provider-signin-status')!.textContent).toContain('Zalogowano do Qwen Code');
    await act(async () => { vi.advanceTimersByTime(1200); });
    expect(store.getUi().modal).toBeNull();
    expect(terminals.dispose).toHaveBeenCalledWith('auth:qwen:s');
  });

  it('cancels a sign-in that runs, also one that starts after the window closed', async () => {
    await dialog('qwen', 0);
    await click(tid('provider-signin-cancel'));
    expect(cancelSignIn.mock.calls).toEqual([['s']]);
    // The X does the same, as in the window of Claude and Codex.
    cancelSignIn.mockClear();
    await act(async () => openProviderSignIn('qwen', 0));
    await click(tid('dialog-provider-signin-close'));
    expect([store.getUi().modal, cancelSignIn.mock.calls]).toEqual([null, [['s']]]);
    let answer: (start: ProviderSignInStart) => void = () => undefined;
    signIn.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await act(async () => openProviderSignIn('qwen', 0));
    await act(async () => store.closeModal());
    await act(async () => answer({ ok: true, sessionId: 'late', ptyId: 'auth:qwen:late' }));
    expect(cancelSignIn).toHaveBeenLastCalledWith('late');
  });

  it('says why it failed and tries again', async () => {
    signIn.mockResolvedValueOnce({ ok: false, error: 'unavailable' });
    await dialog('antigravity', 0);
    expect(tid('provider-signin-status')!.textContent).toContain('Ten sposób logowania nie jest teraz dostępny.');
    const footer = tid('provider-signin-retry')!.parentElement!;
    expect([...footer.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Zamknij', 'Spróbuj ponownie']);
    signIn.mockResolvedValue({ ok: true, sessionId: 's', headless: true });
    await click(tid('provider-signin-retry'));
    expect(tid('provider-signin-terminal')).toBeNull();
    await phase({ provider: 'antigravity', phase: 'browserOpened' });
    expect(tid('provider-signin-status')!.textContent).toContain('Dokończ logowanie w przeglądarce');
    await phase({ provider: 'antigravity', phase: 'timeout' });
    expect(tid('provider-signin-status')!.textContent).toContain('Logowanie przerwane po 10 minutach');
    await phase({ provider: 'antigravity', phase: 'failed', message: 'denied' });
    expect(tid('provider-signin-status')!.textContent).toContain('Logowanie nie powiodło się: denied');
  });

  it('saves an API key in the vault and never starts a session for it', async () => {
    await dialog('grok');
    expect(await axeViolations(tid('dialog-provider-signin')!)).toEqual([]);
    await click(tid('provider-signin-choose-2'));
    expect(tid('dialog-provider-signin')!.textContent).toContain('XAI_API_KEY');
    setSecret.mockRejectedValueOnce(new Error('xai-SECRET'));
    await typeInto(tid('provider-key') as HTMLInputElement, ' xai-SECRET ');
    await click(tid('provider-key-save'));
    expect(tid('dialog-provider-signin')!.textContent).toContain('Nie udało się zapisać sekretu. Spróbuj ponownie.');
    expect(document.body.textContent).not.toContain('xai-SECRET');
    await click(tid('provider-key-save'));
    expect(setSecret).toHaveBeenLastCalledWith('grok', 'XAI_API_KEY', 'xai-SECRET');
    expect([store.getUi().modal, toasts()]).toEqual([null, ['Zapisano klucz API']]);
    expect(signIn).not.toHaveBeenCalled();
  });
});

describe('after an install', () => {
  const install = async (cli = 'qwen') => {
    mounted = await mount(h(Modals));
    await act(async () => store.setUi({ install: { cli, locked: false } }));
    await click(tid('dialog-install-install'));
    const done: InstallState = { sessionId: 'i', ptyId: 'install:i', cli, method: 'npm', command: 'npm x', status: 'succeeded', version: '1.0.0' } as never;
    await emit('install:state', done);
  };

  it('the sign-in of the provider comes next', async () => {
    await install();
    await click(tid('dialog-install-login'));
    expect(store.getUi().install).toBeNull();
    expect(signIn).toHaveBeenCalledWith('qwen', 0);
  });

  it('unless it is signed in already', async () => {
    list.mockResolvedValue([{ id: 'qwen', signedIn: true } as ProviderView]);
    await install();
    expect(tid('dialog-install-login')).toBeNull();
  });

  it('is only an offer where free models work without an account', async () => {
    await install('opencode');
    expect(tid('install-free')!.textContent).toBe('Możesz zaczynać: darmowe modele działają bez konta.');
    expect(tid('dialog-install-login')!.className).not.toContain('ui-button--primary');
  });
});

it('lists the methods of built-ins and own commands, none for an endpoint', () => {
  const customs = store.getS().settings.customProviders;
  expect(providerSignInMethods('custom-gw', customs)).toEqual([{ kind: 'terminal', command: 'gw login', hint: null, keyEnv: null }]);
  expect([providerSignInMethods('custom-other', customs), providerSignInMethods('endpoint-lab', customs)]).toEqual([[], []]);
  expect(providerSignInMethods('mistral').map((m) => m.kind)).toEqual(['acpAuthenticate', 'cliCommand']);
});
