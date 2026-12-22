// @vitest-environment jsdom
// Settings > Pulpit (1.3.0, plan 11): the pause of all refresh scripts and the list of the scripts with what the user allowed.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OUTPUT_TOO_LARGE, type ScriptInfo, type UserChange } from '../src/shared/dashboard';
import { translate } from '../src/shared/i18n';
import { axeViolations, mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));

const en = (key: string, params?: Record<string, string>): string => translate('en', key as never, params);
const scripts = vi.fn<() => Promise<ScriptInfo[]>>();
const refreshNow = vi.fn<(cardId: string) => Promise<{ ok: boolean }>>();
const get = vi.fn<() => Promise<unknown>>();
const userChange = vi.fn<(change: UserChange) => Promise<unknown>>();
const listeners = new Map<string, Set<(arg: unknown) => void>>();
const mc: Record<string, unknown> = {
  platform: 'win32',
  dashboard: { get, scripts, refreshNow, userChange },
  chat: { list: async () => [] },
  applyStateEdit: () => new Promise(() => undefined),
  loadSnapshot: () => new Promise(() => undefined),
  on: (channel: string, cb: (arg: unknown) => void) => {
    const own = listeners.get(channel) ?? new Set();
    listeners.set(channel, own.add(cb));
    return () => { own.delete(cb); };
  },
};

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let section: any; let store: any; let react: any; let server: any; let inSettings: () => any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  document.documentElement.lang = 'en';
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  const context = await load('components/SettingRow');
  [section, store] = await Promise.all([load('settings/sections/DashboardSection'), load('store')]);
  react = await import('react');
  server = await import('react-dom/server');
  inSettings = () => react.createElement(context.SettingsSectionContext.Provider, { value: 'dashboard' }, react.createElement(section.DashboardSection));
}, 60000);

