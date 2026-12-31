// @vitest-environment jsdom
// The scripts of the cards, from "..." of the Dashboard (1.3.0): what the user allowed, and the pause of one and of all.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OUTPUT_TOO_LARGE, type ScriptInfo, type UserChange } from '../src/shared/dashboard';
import { translate } from '../src/shared/i18n';
import { axeViolations, mount, type Mounted } from './helpers/dom';
import { loadInOrder } from './helpers/load';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));

const en = (key: string, params?: Record<string, string>): string => translate('en', key as never, params);
const scripts = vi.fn<() => Promise<ScriptInfo[]>>();
const refreshNow = vi.fn<(cardId: string) => Promise<{ ok: boolean }>>();
const get = vi.fn<() => Promise<unknown>>();
const userChange = vi.fn<(change: UserChange) => Promise<unknown>>();
const listeners = new Map<string, Set<(arg: unknown) => void>>();
/** What the app does with `set_paused`: its end also takes away the pause that the scripts had in earlier builds. */
const automation = vi.fn(async (_operation: string, { paused }: { paused: boolean }) => {
  store.useStore.setState((st: any) => ({
    s: { ...st.s, automation: { ...st.s.automation, paused }, settings: { ...st.s.settings, ...(paused ? {} : { dashboardScriptsPaused: undefined }) } },
  }));
});
const mc: Record<string, unknown> = {
  automation,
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
let dialog: any; let store: any; let react: any; let server: any; let scriptsDialog: () => any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  document.documentElement.lang = 'en';
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  [dialog, store] = await loadInOrder(load, ['dashboard/ScriptsDialog', 'store']);
  react = await import('react');
  server = await import('react-dom/server');
  scriptsDialog = () => react.createElement(dialog.ScriptsDialog, { onClose: () => undefined });
}, 60000);

const script = (more: Partial<ScriptInfo> = {}): ScriptInfo => ({
  cardId: 'a', cardTitle: 'Open PRs', ownerKind: 'cell', ownerId: 'c1', ownerLabel: 'Builder', projectId: 'p',
  argv: ['node', '.unimux/dashboard/prs.js'], everySeconds: 900, paused: false, consent: 'allowed', nextRunAt: null, failures: 0, ...more,
});
const html = (node: unknown): string => server.renderToStaticMarkup(node);
const list = (all: ScriptInfo[], props: object = {}) => react.createElement(dialog.DashboardScriptsList, { scripts: all, ...props });
const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="dashboard-script-${id}"]`)!;
const button = (id: string, which: string) => row(id).querySelector<HTMLButtonElement>(`[data-testid="dashboard-script-${which}"]`);
const click = (el: Element | null) => act(async () => { (el as HTMLElement).click(); });
const emit = (channel: string, arg: unknown) => act(async () => { for (const cb of listeners.get(channel) ?? []) cb(arg); });
const shown = () => document.querySelector('[data-testid="dialog-dashboard-scripts"]')!;
const pauseAll = (paused: boolean) => act(() => automation('set_paused', { paused }));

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
      en('Wstrzymaj odświeżanie'), en('Odśwież teraz')]) expect(m).toContain(part);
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

describe('the dialog', () => {
  it('runs one by hand also while all are paused, says so once with the way back, and a row speaks only of itself', async () => {
    scripts.mockResolvedValue([script(), script({ cardId: 'b', paused: true })]);
    mounted = await mount(scriptsDialog());
    const note = () => shown().querySelector<HTMLElement>('[data-testid="dashboard-scripts-paused"]');
    const saysPaused = () => ['a', 'b'].map((id) => row(id).textContent!.includes(en('Odświeżanie wstrzymane')));
    expect([note(), button('a', 'run')!.disabled, ...saysPaused()]).toEqual([null, false, false, true]);
    await pauseAll(true);
    expect([button('a', 'run')!.disabled, ...saysPaused()]).toEqual([false, false, true]);
    await click(button('a', 'run'));
    expect(refreshNow.mock.calls).toEqual([['a']]);
    expect(note()!.textContent).toContain(en('Automatyzacje są wstrzymane.'));
    expect(await axeViolations(shown())).toEqual([]);
    await click(note()!.querySelector('button'));
    expect([store.getS().automation.paused, note(), button('a', 'run')!.disabled, document.activeElement]).toEqual([false, null, false, shown()]);
  });
  it('runs, pauses and asks for one script', async () => {
    scripts.mockResolvedValue([script(), script({ cardId: 'b', paused: true }), script({ cardId: 'c', consent: 'missing' }), script({ cardId: 'd', consent: 'missing', paused: true })]);
    mounted = await mount(scriptsDialog());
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
    mounted = await mount(scriptsDialog());
    for (const id of ['a', 'b']) expect(row(id).querySelectorAll('button')).toHaveLength(0);
  });
  it('reads the list again after a change and after a question, and the newest answer counts', async () => {
    mounted = await mount(scriptsDialog());
    expect(shown().textContent).toContain('No agent has added a refresh script yet.');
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
    mounted = await mount(scriptsDialog());
    expect(row('a').textContent).toContain(en('Zamknięta komórka'));
  });
  it('says when the list cannot be read', async () => {
    scripts.mockRejectedValue(new Error('no'));
    mounted = await mount(scriptsDialog());
    expect(shown().textContent).toContain(en('Nie udało się wczytać tego widoku.'));
  });
});
