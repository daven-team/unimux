// @vitest-environment jsdom
// The Usage page (1.3.0, plan 07): the pure view with a report, and the page that reads the ledger.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LedgerStatus, PlanInfo, ReportQuery, UsageReport } from '../src/shared/usageLedger';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

const report: UsageReport = JSON.parse(readFileSync('test/fixtures/usage-ledger/report.json', 'utf8'));
const status: LedgerStatus = { historyFrom: '2026-10-01', backfill: { running: false, filesDone: 9, filesTotal: 9 }, readOnly: false };
const props = {
  report, status, query: { days: 30 } as ReportQuery, metric: 'cost', onQuery() {}, onMetric() {}, onOpenSource() {}, providerName: (id: string) => id,
  filterOptions: { providers: [{ value: 'claude', label: 'Claude' }], projects: [], agents: [] },
};

const readReport = vi.fn<(q: ReportQuery) => Promise<UsageReport>>();
const readStatus = vi.fn<() => Promise<LedgerStatus>>();
const readPlans = vi.fn<() => Promise<PlanInfo[]>>();
const readUsage = vi.fn<() => Promise<{ providers: { accountId: string; email?: string }[] }>>();
const listeners = new Set<() => void>();
const mc: Record<string, unknown> = {
  platform: 'win32',
  ledger: { report: readReport, status: readStatus, plans: readPlans },
  getUsage: readUsage,
  openExternal: vi.fn(),
  applyStateEdit: () => new Promise(() => undefined),
  loadSnapshot: () => new Promise(() => undefined),
  on: (channel: string, cb: () => void) => {
    if (channel !== 'ledger:changed') return () => undefined;
    listeners.add(cb);
    return () => { listeners.delete(cb); };
  },
};

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let UsagePageView: any; let UsagePage: any; let h: any; let renderToStaticMarkup: any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  Element.prototype.scrollIntoView ??= () => undefined;
  document.documentElement.lang = 'pl';
  UsagePageView = (await import(/* @vite-ignore */ `${base}usage/UsagePageView`)).UsagePageView;
  UsagePage = (await import(/* @vite-ignore */ `${base}usage/UsagePage`)).default;
  h = (await import('react')).createElement;
  ({ renderToStaticMarkup } = await import('react-dom/server'));
}, 60000);

const render = (component: unknown, p: object): string => renderToStaticMarkup(h(component, p));
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null) => act(async () => (el as HTMLElement).click());

