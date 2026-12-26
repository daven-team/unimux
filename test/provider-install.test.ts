// @vitest-environment jsdom
// The install card of a held cell, the install window and the install button of the provider page, for any provider (PR-4a).
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstallOptions, InstallOptionsRefused } from '../src/shared/cliInstall';
import { missingCardCli } from '../src/shared/cliStatus';
import type { ProviderView } from '../src/shared/providers';
import { defaultState, updateSettings } from '../src/shared/state';
import { mount, press, type Mounted } from './helpers/dom';

const installOptions = vi.fn<(id: string) => Promise<InstallOptions | InstallOptionsRefused | null>>();
const startInstall = vi.fn<(request: object) => Promise<object>>();
const cliOpenDocs = vi.fn<(id: string) => void>();
const cliRecheck = vi.fn<(id?: string) => Promise<object>>();
const spawnCell = vi.fn<(request: object) => Promise<object>>();

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let h: any; let store: any; let actions: any; let CliMissingCard: any; let ContextMenuHost: any; let InstallModal: any; let ProviderDetail: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  const mc: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, installOptions, startInstall, cliOpenDocs, cliRecheck, spawnCell,
    installCurrent: async () => null, getUsage: async () => ({ providers: [] }), applyStateEdit: () => new Promise(() => undefined),
    providers: { secretNames: async () => [] },
  };
  vi.stubGlobal('mc', new Proxy(mc, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  h = (await import('react')).createElement;
  store = await import(/* @vite-ignore */ `${base}store`);
  actions = await import(/* @vite-ignore */ `${base}actions`);
  ({ ContextMenuHost } = await import(/* @vite-ignore */ `${base}ui/ContextMenu`));
  ({ CliMissingCard } = await import(/* @vite-ignore */ `${base}components/CliMissingCard`));
  ({ InstallModal } = await import(/* @vite-ignore */ `${base}components/InstallModal`));
  ({ ProviderDetail } = await import(/* @vite-ignore */ `${base}providers/ProviderDetail`));
}, 60000);

