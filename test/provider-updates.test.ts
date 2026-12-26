// @vitest-environment jsdom
// Updates of the provider programs: the button and notes of the detail page, "Aktualizuj wszystkie" and the install window
// while it shows an update (PR-4b).
import { act } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstallStartResult } from '../src/shared/cliInstall';
import type { ProviderView } from '../src/shared/providers';
import { defaultState, updateSettings } from '../src/shared/state';
import { mount } from './helpers/dom';

const v = (id: string, displayName: string, patch: Partial<ProviderView> = {}): ProviderView =>
  ({ id, displayName, status: 'connected', version: '1.0.0', enabled: true, signedIn: null, agentReady: false, installMethods: [], runningSessions: 0, updatable: true, ...patch });

const list = vi.fn<() => Promise<ProviderView[]>>();
const latest = vi.fn<(id?: string, force?: boolean) => Promise<object>>();
const updateOne = vi.fn<(id: string) => Promise<InstallStartResult>>();
const updateAll = vi.fn<() => Promise<{ queued: string[]; skipped: string[] }>>();
const installCurrent = vi.fn<() => Promise<object | null>>();
const installOptions = vi.fn<(id: string) => Promise<object | null>>();
const cancelInstall = vi.fn<(id: string) => void>();
const handlers = new Map<string, Set<(...args: any[]) => void>>();
const emit = (channel: string, arg: unknown) => act(async () => { for (const cb of [...(handlers.get(channel) ?? [])]) cb(arg); });

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let h: any; let page: any; let store: any; let ui: any; let InstallModal: any;
beforeAll(async () => {
  const mc: Record<string, unknown> = {
    platform: 'win32',
    providers: { list, latest, onDisk: async () => [], update: updateOne, updateAll, secretNames: async () => [] },
    installCurrent, installOptions, cancelInstall,
    getUsage: () => new Promise(() => undefined),
    applyStateEdit: () => new Promise(() => undefined),
    on: (channel: string, cb: (...args: unknown[]) => void) => {
      if (!handlers.has(channel)) handlers.set(channel, new Set());
      handlers.get(channel)!.add(cb);
      return () => handlers.get(channel)!.delete(cb);
    },
  };
  vi.stubGlobal('mc', new Proxy(mc, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView ??= () => undefined;
  h = (await import('react')).createElement;
  page = await import(/* @vite-ignore */ `${base}providers/ProvidersSection`);
  store = await import(/* @vite-ignore */ `${base}store`);
  ui = await import(/* @vite-ignore */ `${base}ui`);
  ({ InstallModal } = await import(/* @vite-ignore */ `${base}components/InstallModal`));
}, 60000);

const tid = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (id: string) => act(async () => tid(id)!.click());
const toasts = () => ui.toastRows().map((t: { text: string }) => t.text);
const STARTED: InstallStartResult = { ok: true, sessionId: 's1', ptyId: 'install:s1', command: 'npm.cmd install -g x' };

beforeEach(() => {
  handlers.clear();
  list.mockReset().mockResolvedValue([]);
  latest.mockReset().mockResolvedValue({});
  updateOne.mockReset().mockResolvedValue(STARTED);
  updateAll.mockReset().mockResolvedValue({ queued: [], skipped: [] });
  installCurrent.mockReset().mockResolvedValue(null);
  installOptions.mockReset().mockResolvedValue(null);
  cancelInstall.mockReset();
  ui.clearToasts();
  store.useStore.setState({ s: updateSettings(defaultState('win32'), { language: 'pl' }) });
  store.setUi({ install: null });
});

describe('the update of one provider', () => {
  const openDetail = async (view: ProviderView) => {
    list.mockResolvedValue([view]);
    const mounted = await mount(h('div', null, h(page.default), h(ui.ContextMenuHost)));
    await click(`provider-open-${view.id}`);
    return mounted;
  };

  it('stays in the menu while nobody can tell the newest version, and tells the window the installed one', async () => {
    const { unmount } = await openDetail(v('gemini', 'Gemini CLI'));
    expect(tid('provider-update-gemini')).toBeNull();
    await click('provider-more');
    await click('provider-update-gemini');
    expect([store.getUi().install.update.from, store.getUi().install.update.to]).toEqual(['1.0.0', undefined]);
    await unmount();
  });

  it('is not offered for the newest version', async () => {
    const { unmount } = await openDetail(v('gemini', 'Gemini CLI', { latest: '1.0.0' }));
    await click('provider-more');
    expect(tid('provider-update-gemini')).toBeNull();
    await unmount();
  });

  it('starts from the detail page, opens the install window and tells about the running sessions', async () => {
    const { unmount } = await openDetail(v('gemini', 'Gemini CLI', { status: 'updateAvailable', latest: '1.1.0', newer: true, runningSessions: 2 }));
    await click('provider-update-gemini');
    expect(updateOne).toHaveBeenCalledWith('gemini');
    expect(store.getUi().install).toEqual({ cli: 'gemini', locked: true, update: { sessionId: 's1', ptyId: 'install:s1', command: 'npm.cmd install -g x', from: '1.0.0', to: '1.1.0' } });
    expect(tid('provider-detail-gemini')!.textContent).toContain('Działające sesje użyją nowej wersji po ponownym uruchomieniu.');
    await unmount();
  });

  it('names both versions also while a sign-in is needed', async () => {
    const { unmount } = await openDetail(v('gemini', 'Gemini CLI', { status: 'signInNeeded', signedIn: false, latest: '1.1.0', newer: true }));
    await click('provider-update-gemini');
    expect(store.getUi().install.update).toMatchObject({ from: '1.0.0', to: '1.1.0' });
    await unmount();
  });

  it('gets the keyboard back when its window closes', async () => {
    list.mockResolvedValue([v('gemini', 'Gemini CLI', { latest: '1.1.0', newer: true })]);
    const Install = () => { const install = store.useStore((st: any) => st.ui.install); return install ? h(InstallModal, { cli: install.cli }) : null; };
    const { unmount } = await mount(h('div', null, h(page.default), h(Install)));
    await click('provider-open-gemini');
    let started: (result: InstallStartResult) => void = () => undefined;
    updateOne.mockReturnValue(new Promise((resolve) => { started = resolve; }));
    const button = () => tid('provider-update-gemini') as HTMLButtonElement;
    await act(async () => { button().focus(); button().click(); });
    expect(button().getAttribute('aria-busy')).toBe('true');
    await act(async () => started(STARTED));
    expect(tid('dialog-install')!.contains(document.activeElement)).toBe(true);
    await emit('install:state', { sessionId: 's1', status: 'succeeded', version: '1.1.0' });
    await click('dialog-install-cancel');
    expect(tid('dialog-install')).toBeNull();
    expect(document.activeElement).toBe(button());
    await unmount();
  });

  it('asks to stop the sessions that hold the program and reports other refusals', async () => {
    updateOne.mockResolvedValue({ ok: false, error: 'running' });
    const { unmount } = await openDetail(v('claude', 'Claude Code', { runningSessions: 1, latest: '1.1.0', newer: true }));
    await click('provider-update-claude');
    expect(tid('provider-detail-claude')!.textContent).toContain('Zatrzymaj działające sesje Claude Code (1), aby zaktualizować.');
    expect([store.getUi().install, toasts()]).toEqual([null, []]);
    updateOne.mockResolvedValue({ ok: false, error: 'busy' });
    await click('provider-update-claude');
    expect(tid('provider-detail-claude')!.textContent).not.toContain('Zatrzymaj działające sesje');
    expect(toasts()).toEqual(['Inna instalacja jest w toku. Poczekaj, aż się zakończy.']);
    await unmount();
  });

  it('counts the sessions of the other providers that run the same program', async () => {
    updateOne.mockResolvedValue({ ok: false, error: 'running' });
    const { unmount } = await openDetail(v('opencode', 'OpenCode', { programSessions: 2, latest: '1.1.0', newer: true }));
    await click('provider-update-opencode');
    expect(tid('provider-detail-opencode')!.textContent).toContain('Zatrzymaj działające sesje OpenCode (2), aby zaktualizować.');
    await unmount();
  });

  it('is offered only for an installed program that unimux can update', async () => {
    for (const patch of [{ updatable: undefined }, { status: 'notInstalled' }, { status: 'disabled', enabled: false }] as Partial<ProviderView>[]) {
      const { unmount } = await openDetail(v('gemini', 'Gemini CLI', { latest: '1.1.0', newer: true, ...patch }));
      expect(tid('provider-update-gemini')).toBeNull();
      await unmount();
    }
  });
});

describe('update all', () => {
  it('shows only while two updates wait, names what was skipped and reports how each update ended', async () => {
    list.mockResolvedValue([v('claude', 'Claude Code', { status: 'updateAvailable' }), v('codex', 'Codex')]);
    let mounted = await mount(h(page.default));
    expect(tid('provider-update-all')).toBeNull();
    await mounted.unmount();
    list.mockResolvedValue([
      v('claude', 'Claude Code', { status: 'updateAvailable', runningSessions: 1 }), v('gemini', 'Gemini CLI', { status: 'updateAvailable' }),
      v('qwen', 'Qwen Code', { status: 'updateRequired' }), v('codex', 'Codex'),
    ]);
    updateAll.mockResolvedValue({ queued: ['gemini', 'qwen'], skipped: ['claude'] });
    mounted = await mount(h(page.default));
    await click('provider-update-all');
    expect(toasts()).toEqual(['Pominięto: Claude Code (działające sesje)']);
    installCurrent.mockResolvedValue({ sessionId: 'a', cli: 'gemini' });
    await emit('install:state', { sessionId: 'a', status: 'running' });
    await emit('install:state', { sessionId: 'a', status: 'succeeded', version: '1.1.0' });
    installCurrent.mockResolvedValue({ sessionId: 'b', cli: 'qwen' });
    await emit('install:state', { sessionId: 'b', status: 'running' });
    await emit('install:state', { sessionId: 'b', status: 'failed', reason: 'network' });
    expect(toasts().slice(1)).toEqual(['Zaktualizowano Gemini CLI do 1.1.0', 'Nie udało się zaktualizować: Qwen Code']);
    // A later update of the same provider has its own window.
    installCurrent.mockResolvedValue({ sessionId: 'c', cli: 'gemini' });
    await emit('install:state', { sessionId: 'c', status: 'running' });
    await emit('install:state', { sessionId: 'c', status: 'succeeded', version: '1.2.0' });
    expect(toasts()).toHaveLength(3);
    await mounted.unmount();
    expect(handlers.get('install:state')!.size).toBe(0);
  });
});

describe('a queued update that could not start', () => {
  it('is reported once and forgotten, even when it is skipped before the answer', async () => {
    list.mockResolvedValue(['gemini', 'qwen', 'opencode', 'endpoint-lab'].map((id) => v(id, id, { status: 'updateAvailable', runningSessions: id === 'endpoint-lab' ? 1 : 0 })));
    let answer: (result: { queued: string[]; skipped: string[] }) => void = () => undefined;
    updateAll.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const { unmount } = await mount(h(page.default));
    await click('provider-update-all');
    await emit('providers:updateSkipped', { id: 'gemini', error: 'running' });
    await act(async () => answer({ queued: ['gemini', 'qwen', 'opencode'], skipped: [] }));
    await emit('providers:updateSkipped', { id: 'qwen', error: 'spawn' });
    const reported = ['Pominięto: gemini (działające sesje)', 'Nie udało się zaktualizować: qwen'];
    expect(toasts()).toEqual(reported);
    // Later updates of the skipped ones, and of the endpoint that OpenCode stands for, have their own window.
    for (const cli of ['gemini', 'qwen', 'endpoint-lab']) {
      installCurrent.mockResolvedValue({ sessionId: cli, cli });
      await emit('install:state', { sessionId: cli, status: 'running' });
      await emit('install:state', { sessionId: cli, status: 'succeeded', version: '1.1.0' });
    }
    expect(toasts()).toEqual(reported);
    await unmount();
    expect(handlers.get('providers:updateSkipped')!.size).toBe(0);
  });
});

describe('the install window of an update', () => {
  it('follows the running session and has nothing to choose', async () => {
    store.setUi({ install: { cli: 'gemini', locked: true, update: { sessionId: 's1', ptyId: 'install:s1', command: 'npm.cmd install -g x' } } });
    const { unmount } = await mount(h(InstallModal, { cli: 'gemini' }));
    expect(tid('dialog-install-title')!.textContent).toBe('Aktualizacja: Gemini');
    expect(tid('dialog-install')!.textContent).toContain('Aktualizuję Gemini…');
    expect(installOptions).not.toHaveBeenCalled();
    expect(store.getUi().install.update.sessionId).toBe('s1');
    await emit('install:state', { sessionId: 's1', status: 'failed', reason: 'network' });
    expect(tid('dialog-install')!.textContent).toContain('Aktualizacja nie powiodła się');
    expect(tid('dialog-install-choose-another')).toBeNull();
    const shows = (text: string) => expect(tid('dialog-install')!.textContent).toContain(text);
    for (const [reason, text] of [
      ['policy', 'Zasady wykonywania skryptów blokują uruchomienie. Sprawdź szczegóły albo skorzystaj z instrukcji.'],
      ['permission', 'Brak uprawnień do zapisu w katalogu docelowym. Sprawdź szczegóły albo skorzystaj z instrukcji.'],
      ['npmMissing', 'Nie znaleziono npm. Zainstaluj Node.js i spróbuj ponownie.'],
    ]) {
      await emit('install:state', { sessionId: 's1', status: 'failed', reason });
      shows(text);
    }
    for (const error of ['spawn', 'unavailable'] as const) {
      updateOne.mockResolvedValueOnce({ ok: false, error });
      await click('dialog-install-retry');
      shows('Nie udało się uruchomić aktualizacji.');
    }
    await emit('install:state', { sessionId: 's1', status: 'succeeded', version: '1.1.0' });
    expect(tid('dialog-install')!.textContent).toContain('Zaktualizowano Gemini do 1.1.0');
    await unmount();
    expect(cancelInstall).toHaveBeenCalledWith('s1');
  });
});