const script = (more: Partial<ScriptInfo> = {}): ScriptInfo => ({
  cardId: 'a', cardTitle: 'Open PRs', ownerKind: 'cell', ownerId: 'c1', ownerLabel: 'Builder', projectId: 'p',
  argv: ['node', '.unimux/dashboard/prs.js'], everySeconds: 900, paused: false, consent: 'allowed', nextRunAt: null, failures: 0, ...more,
});
const html = (node: unknown): string => server.renderToStaticMarkup(node);
const list = (all: ScriptInfo[], props: object = {}) => react.createElement(section.DashboardScriptsList, { scripts: all, ...props });
const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="dashboard-script-${id}"]`)!;
const button = (id: string, which: string) => row(id).querySelector<HTMLButtonElement>(`[data-testid="dashboard-script-${which}"]`);
const click = (el: Element | null) => act(async () => { (el as HTMLElement).click(); });
const emit = (channel: string, arg: unknown) => act(async () => { for (const cb of listeners.get(channel) ?? []) cb(arg); });
const paused = () => store.getS().settings.dashboardScriptsPaused;

let mounted: Mounted | null = null;
beforeEach(() => {
  scripts.mockReset().mockResolvedValue([]);
  get.mockReset().mockResolvedValue({ version: 1, revision: 1, cards: [], pages: [] });
  refreshNow.mockReset().mockResolvedValue({ ok: true });
  userChange.mockReset().mockResolvedValue({ ok: true, dashboard: { version: 1, revision: 1, cards: [], pages: [] } });
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en', dashboardScriptsPaused: undefined } }));
});
afterEach(async () => { await mounted?.unmount(); mounted = null; });

describe('DashboardScriptsList', () => {
  it('lists the scripts with owner, interval, consent and actions', () => {
    const m = html(list([script({ consent: 'changed' })]));
    for (const part of ['Open PRs', 'Builder', 'every 15 min', 'node .unimux/dashboard/prs.js', en('Skrypt się zmienił'), en('Pokaż zgodę'),
      en('Wstrzymaj odświeżanie'), en('Odśwież teraz'), 'data-settings-row="dashboard.scripts"']) expect(m).toContain(part);
  });
  it('has a class of its own: the button of the Dashboard that opens it moves to the right', () => {
    const m = html(list([script()]));
    expect(m).toContain('dash-script-list');
    expect(m).not.toMatch(/dash-scripts[" ]/);
  });
  it('asks for a consent only while one is missing', () => {
    expect(html(list([script()]))).not.toContain(en('Pokaż zgodę'));
    for (const [consent, label] of [['allowed', 'Zgoda udzielona'], ['pending', 'Czeka na Twoją zgodę'], ['changed', 'Skrypt się zmienił'], ['missing', 'Wymaga zgody']] as const) {
      expect(html(list([script({ consent })]))).toContain(en(label));
    }
  });
  it('tells how the last run went', () => {
    const at = Date.now() - 5 * 60_000;
    expect(html(list([script({ lastRefresh: { at, ok: true } })]))).toMatch(/Refreshed 5 min/);
    const large = html(list([script({ lastRefresh: { at, ok: false, kind: 'output', message: OUTPUT_TOO_LARGE } })]));
    expect(large).toContain(en('Ostatnie odświeżenie nie powiodło się: {reason}', { reason: en('za dużo danych') }));
    // The badge tells it.
    expect(html(list([script({ consent: 'missing', lastRefresh: { at, ok: false, kind: 'consent' } })]))).not.toContain('is-failed');
  });
  it('shows hidden characters of a command', () => {
    expect(html(list([script({ argv: ['node', 'a\u202Eb.js'] })]))).toContain('node a&lt;U+202E&gt;b.js');
  });
  it('says so when there is no script', () => {
    expect(html(list([]))).toContain('No agent has added a refresh script yet.');
  });
});

describe('the section', () => {
  it('pauses and resumes every script', async () => {
    scripts.mockResolvedValue([script()]);
    mounted = await mount(inSettings());
    const control = document.querySelector<HTMLElement>('[data-settings-row="dashboard.scriptsPaused"] [role="switch"]')!;
    expect([control.getAttribute('aria-checked'), button('a', 'run')!.disabled]).toEqual(['false', false]);
    await click(control);
    expect([paused(), control.getAttribute('aria-checked'), button('a', 'run')!.disabled]).toEqual([true, 'true', true]);
    await click(control);
    expect(paused()).toBeUndefined();
    expect(await axeViolations(mounted.container)).toEqual([]);
  });
  it('runs, pauses and asks for one script', async () => {
    scripts.mockResolvedValue([script(), script({ cardId: 'b', paused: true }), script({ cardId: 'c', consent: 'missing' }), script({ cardId: 'd', consent: 'missing', paused: true })]);
    mounted = await mount(inSettings());
    await click(button('a', 'run'));
    await click(button('c', 'consent'));
    expect(refreshNow.mock.calls).toEqual([['a'], ['c']]);
    // Nothing would happen: paused, or not allowed.
    expect([button('b', 'run')!.disabled, button('c', 'run')!.disabled, button('d', 'consent')!.disabled]).toEqual([true, true, true]);
    await click(button('a', 'pause'));
    await click(button('b', 'pause'));
    expect(userChange.mock.calls).toEqual([[{ kind: 'pauseRefresh', id: 'a', paused: true }], [{ kind: 'pauseRefresh', id: 'b', paused: false }]]);
    expect(button('b', 'pause')!.getAttribute('aria-label')).toBe(en('Wznów odświeżanie'));
  });
  it('offers nothing for a read-only dashboard, where nothing would happen', async () => {
    get.mockResolvedValue({ version: 1, revision: 1, cards: [], pages: [], readOnly: true, readOnlyCause: 'newerVersion' });
    scripts.mockResolvedValue([script(), script({ cardId: 'b', consent: 'missing' })]);
    mounted = await mount(inSettings());
    for (const id of ['a', 'b']) expect(row(id).querySelectorAll('button')).toHaveLength(0);
    expect(mounted.container.textContent).toContain(en('Pulpit jest teraz tylko do odczytu.'));
    // It is a setting, not a part of the dashboard.
    expect(document.querySelector('[data-settings-row="dashboard.scriptsPaused"] [role="switch"]')).not.toBeNull();
  });
  it('reads the list again after a change and after a question, and the newest answer counts', async () => {
    mounted = await mount(inSettings());
    expect(mounted.container.textContent).toContain('No agent has added a refresh script yet.');
    let late: (all: ScriptInfo[]) => void = () => undefined;
    scripts.mockReturnValueOnce(new Promise((done) => { late = done; }));
    await emit('dashboard:changed', 2);
    scripts.mockResolvedValueOnce([script({ cardId: 'new' })]);
    await emit('dashboard:consent', { id: 'q', done: true });
    expect(row('new')).not.toBeNull();
    await act(async () => { late([]); });
    expect(row('new')).not.toBeNull();
    await mounted.unmount();
    mounted = null;
    expect([listeners.get('dashboard:changed')!.size, listeners.get('dashboard:consent')!.size]).toEqual([0, 0]);
  });
  it('names the owner like the cards do', async () => {
    scripts.mockResolvedValue([script({ ownerId: 'gone', ownerLabel: 'gone' })]);
    mounted = await mount(inSettings());
    expect(row('a').textContent).toContain(en('Zamknięta komórka'));
  });
  it('says when the list cannot be read', async () => {
    scripts.mockRejectedValue(new Error('no'));
    mounted = await mount(inSettings());
    expect(mounted.container.textContent).toContain(en('Nie udało się wczytać tego widoku.'));
  });
});

describe('the registry entry', () => {
  it('is in the agents group behind the dashboard feature', async () => {
    const { SETTINGS_SECTIONS } = await import(/* @vite-ignore */ `${base}settings/registry`);
    const entry = SETTINGS_SECTIONS.find((s: { id: string }) => s.id === 'dashboard');
    expect(entry).toMatchObject({ titleKey: 'Pulpit', icon: 'dashboard', group: 'agents', feature: 'dashboard' });
    expect(entry.rows.map((r: { id: string }) => r.id)).toEqual(['scriptsPaused', 'scripts']);
  });
});
