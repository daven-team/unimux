// @vitest-environment jsdom
// 1.3.0: the windows that install a program or sign in to it say what happens in plain words. The command runs in a terminal out
// of sight, which is one press away and opens by itself when only the user can go on. With the real terminals.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { typedInstallCommand } from '../src/shared/cliInstall';
import { defaultState, updateSettings } from '../src/shared/state';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

const COMMAND = 'npm.cmd install -g @openai/codex';
const TYPED = typedInstallCommand(COMMAND, 'powershell');
const providers = { update: vi.fn(), signIn: vi.fn(), cancelSignIn: vi.fn(), list: async () => [], secretNames: async () => [] };
const calls = {
  makeMainAccount: vi.fn(), startInstall: vi.fn(), cancelInstall: vi.fn(), installOptions: vi.fn(), startLogin: vi.fn(), cancelLogin: vi.fn(), openExternal: vi.fn(), clipboardWrite: vi.fn() };
const listeners = new Map<string, Set<(arg: never) => void>>();

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let h: any; let store: any; let terminals: any; let Modals: any;
let mounted: Mounted | null = null;
let focus: any; let paste: any; let ui: any;

beforeAll(async () => {
  const mc: Record<string, unknown> = {
    platform: 'win32', getUsage: async () => ({ providers: [] }), applyStateEdit: () => new Promise(() => undefined), installCurrent: async () => null,
    on: (channel: string, cb: (arg: never) => void) => {
      const set = listeners.get(channel) ?? new Set();
      listeners.set(channel, set.add(cb));
      return () => set.delete(cb);
    },
    ...calls, providers,
  };
  vi.stubGlobal('mc', new Proxy(mc, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  h = (await import('react')).createElement;
  store = await import(/* @vite-ignore */ `${base}store`);
  ui = await import(/* @vite-ignore */ `${base}ui`);
  ({ terminals } = await import(/* @vite-ignore */ `${base}terminals/TerminalManager`));
  ({ Modals } = await import(/* @vite-ignore */ `${base}components/Modals`));
}, 60000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  calls.startInstall.mockResolvedValue({ ok: true, sessionId: 'i', ptyId: 'install:i', command: COMMAND });
  calls.installOptions.mockResolvedValue({ cli: 'codex', options: [{ method: 'npm', command: COMMAND }] });
  calls.startLogin.mockResolvedValue({ ok: true, sessionId: 'l', ptyId: 'auth:l' });
  providers.update.mockResolvedValue({ ok: true, sessionId: 'i2', ptyId: 'install:i2', command: COMMAND });
  providers.signIn.mockResolvedValue({ ok: true, sessionId: 's', ptyId: 'auth:s' });
  focus = vi.spyOn(terminals, 'focus');
  paste = vi.spyOn(terminals, 'paste').mockImplementation(() => undefined);
  store.useStore.setState({ s: updateSettings(defaultState('win32'), { language: 'pl', trustedLinkHosts: ['github.com'] }) });
  store.setUi({ install: null, modal: null, dialog: null });
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const tid = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (id: string) => act(async () => { tid(id)!.click(); });
const run = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const emit = (channel: string, arg: unknown) => act(async () => { for (const cb of [...(listeners.get(channel) ?? [])]) cb(arg as never); });
/** The command prints; then the screen rests long enough to be read. */
const prints = async (pty: string, text: string, rest = 1000) => {
  const entry = terminals.entries.get(pty);
  entry.term.write(text.replace(/\n/g, '\r\n'));
  entry.outputAt = performance.now();
  await run(rest);
};
const text = (id: string) => tid(id)!.textContent!;
const open = async (state: object) => {
  mounted ??= await mount(h(Modals));
  await act(async () => { store.setUi(state); });
  await run(0);
};

describe('the window of an install', () => {
  const PROMPT = `Loading personal and system profiles took 900ms.\nPS C:\\Users\\me> ${TYPED}\n`;
  const update = () => {
    terminals.ensure('install:u', {});
    return open({ install: { cli: 'codex', locked: true, update: { sessionId: 'u', ptyId: 'install:u', command: COMMAND, from: '0.161.0', to: '0.180.0' } } });
  };

  it('says what happens and shows neither the terminal nor the command, whatever the shell prints', async () => {
    await update();
    await prints('install:u', PROMPT);
    expect(text('install-status')).toBe('Aktualizuję Codex…Z wersji 0.161.0 do 0.180.0');
    expect([tid('command-bar')!.getAttribute('role'), tid('command-bar')!.getAttribute('aria-valuenow')]).toEqual(['progressbar', null]);
    expect([tid('auth-terminal'), tid('install-step'), tid('command-ask'), tid('install-long')]).toEqual([null, null, null, null]);
    for (const part of ['npm.cmd', 'AJZ', 'PS C:', 'profiles']) expect(text('dialog-install')).not.toContain(part);
    await prints('install:u', 'Downloading https://x.y/codex.msi\n');
    expect(tid('install-step')!.dataset.step).toBe('download');
    // The step is not in the announced part.
    expect(tid('install-step')!.closest('[role="status"]')).toBeNull();
    await run(45_000);
    expect(text('install-long')).toContain('To nadal trwa.');
    await prints('install:u', '__AJZ_DONE__0\n');
    expect(tid('install-step')!.dataset.step).toBe('check');
    vi.useRealTimers(); // axe waits with them
    expect(await axeViolations(tid('dialog-install')!)).toEqual([]);
  });

  it('has the command and the whole output behind a link, by keyboard and also after the end', async () => {
    await open({ install: { cli: 'codex', locked: false } });
    expect(text('dialog-install')).not.toContain(COMMAND);
    await click('install-command');
    expect(text('dialog-install')).toContain(COMMAND);
    await click('dialog-install-install');
    await run(0);
    const entry = terminals.entries.get('install:i');
    expect([entry.term.cols, entry.term.rows]).toEqual([100, 28]);
    await prints('install:i', `${PROMPT}first line\nlast line\n`);
    // The button that started it is gone; the keyboard is still in the window.
    expect(tid('dialog-install')!.contains(document.activeElement)).toBe(true);
    await emit('install:state', { sessionId: 'i', status: 'failed', reason: 'network' });
    expect([tid('command-bar'), tid('auth-terminal')]).toEqual([null, null]);
    expect(tid('install-status')!.querySelector('[role="alert"]')!.textContent).toContain('Nie udało się pobrać instalatora.');
    expect(tid('install-status')!.getAttribute('role')).toBeNull();
    const toggle = tid('command-details') as HTMLButtonElement;
    expect([toggle.tagName, toggle.getAttribute('aria-expanded'), toggle.textContent]).toEqual(['BUTTON', 'false', 'Pokaż szczegóły']);
    await click('command-details');
    expect([tid('command-details')!.getAttribute('aria-expanded'), tid('command-details')!.textContent]).toEqual(['true', 'Ukryj szczegóły']);
    expect(tid('auth-terminal')!.childElementCount).toBeGreaterThan(0);
    expect(text('dialog-install')).toContain(COMMAND);
    const shown = terminals.readScreen('install:i').rows.map((row: { text: string }) => row.text);
    expect(shown).toEqual(expect.arrayContaining(['first line', 'last line']));
    expect(focus).not.toHaveBeenCalled();
    await click('command-details');
    expect(tid('auth-terminal')).toBeNull();
  });

  it('opens the terminal by itself when the command waits for the user, once for each question', async () => {
    await update();
    await prints('install:u', `${PROMPT}[sudo] password for me: `);
    expect([tid('command-ask')!.dataset.ask, !!tid('auth-terminal'), tid('command-bar')]).toEqual(['password', true, null]);
    expect(text('command-ask')).toContain('Program prosi o hasło.');
    expect(focus.mock.calls).toEqual([['install:u']]);
    // Closed by the user: the same question does not open it again, the next one does.
    await click('command-details');
    await run(5000);
    expect(tid('auth-terminal')).toBeNull();
    await prints('install:u', '\nDo you want to continue? [Y/n] ');
    expect([tid('command-ask')!.dataset.ask, !!tid('auth-terminal'), focus.mock.calls.length]).toEqual(['question', true, 2]);
    // Nobody answers for the user.
    expect(paste).not.toHaveBeenCalled();
  });

  it('brings the terminal into view when it opens and when a new question moves it', async () => {
    const shown = vi.fn();
    Element.prototype.scrollIntoView = function (this: Element, options) { shown(this.getAttribute('data-testid'), options); };
    try {
      await update();
      await prints('install:u', PROMPT);
      await click('command-details');
      expect(shown.mock.calls).toEqual([['auth-terminal', { block: 'nearest' }]]);
      shown.mockClear();
      await prints('install:u', '\nDo you want to continue? [Y/n] ');
      expect(shown.mock.calls).toEqual([['auth-terminal', { block: 'nearest' }]]);
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it('does not ask for a password again that was typed, and says less when only the silence asks', async () => {
    await update();
    await prints('install:u', `${PROMPT}Password: `);
    await click('command-details');
    await prints('install:u', '\n', 30_000);
    expect([tid('command-ask'), tid('auth-terminal'), !!tid('command-bar'), focus.mock.calls.length]).toEqual([null, null, true, 1]);
    await prints('install:u', "Username for 'https://github.com': ", 9000);
    expect([tid('command-ask')!.dataset.ask, !!tid('auth-terminal'), !!tid('command-bar')]).toEqual(['maybe', true, true]);
  });

  it('does not call a version new that was there before', async () => {
    await update();
    await emit('install:state', { sessionId: 'u', status: 'succeeded', version: '0.161.0' });
    expect(text('install-status')).toBe('Aktualizator nie znalazł nowszej wersji. Nadal masz Codex 0.161.0.');
  });

  it('tries a failed update again and keeps the first result when that is refused', async () => {
    await update();
    await emit('install:state', { sessionId: 'u', status: 'failed', reason: 'exit' });
    providers.update.mockResolvedValueOnce({ ok: false, error: 'running' });
    await click('dialog-install-retry');
    expect(text('dialog-install')).toContain('Aktualizacja nie powiodła się');
    expect(text('dialog-install')).toContain('Zatrzymaj działające sesje Codex i spróbuj ponownie.');
    await click('dialog-install-retry');
    await run(0);
    expect([providers.update.mock.calls, tid('install-status')!.dataset.state, terminals.entries.has('install:u')]).toEqual([[['codex'], ['codex']], 'running', false]);
    await emit('install:state', { sessionId: 'i2', status: 'succeeded', version: '0.180.0' });
    expect(text('install-status')).toBe('Zaktualizowano Codex do 0.180.0');
  });
});

describe('the window of a Claude or Codex sign-in', () => {
  const URL = 'https://claude.com/cai/oauth/authorize?code=true&state=abc';
  const claude = () => open({ modal: { kind: 'auth', provider: 'claude', target: { type: 'main' } } });
  const OUTPUT = `Opening browser to sign in…\nIf the browser didn't open, visit: ${URL}\nPaste code here if prompted > `;

  it('sends to the browser, opens the page again and passes the code on', async () => {
    await claude();
    expect(text('dialog-auth-status')).toBe('Uruchamiam logowanie…');
    await prints('auth:l', OUTPUT);
    expect(text('dialog-auth-status')).toBe('Dokończ logowanie w przeglądarce');
    expect(tid('auth-terminal')).toBeNull();
    expect(text('dialog-auth')).not.toContain('https://');
    await click('signin-open-page');
    expect(calls.openExternal.mock.calls).toEqual([[URL]]);
    const input = tid('signin-code') as HTMLInputElement;
    expect((tid('signin-code-send') as HTMLButtonElement).disabled).toBe(true);
    await typeInto(input, ' abc#\ndef ');
    await act(async () => { tid('signin-code-send')!.focus(); });
    await click('signin-code-send');
    expect(document.activeElement).toBe(input);
    expect(paste.mock.calls).toEqual([['auth:l', 'abc#def', true, { focus: false }]]);
    expect([input.value, input.getAttribute('aria-invalid')]).toEqual(['', null]);
    await prints('auth:l', '\nInvalid code\nPaste code here if prompted > ');
    expect([input.getAttribute('aria-invalid'), text('dialog-auth').includes('Program poprosił o kod jeszcze raz.')]).toEqual(['true', true]);
    await run(20_000);
    expect(tid('auth-terminal')).toBeNull();
    vi.useRealTimers(); // axe waits with them
    expect(await axeViolations(tid('dialog-auth')!)).toEqual([]);
  });

  it('a program that is not there yet is a first step with its button, and the sign-in follows the install by itself', async () => {
    calls.startLogin.mockResolvedValue({ ok: false, error: 'cliMissing' });
    await claude();
    expect(text('dialog-auth-status')).toBe('Najpierw zainstaluj Claude Code.');
    expect(tid('dialog-auth')!.querySelectorAll('.ui-callout, [role="alert"]')).toHaveLength(0);
    calls.installOptions.mockResolvedValue({ cli: 'claude', options: [{ method: 'npm', command: COMMAND }] });
    calls.startLogin.mockResolvedValue({ ok: true, sessionId: 'l', ptyId: 'auth:l' });
    await click('dialog-auth-install');
    await run(0);
    await click('dialog-install-install');
    await emit('install:state', { sessionId: 'i', status: 'succeeded', version: '2.1.0' });
    expect(text('dialog-install')).toContain('Za chwilę uruchomi się logowanie…');
    // It starts by itself: no button beside it says the opposite.
    expect(tid('dialog-install-login')).toBeNull();
    await run(1500);
    expect(tid('dialog-install')).toBeNull();
    expect(text('dialog-auth-status')).toBe('Uruchamiam logowanie…');
  });

  it('asks in plain words whether Claude Code should use the account that was added', async () => {
    await open({ modal: { kind: 'auth', provider: 'claude', target: { type: 'new' } } });
    await emit('auth:state', { sessionId: 'l', status: 'success', email: 'new@example.com', offerMain: true, recordId: 'r' });
    expect(text('dialog-auth-status')).toBe('Dodano konto new@example.com. Używać go w Claude Code?');
    expect([text('dialog-auth-make-main'), text('dialog-auth-cancel')]).toEqual(['Używaj tego konta', 'Nie teraz']);
    // What follows the click speaks the same way, never of a "main" account.
    const said = () => ui.toastRows().at(-1).text;
    const answers: [object, string][] = [
      [{ ok: false, error: 'invalid' }, 'Nie udało się zmienić konta w Claude Code.'],
      [{ ok: false, error: 'sameAccount' }, 'Claude Code już używa tego konta (new@example.com).'],
      [{ ok: false, error: 'locked' }, 'Claude Code właśnie odnawia logowanie. Spróbuj ponownie za kilka sekund.'],
      [{ ok: false, error: 'dead' }, 'Logowanie konta new@example.com wygasło. Zaloguj się do niego ponownie na stronie Użycie.'],
      [{ ok: true, email: 'new@example.com' }, 'Claude Code używa teraz konta new@example.com'],
    ];
    for (const [answer, words] of answers) {
      calls.makeMainAccount.mockResolvedValueOnce(answer);
      await click('dialog-auth-make-main');
      expect(said()).toBe(words);
    }
    expect(store.getUi().modal).toBeNull();
  });

  it('names the account that Claude Code uses already', async () => {
    await claude();
    await emit('auth:state', { sessionId: 'l', status: 'duplicate', email: 'a@example.com', duplicateOf: 'main' });
    expect(text('dialog-auth-status')).toBe('Claude Code już używa tego konta (a@example.com).');
  });

  it('says at once that the command ended, and takes no code any more', async () => {
    await claude();
    await prints('auth:l', OUTPUT);
    await typeInto(tid('signin-code') as HTMLInputElement, 'wrong');
    await click('signin-code-send');
    await prints('auth:l', 'wrong\nInvalid code\n');
    await emit('auth:state', { sessionId: 'l', status: 'failed', error: 'exited' });
    expect(text('dialog-auth-status')).toBe('Program zakończył logowanie bez powodzenia. Spróbuj ponownie albo sprawdź w szczegółach, co napisał.');
    expect([tid('signin-code'), tid('command-bar'), !!tid('dialog-auth-retry')]).toEqual([null, null, true]);
    await click('command-details');
    expect(text('dialog-auth')).toContain('claude auth login --claudeai');
    expect(terminals.readScreen('auth:l').rows.map((row: { text: string }) => row.text)).toContain('Invalid code');
  });

  it('goes on when Esc is pressed in the field for the code', async () => {
    await claude();
    await prints('auth:l', OUTPUT);
    await press(tid('signin-code')!, 'Escape');
    expect([store.getUi().modal !== null, calls.cancelLogin.mock.calls]).toEqual([true, []]);
    await click('dialog-auth-cancel');
    expect([store.getUi().modal, calls.cancelLogin.mock.calls]).toEqual([null, [['l']]]);
  });

  it('asks before it opens a page that is not a known sign-in page of the provider', async () => {
    const other = 'https://claude.com.example.com/cai/oauth/authorize?code=true&state=abc';
    await claude();
    await prints('auth:l', OUTPUT.replace(URL, other));
    await click('signin-open-page');
    expect([store.getUi().dialog !== null, calls.openExternal.mock.calls]).toEqual([true, []]);
    await act(async () => { store.getUi().dialog.onChoose('open', false); });
    expect(calls.openExternal.mock.calls).toEqual([[other]]);
  });

  it('asks about a page of this computer once, until its address is trusted', async () => {
    const { confirmTerminalLink } = await import(/* @vite-ignore */ '../src/renderer/src/' + 'terminalLinks');
    const local = 'http://localhost:9000/delete-all?confirm=1';
    act(() => { confirmTerminalLink(local); });
    expect([store.getUi().dialog !== null, calls.openExternal.mock.calls]).toEqual([true, []]);
    await act(async () => { store.getUi().dialog.onChoose('open', true); });
    expect([calls.openExternal.mock.calls, store.getS().settings.trustedLinkHosts]).toEqual([[[local]], expect.arrayContaining(['localhost:9000'])]);
    await act(async () => { await confirmTerminalLink('http://localhost:9000/'); });
    expect([store.getUi().dialog, calls.openExternal.mock.calls.length]).toEqual([null, 2]);
  });

  it('opens the terminal when no page shows up, and tries again after a failure', async () => {
    await claude();
    await prints('auth:l', 'something new\n');
    await run(10_000);
    expect(tid('auth-terminal')).toBeNull();
    await run(3000);
    expect([!!tid('auth-terminal'), !!tid('signin-lost'), tid('signin-code'), focus.mock.calls]).toEqual([true, true, null, [['auth:l']]]);
    expect(text('dialog-auth-status')).toBe('Dokończ logowanie w terminalu');
    await emit('auth:state', { sessionId: 'l', status: 'failed' });
    calls.startLogin.mockResolvedValue({ ok: true, sessionId: 'l2', ptyId: 'auth:l2' });
    await click('dialog-auth-retry');
    await run(0);
    expect([calls.cancelLogin.mock.calls, calls.startLogin.mock.calls.length, tid('dialog-auth-status')!.dataset.state]).toEqual([[['l']], 2, 'wait']);
  });
});

describe('the window of another sign-in', () => {
  const signIn = (provider: string, method = 0) => open({ modal: { kind: 'providerSignIn', provider, method } });

  it('shows the code to type on the page, large and with a copy button', async () => {
    await signIn('grok', 1);
    await prints('auth:s', 'To authenticate, visit https://github.com/login/device and enter code 1A2B-3C4D.\nWaiting for authorization...');
    expect([text('provider-signin-status'), text('signin-device-code')]).toEqual(['Wpisz ten kod w przeglądarce 1A2B-3C4D', '1A2B-3C4D']);
    expect(document.getElementById(tid('signin-copy-code')!.getAttribute('aria-describedby')!)).toBe(tid('signin-device-code'));
    expect([tid('provider-signin-terminal'), tid('signin-code')]).toEqual([null, null]);
    await click('signin-copy-code');
    expect(calls.clipboardWrite).toHaveBeenCalledWith('1A2B-3C4D');
    await click('signin-open-page');
    expect(calls.openExternal.mock.calls).toEqual([['https://github.com/login/device']]);
  });

  it('keeps the field for the code while the program answers, redraws and asks again', async () => {
    await signIn('devin', 1);
    await prints('auth:s', 'Open https://x.y/login?state=1 in your browser\nEnter the authorization code: ', 15_000);
    const input = tid('signin-code') as HTMLInputElement;
    await typeInto(input, 'half');
    await prints('auth:s', '\x1b[0m', 100);
    await run(400);
    expect([tid('signin-code'), input.value]).toEqual([input, 'half']);
    await typeInto(input, 'ABC123');
    await click('signin-code-send');
    expect(paste.mock.calls).toEqual([['auth:s', 'ABC123', true, { focus: false }]]);
    await prints('auth:s', 'ABC123\nChecking');
    expect(text('provider-signin-status')).toBe('Dokończ logowanie w przeglądarce');
    expect(text('dialog-provider-signin')).toContain('Kod wysłany.');
    expect([tid('signin-lost'), tid('provider-signin-terminal'), tid('signin-device-code')]).toEqual([null, null, null]);
    await prints('auth:s', '\nInvalid code\nEnter the authorization code: ');
    expect([tid('signin-code'), input.getAttribute('aria-invalid')]).toEqual([input, 'true']);
  });

  it('never says that the window closes itself for a program that has to be closed', async () => {
    await signIn('kimi');
    await prints('auth:s', 'Open https://auth.kimi.com/device and enter code 1A2B-3C4D\n');
    expect(text('provider-signin-status')).toContain('Dokończ logowanie w terminalu');
    expect(text('dialog-provider-signin')).toContain('Wpisz /login w terminalu, dokończ logowanie i zamknij program.');
    expect(text('dialog-provider-signin')).not.toContain('Okno zamknie się samo');
    expect([!!tid('provider-signin-terminal'), text('signin-device-code'), !!tid('signin-open-page')]).toEqual([true, '1A2B-3C4D', true]);
  });

  it('opens the terminal at once for a program that asks there', async () => {
    await signIn('opencode');
    expect([!!tid('provider-signin-terminal'), focus.mock.calls]).toEqual([true, [['auth:s']]]);
    expect(text('dialog-provider-signin')).toContain('Wybierz sposób logowania w terminalu poniżej.');
    // While it runs Esc is the program's; Shift+Tab leaves the terminal.
    await press(tid('provider-signin-terminal')!, 'Escape');
    expect(store.getUi().modal).not.toBeNull();
    const seen = vi.fn();
    tid('provider-signin-terminal')!.firstElementChild!.addEventListener('keydown', seen);
    await press(tid('provider-signin-terminal')!.firstElementChild!, 'Tab', { shiftKey: true });
    expect(seen).not.toHaveBeenCalled();
    await press(tid('provider-signin-terminal')!.firstElementChild!, 'Tab');
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('keeps codes and keys out of the reason of a failure', async () => {
    await signIn('grok');
    await emit('providers:signin', { sessionId: 's', provider: 'grok', phase: 'failed', message: 'denied: https://x.y/cb?code=SECRET1&state=S2 sk-ant-api03-SECRET2SECRET2SECRET2SECRET2' });
    expect(text('provider-signin-status')).toContain('Logowanie nie powiodło się: denied: https://x.y/cb');
    expect(document.body.textContent).not.toContain('SECRET');
  });
});