describe('UsagePageView', () => {
  let mounted: Mounted | null = null;
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it('renders the page, the hero and unknown values as words', () => {
    const html = render(UsagePageView, { ...props, report: { ...report, totals: { ...report.totals, paidUsd: null } } });
    expect(html).toContain('data-testid="usage-page"');
    expect(html).toContain('data-testid="usage-hero"');
    expect(html).toContain('nieznane');
    expect(html).not.toContain('$0.00');
    expect(html).not.toMatch(/0,00/);
    expect(html).toMatch(/7,50\s\$/);
    expect(html).not.toMatch(/[\u2013\u2014]/);
  });
  it('shows the empty state without data, but still says that the history is being read', () => {
    const html = render(UsagePageView, { ...props, report: { ...report, totals: { ...report.totals, tokens: 0, apiUsd: null } }, status: { ...status, backfill: { running: true, filesDone: 2, filesTotal: 9 } } });
    expect(html).toContain('Brak danych o użyciu w tym okresie');
    expect(html).toContain('Wczytywanie historii: 2 z 9 plików');
    expect(html).not.toContain('data-testid="usage-hero"');
  });
  it('shows the figures of usage that has a cost but no tokens', () => {
    const html = render(UsagePageView, { ...props, report: { ...report, totals: { ...report.totals, tokens: 0 } } });
    expect(html).toContain('data-testid="usage-hero"');
    expect(html).not.toContain('data-testid="usage-page-empty"');
  });
  it('holds the place of the figures while the first report loads', () => {
    const html = render(UsagePageView, { ...props, report: null });
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('nieznane');
    expect(html).toContain('data-testid="usage-period"');
  });
  it('writes the start of the history in the page head, not as a note', () => {
    const html = render(UsagePageView, props);
    expect(html).toContain('Historia od 1 października 2026');
    expect((html.match(/role="note"/g) ?? []).length).toBe(2);
  });
  it('shows only the filters that have something to choose', () => {
    const html = render(UsagePageView, props);
    expect(html).toContain('data-testid="usage-filter-provider"');
    expect(html).not.toContain('data-testid="usage-filter-project"');
    expect(html).not.toContain('data-testid="usage-filter-agent"');
  });
  it('tells two versions of a model apart, and names a model alike everywhere', async () => {
    const row = (key: string) => ({ key, label: key, usd: 1, share: 0.3, tokens: 5, cacheHitRate: null });
    const byModel = ['claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-opus-5-6'].map(row);
    const unpriced = [{ provider: 'claude', model: 'claude-opus-5-6', tokens: 5 }];
    mounted = await mount(h(UsagePageView, { ...props, report: { ...report, byModel, unpriced } }));
    const names = [...find('usage-table-model')!.querySelectorAll<HTMLElement>('.usage-row-name')];
    expect(names.map((el) => [...el.children].map((part) => part.textContent))).toEqual([['Haiku 4.5', 'claude-haiku-4-5'], ['Haiku 4.5', 'claude-haiku-4-5-20251001'], ['Opus 5.6']]);
    expect(names.map((el) => el.title)).toEqual(byModel.map(({ key }) => key));
    expect(document.body.textContent).toContain('Niektóre modele nie mają cen (Opus 5.6)');
  });
  it('renders the chart, the data table switch and every table tab', () => {
    const html = render(UsagePageView, props);
    expect(html).toContain('data-testid="usage-chart"');
    expect(html).toContain('Dziennie');
    expect(html).toContain('Pokaż dane');
    for (const dim of ['model', 'provider', 'project', 'agent', 'account', 'role', 'day']) expect(html).toContain(`data-testid="usage-table-${dim}"`);
    expect(render(UsagePageView, { ...props, report: { ...report, bucket: 'week' } })).toContain('Tygodniowo');
  });
  it('swaps the chart for a table of the same numbers and back', async () => {
    mounted = await mount(h(UsagePageView, props));
    const chart = find('usage-chart')!;
    expect(chart.querySelector('svg[role="img"]')!.getAttribute('aria-label')).toBe('Dziennie: Koszt');
    // One switch and one legend: the chart primitive draws neither here.
    expect(chart.querySelectorAll('button').length).toBe(1);
    expect(chart.querySelectorAll('.ui-chart-legend').length).toBe(1);
    expect([...chart.querySelectorAll('.ui-chart-tick')].map((t) => t.textContent!.replace(/\s/g, ' '))).toContain('4 $');
    await click(find('usage-chart-toggle'));
    expect(chart.querySelector('svg[role="img"]')).toBeNull();
    const rows = [...chart.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent!.replace(/\s/g, ' ')));
    expect(rows.length).toBe(report.series.length);
    expect(rows[0]).toEqual(['21 gru 2026', '0,50 $', '3,00 $']);
    expect(find('usage-chart-toggle')!.textContent).toBe('Pokaż wykres');
    expect(await axeViolations(mounted.container)).toEqual([]);
    await click(find('usage-chart-toggle'));
    expect(chart.querySelector('svg[role="img"]')).not.toBeNull();
  });
  it('writes the chart tooltip in the shown language, unknown money as a word', async () => {
    const unpriced = { ...report, series: [{ day: '2026-12-21', byProvider: { claude: { usd: null, tokens: 5 }, codex: { usd: 1.844, tokens: 5 } } }] };
    mounted = await mount(h(UsagePageView, { ...props, report: unpriced }));
    await press(find('usage-chart')!.querySelector('svg[role="img"]')!, 'Home');
    expect(document.querySelector('.ui-chart-tooltip')!.textContent!.replace(/\s/g, ' ')).toBe('21 gruclaudenieznanecodex1,84 $');
  });
  it('shows one table at a time, with provider marks, named empty keys and the note of the accounts', async () => {
    mounted = await mount(h(UsagePageView, { ...props, rowLabel: (dim: string, key: string) => (dim === 'project' && key === 'p1' ? 'Sklep' : null) }));
    const text = (dim: string) => find(`usage-table-${dim}`)!.textContent!.replace(/\s/g, ' ');
    expect(find('usage-table-model')!.hidden).toBe(false);
    expect(find('usage-table-provider')!.hidden).toBe(true);
    expect(text('model')).toContain('mysterynieznanenieznane500nieznane');
    await click(find('usage-tab-provider'));
    expect(find('usage-table-model')!.hidden).toBe(true);
    expect([...find('usage-table-provider')!.querySelectorAll('[data-provider-icon]')].map((el) => el.getAttribute('data-provider-icon'))).toEqual(['claude', 'codex']);
    await click(find('usage-tab-project'));
    expect(text('project')).toContain('Sklep');
    expect(text('project')).toContain('Bez projektu');
    await click(find('usage-tab-role'));
    expect(text('role')).toContain('Wykonuje zadania');
    expect(text('role')).toContain('Bez roli');
    await click(find('usage-tab-account'));
    expect(text('account')).toContain('Tylko dane na żywo');
    await click(find('usage-tab-agent'));
    expect(text('agent')).toBe('Brak danych o użyciu w tym okresie');
    await click(find('usage-tab-day'));
    expect(text('day')).toContain('20 gru 2026');
    expect(text('day')).not.toContain('Cache');
    expect(await axeViolations(mounted.container)).toEqual([]);
  });
  it('explains the estimates with the day and the sources of the prices, and has no accessibility problems', async () => {
    const onOpenSource = vi.fn();
    mounted = await mount(h(UsagePageView, { ...props, onOpenSource }));
    const about = find('usage-about')!;
    expect(about.textContent).toContain('Ceny sprawdzone 21 grudnia 2026. Źródła:');
    await click(find('usage-source-codex'));
    expect(onOpenSource).toHaveBeenCalledWith('https://developers.openai.com/api/docs/pricing');
    expect(await axeViolations(mounted.container)).toEqual([]);
  });
  it('has no fixed colour, size or radius in its styles', () => {
    const css = readFileSync('src/renderer/src/usage/usage.css', 'utf8');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|backdrop-filter/i);
    expect([...css.matchAll(/^\s*\.([a-z-]+)/gm)].every((m) => m[1].startsWith('usage-'))).toBe(true);
  });
  it('shares no class name with the app styles or the shell, whose limit rings have shell-usage-* rules', () => {
    const classes = (file: string) => new Set([...readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\.([a-z][\w-]*)/g)].map((m) => m[1]));
    const app = new Set([...classes('src/renderer/src/styles.css'), ...classes('src/renderer/src/shell/shell.css')]);
    expect(app.has('shell-usage-head')).toBe(true);
    expect([...classes('src/renderer/src/usage/usage.css')].filter((name) => name.startsWith('usage-') && app.has(name))).toEqual([]);
  });
});