beforeEach(() => {
  installOptions.mockReset();
  startInstall.mockReset().mockResolvedValue({ ok: false, error: 'unavailable' });
  cliOpenDocs.mockReset();
  cliRecheck.mockReset().mockResolvedValue({});
  spawnCell.mockReset();
  const s = updateSettings(defaultState('win32'), {
    language: 'pl',
    customProviders: [{ id: 'custom-gw', name: 'GW', command: 'gw', args: [], env: [], mode: 'cli' }],
    endpoints: [{ id: 'endpoint-lab', name: 'Lab', baseUrl: 'http://127.0.0.1:1/v1', api: 'openai', model: 'm', runsIn: 'opencode', secretEnv: [] }],
  });
  store.useStore.setState({ s });
  store.setUi({ install: null, cliStatus: {}, heldCells: {}, cellErrors: {} });
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const tid = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null) => act(async () => (el as HTMLElement).click());
const show = async (element: unknown) => { mounted = await mount(h('div', null, element, h(ContextMenuHost)) as never); };

describe('the install card', () => {
  const card = (cli: string) => show(h(CliMissingCard, { cli, cellId: 'c', onChangeAgent }));
  /** A row of its "...". */
  const more = async (id: string) => { await click(tid('cli-missing-more')); await click(tid(id)); };
  const onChangeAgent = vi.fn();

  it('is shown for a held cell of any missing provider', () => {
    const map = { gemini: { cli: 'gemini', state: 'missing' as const, checkedAt: 1 } };
    expect(missingCardCli({ cli: 'gemini' }, map, true)).toBe('gemini');
    expect(missingCardCli({ cli: 'gemini' }, map, false)).toBeNull();
    expect(missingCardCli({ cli: 'grok' }, map, true)).toBeNull();
  });

  it('says what is missing and what to do in one title and two buttons, the rest behind "..."', async () => {
    await card('cursor');
    expect(tid('cli-missing')!.textContent).toBe('Cursor nie jest zainstalowanyZainstalujInny agent');
    await click(tid('cli-missing-install'));
    expect(store.getUi().install).toEqual({ cli: 'cursor', locked: false });
    await click(tid('cli-missing-agent'));
    expect(onChangeAgent).toHaveBeenCalledWith(tid('cli-missing-agent'));
    await more('cli-missing-docs');
    expect(cliOpenDocs).toHaveBeenLastCalledWith('cursor');
    await more('cli-missing-check');
    expect(cliRecheck).toHaveBeenLastCalledWith('cursor');
  });

  it('an endpoint installs the program it runs in, an own command has nothing to install', async () => {
    await card('endpoint-lab');
    expect(tid('cli-missing')!.textContent).toContain('OpenCode nie jest zainstalowany');
    await more('cli-missing-docs');
    expect(cliOpenDocs).toHaveBeenLastCalledWith('opencode');
    await mounted!.unmount();
    await card('custom-gw');
    await click(tid('cli-missing-more'));
    expect([tid('cli-missing-install'), tid('cli-missing-docs')]).toEqual([null, null]);
    expect([tid('cli-missing-force'), tid('cli-missing-check')]).not.toContain(null);
  });
});

describe('a cell of a missing provider', () => {
  const seed = () => {
    const s = store.getS();
    const layout = { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] };
    store.useStore.setState({ s: {
      ...s, profiles: [...s.profiles, { id: 'gemini', name: 'Gemini', cli: 'gemini', args: '' }], activeProjectId: 'p',
      projects: [{ id: 'p', name: 'P', path: 'C:/p', color: '#3b82f6', archive: [], activeTabId: 't', tabs: [{ id: 't', name: 'T', layout, cells: [{ id: 'cell', profileId: 'gemini' }] }] }],
    } });
  };

  it('waits behind the card, is checked by itself on focus and starts once the program is found', async () => {
    seed();
    spawnCell.mockResolvedValue({ ok: false, error: 'x', cliMissing: 'gemini', cliStatus: { cli: 'gemini', state: 'missing', checkedAt: 1 } });
    await act(async () => { await actions.spawnCell('cell', 'new'); });
    expect(store.getUi().heldCells).toEqual({ cell: true });
    expect(store.getUi().cellErrors).toEqual({});
    await act(async () => { actions.recheckBlockedClis(); });
    expect(cliRecheck.mock.calls).toEqual([['gemini']]);
    spawnCell.mockResolvedValue({ ok: true });
    await act(async () => { actions.applyCliStatus({ gemini: { cli: 'gemini', state: 'found', checkedAt: 2 } }); });
    expect(spawnCell).toHaveBeenCalledTimes(2);
    expect(store.getUi().heldCells).toEqual({});
  });

  it('asks main even when the last check said missing: a provider turned off since starts a shell', async () => {
    seed();
    store.setUi({ cliStatus: { gemini: { cli: 'gemini', state: 'missing', checkedAt: 1 } } });
    spawnCell.mockResolvedValue({ ok: true, providerUnavailable: 'gemini' });
    await act(async () => { await actions.spawnCell('cell', 'new'); });
    expect(spawnCell).toHaveBeenCalledTimes(1);
    expect(store.getUi().heldCells).toEqual({});
  });
});