describe('UsagePage', () => {
  let mounted: Mounted | null = null;
  beforeEach(() => {
    readReport.mockReset().mockResolvedValue(report);
    readStatus.mockReset().mockResolvedValue(status);
    readPlans.mockReset().mockResolvedValue([]);
    readUsage.mockReset().mockResolvedValue({ providers: [] });
  });
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    vi.useRealTimers();
  });

  it('reads 30 days at first and again on a period change and on ledger:changed, once each', async () => {
    mounted = await mount(h(UsagePage));
    expect(readReport.mock.calls).toEqual([[{ days: 30 }]]);
    expect(find('usage-hero')).not.toBeNull();
    await click(find('usage-period-7'));
    expect(readReport.mock.calls.slice(1)).toEqual([[{ days: 7 }]]);
    await act(async () => { for (const cb of listeners) cb(); });
    expect(readReport).toHaveBeenCalledTimes(3);
    expect(readStatus).toHaveBeenCalledTimes(3);
  });
  it('a plan nobody knows the price of is chosen from the note about it', async () => {
    readReport.mockResolvedValue({ ...report, unknownPlans: ['codex'] });
    mounted = await mount(h(UsagePage));
    await click([...document.querySelectorAll('button')].find((b) => b.textContent === 'Wybierz plan')!);
    const { useStore } = await import(/* @vite-ignore */ `${base}store`);
    expect(useStore.getState().ui.settingsSection).toMatchObject({ section: 'advanced', row: 'plans' });
  });
  it('stops listening when it closes', async () => {
    mounted = await mount(h(UsagePage));
    expect(listeners.size).toBe(1);
    await mounted.unmount();
    mounted = null;
    expect(listeners.size).toBe(0);
  });
  it('drops an answer of the previous period that comes late', async () => {
    let late: (r: UsageReport) => void = () => undefined;
    readReport.mockImplementationOnce(() => new Promise((resolve) => { late = resolve; }));
    mounted = await mount(h(UsagePage));
    await click(find('usage-period-7'));
    await act(async () => { late({ ...report, totals: { ...report.totals, apiUsd: 999 } }); });
    expect(find('usage-hero')!.textContent).toContain('7,50');
    expect(find('usage-hero')!.textContent).not.toContain('999');
  });
  it('takes the filter lists from the report without filters', async () => {
    mounted = await mount(h(UsagePage));
    await click(find('usage-filter-provider'));
    await click(find('select-option-codex'));
    expect(readReport.mock.calls.slice(1)).toEqual([[{ days: 30, providers: ['codex'] }], [{ days: 30 }]]);
    await click(find('usage-filter-provider'));
    expect([...document.querySelectorAll('[role="option"]')].map((el) => el.textContent)).toEqual(['Wszyscy dostawcy', 'Claude Code', 'Codex']);
  });
  it('names accounts by their sign-in and says when a project is gone', async () => {
    readPlans.mockResolvedValue([{ accountKey: 'acct-a', accountId: 'codex:main', provider: 'codex', planId: null, name: null, monthlyUsd: null, source: 'none', counted: true }]);
    readUsage.mockResolvedValue({ providers: [{ accountId: 'codex:main', email: 'a@example.com' }] });
    mounted = await mount(h(UsagePage));
    await click(find('usage-tab-account'));
    expect(find('usage-table-account')!.textContent).toContain('Codex · a@example.com');
    await click(find('usage-tab-project'));
    expect(find('usage-table-project')!.textContent).toMatch(/Usunięty projekt|Removed project/);
  });
  it('still shows the page when the accounts cannot be read', async () => {
    readPlans.mockRejectedValue(new Error('busy'));
    mounted = await mount(h(UsagePage));
    await click(find('usage-tab-account'));
    expect(find('usage-table-account')!.textContent).toContain('acct-a');
  });
  it('says that the report could not be read and tries again', async () => {
    readReport.mockRejectedValueOnce(new Error('busy'));
    mounted = await mount(h(UsagePage));
    expect(find('usage-hero')).toBeNull();
    await click(find('usage-retry'));
    expect(find('usage-hero')).not.toBeNull();
  });
  it('follows the reading of the history and reads the report again when it ends', async () => {
    vi.useFakeTimers();
    const reading = (filesDone: number, running = true): LedgerStatus => ({ ...status, backfill: { running, filesDone, filesTotal: 9 } });
    readStatus.mockResolvedValueOnce(reading(2)).mockResolvedValueOnce(reading(5)).mockResolvedValue(reading(9, false));
    mounted = await mount(h(UsagePage));
    expect(find('usage-page')!.textContent).toMatch(/2 (z|of) 9/);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(find('usage-page')!.textContent).toMatch(/5 (z|of) 9/);
    expect(readReport).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(find('usage-page')!.textContent).not.toMatch(/(z|of) 9/);
    expect(readReport).toHaveBeenCalledTimes(2);
    // Nothing is read any more once the history is in.
    const reads = readStatus.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(readStatus).toHaveBeenCalledTimes(reads);
  });
});