describe('the install window', () => {
  const open = (cli: string) => show(h(InstallModal, { cli }));

  it('lists the methods of a new provider and sends only the id and the method', async () => {
    installOptions.mockResolvedValue({ cli: 'qwen', options: [{ method: 'npm', command: 'npm.cmd install -g x' }, { method: 'script', command: 'irm y' }], nodeVersion: '20.0.0' });
    await open('qwen');
    expect(tid('dialog-install-title')!.textContent).toBe('Zainstaluj Qwen Code');
    expect(document.querySelectorAll('.install-option')).toHaveLength(2);
    expect(tid('dialog-install')!.textContent).not.toContain('Claude');
    await click(tid('dialog-install-install'));
    expect(startInstall).toHaveBeenCalledWith({ cli: 'qwen', method: 'npm' });
    expect(tid('dialog-install')!.textContent).toContain('Ten sposób instalacji nie jest dostępny na tym komputerze.');
  });

  it('the X asks before it stops a running install, and Esc does nothing', async () => {
    installOptions.mockResolvedValue({ cli: 'qwen', options: [{ method: 'npm', command: 'npm.cmd install -g x' }] });
    // The start stays in flight: the window is locked from the press on.
    startInstall.mockReturnValue(new Promise(() => undefined));
    await open('qwen');
    await click(tid('dialog-install-install'));
    await press(tid('dialog-install')!, 'Escape');
    expect([!!tid('dialog-install'), store.getUi().dialog]).toEqual([true, null]);
    await click(tid('dialog-install-close'));
    expect(store.getUi().dialog).toMatchObject({ title: 'Przerwać instalację?', cancelLabel: 'Kontynuuj', actions: [{ value: 'stop', label: 'Przerwij instalację' }] });
    expect(store.getUi().install).toMatchObject({ cli: 'qwen', locked: true });
    await act(async () => { store.getUi().dialog.onChoose('stop'); });
    expect(store.getUi().install).toBeNull();
  });

  it('calls an update an update, also in the question before it stops', async () => {
    store.setUi({ install: { cli: 'codex', locked: true, update: { sessionId: 'u', ptyId: 'install:u', command: 'npm x' } } });
    await open('codex');
    expect(tid('dialog-install-stop')!.textContent).toBe('Przerwij aktualizację');
    await click(tid('dialog-install-stop'));
    expect(store.getUi().dialog).toMatchObject({
      title: 'Przerwać aktualizację?', body: 'Aktualizacja Codex zostanie przerwana, a uruchomione procesy zatrzymane.', cancelLabel: 'Kontynuuj',
      actions: [{ value: 'stop', label: 'Przerwij aktualizację' }],
    });
    expect(document.body.textContent).not.toMatch(/instalacj/i);
    await act(async () => { store.getUi().dialog.onChoose(null); });
    expect(store.getUi().install).toMatchObject({ cli: 'codex', locked: true });
  });

  it('a manual method shows the page of the vendor and opens it', async () => {
    installOptions.mockResolvedValue({ cli: 'antigravity', options: [{ method: 'manual', command: 'https://antigravity.google/docs/cli/install' }] });
    await open('antigravity');
    expect(tid('dialog-install')!.textContent).toContain('https://antigravity.google/docs/cli/install');
    expect([tid('dialog-install-install'), tid('dialog-install-instructions')]).toEqual([null, null]);
    expect(tid('dialog-install-open-page')!.textContent).toContain('Otwórz stronę instalacji');
    await click(tid('dialog-install-open-page'));
    expect(cliOpenDocs).toHaveBeenCalledWith('antigravity');
    expect(startInstall).not.toHaveBeenCalled();
  });

  it('a provider that was turned off has nothing to choose from', async () => {
    installOptions.mockResolvedValue({ error: 'unavailable' });
    await open('grok');
    expect(tid('dialog-install')!.textContent).toContain('Nie udało się sprawdzić, co jest dostępne.');
    expect((tid('dialog-install-install') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the provider page', () => {
  const detail = async (id: string, status: ProviderView['status']) => {
    const view: ProviderView = { id, displayName: id, status, enabled: true, signedIn: null, agentReady: false, installMethods: [], runningSessions: 0 };
    await show(h(ProviderDetail, { view, onBack: () => undefined, onChecked: async () => undefined }));
  };

  it('installs a provider that is not installed, never an own command', async () => {
    await detail('gemini', 'notInstalled');
    await click(tid('provider-install-gemini'));
    expect(store.getUi().install).toEqual({ cli: 'gemini', locked: false });
    await mounted!.unmount();
    await detail('gemini', 'connected');
    expect(tid('provider-install-gemini')).toBeNull();
    await mounted!.unmount();
    await detail('custom-gw', 'notInstalled');
    expect(tid('provider-install-custom-gw')).toBeNull();
  });
});
