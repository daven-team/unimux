// @vitest-environment jsdom
// The Usage page (1.3.0, plan 07): the pure view with a report, and the page that reads the ledger.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LedgerStatus, PlanInfo, ReportQuery, UsageReport } from '../src/shared/usageLedger';
import { axeViolations, mount as mountNode, press, type Mounted } from './helpers/dom';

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
  swapPending: () => Promise.resolve(false),
  refreshUsage: () => Promise.resolve(),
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
let ContextMenuHost: any; let UsagePageView: any; let UsagePage: any; let h: any; let renderToStaticMarkup: any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  Element.prototype.scrollIntoView ??= () => undefined;
  document.documentElement.lang = 'pl';
  UsagePageView = (await import(/* @vite-ignore */ `${base}usage/UsagePageView`)).UsagePageView;
  UsagePage = (await import(/* @vite-ignore */ `${base}usage/UsagePage`)).default;
  h = (await import('react')).createElement;
  ({ ContextMenuHost } = await import(/* @vite-ignore */ `${base}ui/ContextMenu`));
  ({ renderToStaticMarkup } = await import('react-dom/server'));
}, 60000);

const render = (component: unknown, p: object): string => renderToStaticMarkup(h(component, p));
/** The view with the host of its menus, which is a part of the window. */
async function mount(node: any): Promise<Mounted> {
  const host = await mountNode(h(ContextMenuHost));
  const view = await mountNode(node);
  return { ...view, unmount: async () => { await view.unmount(); await host.unmount(); } };
}
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null) => act(async () => (el as HTMLElement).click());
/** An item of the "..." of the page. */
const choose = async (id: string) => { await click(find('usage-more')); await click(find(id)); };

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
    expect(html).not.toContain('$0.00');
    expect(html).not.toMatch(/0,00/);
    expect(html).toMatch(/7,50\s\$/);
    expect(html).not.toMatch(/[\u2013\u2014]/);
  });
  it('says the sum in one big number, the tokens and the price beside it', async () => {
    mounted = await mount(h(UsagePageView, props));
    const words = () => find('usage-hero')!.textContent!.replace(/\s/g, ' ');
    expect(words()).toMatch(/^7,50 \$ według cen API.* tokenów/);
    await mounted.rerender(h(UsagePageView, { ...props, metric: 'tokens' }));
    expect(words()).toMatch(/ tokenów7,50 \$ według cen API/);
    // No sum of money is known: the tokens, never a zero.
    await mounted.rerender(h(UsagePageView, { ...props, report: { ...report, totals: { ...report.totals, apiUsd: null, paidUsd: null } } }));
    expect(words()).toMatch(/ tokenówSuma nie obejmuje wszystkiego$/);
    expect(words()).not.toContain('$');
  });
  it('a first run says what will be here, without a period to choose', () => {
    const html = render(UsagePageView, { ...props, status: { ...status, historyFrom: null }, report: { ...report, historyFrom: null, totals: { ...report.totals, tokens: 0, apiUsd: null } }, filterOptions: { providers: [], projects: [], agents: [] } });
    expect(html).toContain('Tu zobaczysz, ile zużywają agenci');
    for (const id of ['usage-period', 'usage-more', 'usage-tables']) expect(html).not.toContain(`data-testid="${id}"`);
    // One heading over the drawing, not a second "Zużycie" with nothing under it; the period has nothing to choose from.
    expect([html.match(/<h2/g)?.length, html.includes('Zużycie'), html.includes('data-testid="usage-period"')]).toEqual([1, false, false]);
    expect(render(UsagePageView, { ...props, onRetry() {}, status: { ...status, historyFrom: null }, report: { ...report, historyFrom: null, totals: { ...report.totals, tokens: 0, apiUsd: null } } })).toContain('Zużycie');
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
  it('opens the filters from the menu, only the ones that have something to choose, and keeps one that is on', async () => {
    mounted = await mount(h(UsagePageView, props));
    expect(find('usage-filter-provider')).toBeNull();
    await choose('usage-filter');
    expect([find('usage-filter-provider') !== null, find('usage-filter-project'), find('usage-filter-agent')]).toEqual([true, null, null]);
    await mounted.unmount();
    mounted = await mount(h(UsagePageView, { ...props, query: { days: 30, providers: ['claude'] } }));
    expect(find('usage-filter-provider')).not.toBeNull();
  });
  it('tells two versions of a model apart, and names a model alike everywhere', async () => {
    const row = (key: string) => ({ key, label: key, usd: 1, share: 0.3, tokens: 5, cacheHitRate: null });
    const byModel = ['claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-opus-5-6'].map(row);
    const unpriced = [{ provider: 'claude', model: 'claude-opus-5-6', tokens: 5 }];
    mounted = await mount(h(UsagePageView, { ...props, report: { ...report, byModel, unpriced } }));
    const names = [...find('usage-table-model')!.querySelectorAll<HTMLElement>('.usage-row-name')];
    expect(names.map((el) => [...el.children].map((part) => part.textContent))).toEqual([['Haiku 4.5', 'claude-haiku-4-5'], ['Haiku 4.5', 'claude-haiku-4-5-20251001'], ['Opus 5.6']]);
    expect(names.map((el) => el.title)).toEqual(byModel.map(({ key }) => key));
    await choose('usage-about-open');
    expect(find('usage-about')!.textContent).toContain('Niektóre modele nie mają cen (Opus 5.6)');
  });
  it('a sum that leaves something out says so, with the way to what it is', async () => {
    const gaps = async (patch: object, metric = 'cost') => {
      mounted = await mount(h(UsagePageView, { ...props, metric, report: { ...report, missingUsage: [], unpriced: [], ...patch } }));
      const link = find('usage-gaps');
      if (!link) { await mounted.unmount(); return null; }
      await click(link);
      const about = find('usage-about')!.textContent!;
      await mounted.unmount();
      return about;
    };
    const unpriced = [{ provider: 'claude', model: 'glm-9', tokens: 5 }];
    expect(await gaps({})).toBeNull();
    expect(await gaps({ unpriced })).toContain('Niektóre modele nie mają cen');
    expect(await gaps({ missingUsage: [{ provider: 'opencode', turns: 3 }] }, 'tokens')).toContain('nie mają danych o tokenach');
    // Only tokens to show: a price is missing in no number.
    expect(await gaps({ unpriced, totals: { ...report.totals, apiUsd: null } }, 'tokens')).toBeNull();
  });
  it('renders the chart and three tables, the others on request', async () => {
    const html = render(UsagePageView, props);
    expect(html).toContain('data-testid="usage-chart"');
    expect(html).toContain('Dziennie');
    mounted = await mount(h(UsagePageView, props));
    const tabs = () => [...document.querySelectorAll('[data-testid^="usage-tab-"]')].map((el) => el.getAttribute('data-testid')!.slice('usage-tab-'.length));
    expect(tabs()).toEqual(['model', 'project', 'agent']);
    await choose('usage-more-tabs');
    expect(tabs()).toEqual(['model', 'project', 'agent', 'provider', 'account', 'day']);
    await click(find('usage-tab-day'));
    await choose('usage-more-tabs');
    expect([tabs().length, find('usage-table-model')!.hidden]).toEqual([3, false]);
    expect(render(UsagePageView, { ...props, report: { ...report, bucket: 'week' } })).toContain('Tygodniowo');
  });
  it('swaps the chart for a table of the same numbers and back', async () => {
    mounted = await mount(h(UsagePageView, props));
    const chart = find('usage-chart')!;
    expect(chart.querySelector('svg[role="img"]')!.getAttribute('aria-label')).toBe('Dziennie: Koszt');
    // One legend, and the switch is in the menu of the page.
    expect(chart.querySelectorAll('button').length).toBe(0);
    expect(chart.querySelectorAll('.ui-chart-legend').length).toBe(1);
    expect([...chart.querySelectorAll('.ui-chart-tick')].map((t) => t.textContent!.replace(/\s/g, ' '))).toContain('4 $');
    await choose('usage-chart-toggle');
    expect(chart.querySelector('svg[role="img"]')).toBeNull();
    const rows = [...chart.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent!.replace(/\s/g, ' ')));
    expect(rows.length).toBe(report.series.length);
    expect(rows[0]).toEqual(['21 gru 2026', '0,50 $', '3,00 $']);
    expect(await axeViolations(mounted.container)).toEqual([]);
    await choose('usage-chart-toggle');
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
    await choose('usage-more-tabs');
    expect(find('usage-table-model')!.hidden).toBe(false);
    expect(find('usage-table-provider')!.hidden).toBe(true);
    expect(text('model')).toContain('mysterynieznanenieznane');
    await click(find('usage-tab-provider'));
    expect(find('usage-table-model')!.hidden).toBe(true);
    expect([...find('usage-table-provider')!.querySelectorAll('[data-provider-icon]')].map((el) => el.getAttribute('data-provider-icon'))).toEqual(['claude', 'codex']);
    await click(find('usage-tab-project'));
    expect(text('project')).toContain('Sklep');
    expect(text('project')).toContain('Bez projektu');
    expect(find('usage-tab-role')).toBeNull();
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
    expect(find('usage-about')).toBeNull();
    await choose('usage-about-open');
    const about = find('usage-about')!;
    for (const part of ['Trafienia w cache', 'Oszczędność na planach', 'Wartość za 1 $', 'Historia od 1 października 2026']) expect(about.textContent).toContain(part);
    expect(about.textContent).toContain('Ceny sprawdzone 21 grudnia 2026. Źródła:');
    await click(find('usage-source-codex'));
    expect(onOpenSource).toHaveBeenCalledWith('https://developers.openai.com/api/docs/pricing');
    expect(await axeViolations(about)).toEqual([]);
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
  it('starts with one agent where somebody came for it, and forgets that when it opens again', async () => {
    const { openUsagePage } = await import(/* @vite-ignore */ `${base}usage/openUsagePage`);
    mc.features = async () => ({ agentMode: true, usageLedger: true });
    await (await import(/* @vite-ignore */ `${base}features`)).loadFeatures();
    openUsagePage({ agentRef: 'unimux:ada' });
    // The one without a filter is for the lists of the filters.
    const asked = () => readReport.mock.calls.splice(0).map(([query]) => query.agentRef ?? 'all');
    mounted = await mount(h(UsagePage));
    expect([asked(), readReport.mock.calls]).toEqual([['unimux:ada', 'all'], []]);
    // The page may be open already.
    await act(async () => openUsagePage({ agentRef: 'unimux:bob' }));
    expect(asked()).toEqual(['unimux:bob', 'all']);
    // Nothing of it was counted yet, so the report has no name for it.
    expect(find('usage-filter-agent')!.textContent).toBe('bob');
    await mounted.unmount();
    mounted = await mount(h(UsagePage));
    expect(asked()).toEqual(['all']);
  });
  it('a plan nobody knows the price of is chosen beside the sum', async () => {
    readReport.mockResolvedValue({ ...report, unknownPlans: ['codex'] });
    mounted = await mount(h(UsagePage));
    await click(find('usage-choose-plan'));
    const { useStore } = await import(/* @vite-ignore */ `${base}store`);
    expect(useStore.getState().ui.settingsSection).toMatchObject({ section: 'advanced', row: 'plans' });
  });
  it('starts with what is left on every account, with an own row of Codex, and keeps it while the report cannot be read', async () => {
    const in2h = Math.floor(Date.now() / 1000) + 7200;
    const account = (provider: string, id: string, email: string, active: boolean, usedPercent: number) => ({
      accountId: `${provider}:${id}`, provider, status: 'ok', email, windows: [{ id: '5h', usedPercent, resetsAt: in2h }], fetchedAt: Date.now(), source: 'live', active, managed: !active,
    });
    readUsage.mockResolvedValue({ providers: [account('claude', 'main', 'a@example.com', true, 95), account('claude', 's1', 'b@example.com', false, 5), account('codex', 'main', 'c@example.com', true, 40)] });
    readReport.mockRejectedValue(new Error('busy'));
    const { useStore } = await import(/* @vite-ignore */ `${base}store`);
    useStore.setState((st: any) => ({ s: { ...st.s, settings: { ...st.s.settings, language: 'pl' } } }));
    mounted = await mount(h(UsagePage));
    const page = find('usage-page')!;
    expect([...page.querySelectorAll('h2')].map((el) => el.textContent)).toEqual(['Zostało', 'Zużycie']);
    const words = (id: string) => find(`usage-card-${id}`)!.textContent;
    expect(words('claude:main')).toMatch(/^a@example\.comw użyciuClaude CodeZostało 5%5 godzin/);
    expect(words('claude:s1')).toMatch(/^b@example\.comClaude CodePrzełączZostało 95%5 godzin/);
    expect(words('codex:main')).toMatch(/^c@example\.comCodexZostało 60%5 godzin/);
    expect(find('usage-retry')).not.toBeNull();
    expect(await axeViolations(page)).toEqual([]);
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
  /** A read that ends when the test says so. */
  const slowReads = () => {
    const reads: { query: ReportQuery; answer: (usd: number) => Promise<void>; fail: () => Promise<void> }[] = [];
    readReport.mockImplementation((query) => new Promise((resolve, reject) => {
      reads.push({
        query,
        answer: (usd) => act(async () => resolve(withSum(usd))),
        fail: () => act(async () => reject(new Error('busy'))),
      });
    }));
    return reads;
  };
  const withSum = (apiUsd: number): UsageReport => ({ ...report, totals: { ...report.totals, apiUsd, cacheHitRate: apiUsd / 100 } });
  const sum = () => find('usage-figure-api')?.textContent!.replace(/\s/g, ' ') ?? null;
  const isWaiting = () => {
    const figures = find('usage-figures')!;
    return [figures.getAttribute('aria-busy') === 'true', figures.hasAttribute('data-waiting'), find('usage-waiting') !== null];
  };
  const change = () => act(async () => { for (const cb of [...listeners]) cb(); });

  it('hides the numbers of the old period from the click until the new ones are there', async () => {
    readReport.mockResolvedValue(withSum(12));
    mounted = await mount(h(UsagePage));
    expect([sum(), isWaiting()]).toEqual(['12,00 $', [false, false, false]]);
    await click(find('usage-tab-project'));
    const reads = slowReads();
    await click(find('usage-period-90'));
    expect([find('usage-period-90')!.getAttribute('aria-checked'), isWaiting()]).toEqual(['true', [true, true, true]]);
    await reads[0].answer(18);
    expect([sum(), isWaiting()]).toEqual(['18,00 $', [false, false, false]]);
    // The chosen table is still the chosen one.
    expect(find('usage-table-project')!.hidden).toBe(false);
    expect(reads.map(({ query }) => query)).toEqual([{ days: 90 }]);
  });
  it('a filter hides the old numbers as a period does', async () => {
    mounted = await mount(h(UsagePage));
    await choose('usage-filter');
    const reads = slowReads();
    await click(find('usage-filter-provider'));
    await click(find('select-option-codex'));
    expect(isWaiting()).toEqual([true, true, true]);
    // The report of the filter, and the one that names what can be chosen.
    await reads[0].answer(3);
    expect(isWaiting()).toEqual([true, true, true]);
    await reads[1].answer(7);
    expect([sum(), isWaiting()]).toEqual(['3,00 $', [false, false, false]]);
  });
  it('shows a read that ran to its end although something changed meanwhile, and reads once more', async () => {
    readReport.mockResolvedValue(withSum(12));
    mounted = await mount(h(UsagePage));
    const reads = slowReads();
    await click(find('usage-period-90'));
    for (let i = 0; i < 3; i++) await change();
    expect(reads).toHaveLength(1);
    await reads[0].answer(18);
    expect([sum(), isWaiting()]).toEqual(['18,00 $', [false, false, false]]);
    expect(reads.map(({ query }) => query)).toEqual([{ days: 90 }, { days: 90 }]);
    await change();
    await reads[1].answer(19);
    expect([sum(), reads.length]).toEqual(['19,00 $', 3]);
    await reads[2].answer(20);
    expect([sum(), reads.length]).toEqual(['20,00 $', 3]);
  });
  it('keeps the numbers of the period when a refresh fails, and shows none of another one when a new period fails', async () => {
    readReport.mockResolvedValue(withSum(12));
    mounted = await mount(h(UsagePage));
    const reads = slowReads();
    await change();
    await reads[0].fail();
    expect([sum(), find('usage-retry'), isWaiting()]).toEqual(['12,00 $', null, [false, false, false]]);
    await click(find('usage-period-90'));
    await reads[1].fail();
    expect([sum(), find('usage-retry') !== null, find('usage-tables')]).toEqual([null, true, null]);
    // Nor in "O tych kwotach": the menu is gone with the numbers.
    expect(find('usage-more')).toBeNull();
    await click(find('usage-retry'));
    await reads[2].answer(18);
    expect([sum(), find('usage-retry')]).toEqual(['18,00 $', null]);
  });
  it('"O tych kwotach" cannot be chosen before the numbers of the period are there, and never opens later by itself', async () => {
    readReport.mockResolvedValue(withSum(12));
    mounted = await mount(h(UsagePage));
    const reads = slowReads();
    await click(find('usage-period-90'));
    await choose('usage-about-open');
    expect(find('usage-about')).toBeNull();
    await press(find('usage-about-open')!, 'Escape');
    await reads[0].fail();
    await click(find('usage-period-7'));
    await reads[1].answer(6);
    expect([sum(), find('usage-about')]).toEqual(['6,00 $', null]);
    await choose('usage-about-open');
    expect(find('usage-figure-cache')!.textContent).toContain('6');
  });
  it('a period read before shows its numbers at once and reads them again behind', async () => {
    readReport.mockResolvedValue(withSum(12));
    mounted = await mount(h(UsagePage));
    const reads = slowReads();
    // Back before the other period was read, and back after it.
    await click(find('usage-period-90'));
    await click(find('usage-period-30'));
    expect([sum(), isWaiting()]).toEqual(['12,00 $', [false, false, false]]);
    await reads[1].answer(13);
    expect(sum()).toBe('13,00 $');
    await click(find('usage-period-90'));
    expect(isWaiting()).toEqual([true, true, true]);
    await reads[2].answer(18);
    await click(find('usage-period-30'));
    expect([sum(), isWaiting()]).toEqual(['13,00 $', [false, false, false]]);
    // The numbers are right also when the PC could not read them again.
    await reads[3].fail();
    expect([sum(), find('usage-retry')]).toEqual(['13,00 $', null]);
    await click(find('usage-period-90'));
    expect(sum()).toBe('18,00 $');
    await reads[4].answer(19);
    expect(sum()).toBe('19,00 $');
    expect(reads.map(({ query }) => query.days)).toEqual([90, 30, 90, 30, 90]);
  });
  it('a filter is another question than none, and taking it away shows the known numbers', async () => {
    readReport.mockResolvedValue(withSum(12));
    mounted = await mount(h(UsagePage));
    await choose('usage-filter');
    slowReads();
    await click(find('usage-filter-provider'));
    await click(find('select-option-codex'));
    expect(isWaiting()).toEqual([true, true, true]);
    await click(find('usage-filter-provider'));
    await click(find('select-option-'));
    expect([sum(), isWaiting()]).toEqual(['12,00 $', [false, false, false]]);
  });
  it('trying again takes the message away until the read ends, so a second failure is a new one', async () => {
    readReport.mockResolvedValue(withSum(12));
    mounted = await mount(h(UsagePage));
    const reads = slowReads();
    await click(find('usage-period-90'));
    await reads[0].fail();
    const first = document.querySelector('[role="alert"]');
    expect(first).not.toBeNull();
    await click(find('usage-retry'));
    expect([document.querySelector('[role="alert"]'), isWaiting()]).toEqual([null, [true, true, true]]);
    await reads[1].fail();
    const second = document.querySelector('[role="alert"]');
    expect([second !== null, second === first, sum()]).toEqual([true, false, null]);
    // A period that failed starts anew when it is chosen again.
    await click(find('usage-period-7'));
    await click(find('usage-period-90'));
    expect([find('usage-retry'), isWaiting()]).toEqual([null, [true, true, true]]);
  });
  it('trying again after the very first read failed holds the place of the figures', async () => {
    const reads = slowReads();
    mounted = await mount(h(UsagePage));
    await reads[0].fail();
    await click(find('usage-retry'));
    expect([find('usage-retry'), find('usage-loading') !== null]).toEqual([null, true]);
    await reads[1].answer(12);
    expect(sum()).toBe('12,00 $');
  });
  it('hides the waiting figures by its styles, and shows the placeholder a little later without a motion to turn off', () => {
    const css = readFileSync('src/renderer/src/usage/usage.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => [selector.trim().replace(/\s+/g, ' '), body.trim()]);
    const bodyOf = (selector: string) => rules.filter(([s]) => s === selector).map(([, body]) => body);
    expect(bodyOf('.usage-figures[data-waiting] > :not(.ui-card, .usage-wait), .usage-figures[data-waiting] > .ui-card > .ui-card__body > :not(.usage-breakdown-tabs)')).toEqual(['visibility: hidden;']);
    expect(bodyOf('.usage-wait')).toEqual([expect.stringMatching(/visibility: hidden; animation: usage-wait 0s 200ms forwards;/)]);
    expect(css).toMatch(/@keyframes usage-wait \{ to \{ visibility: visible; \} \}/);
    // Without its animation the placeholder would never come.
    expect(css).not.toMatch(/prefers-reduced-motion|animation: none/);
  });
  it('takes the filter lists from the report without filters', async () => {
    mounted = await mount(h(UsagePage));
    await choose('usage-filter');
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
    await choose('usage-more-tabs');
    await click(find('usage-tab-account'));
    expect(find('usage-table-account')!.textContent).toContain('Codex · a@example.com');
    await click(find('usage-tab-project'));
    expect(find('usage-table-project')!.textContent).toMatch(/Usunięty projekt|Removed project/);
  });
  it('still shows the page when the accounts cannot be read', async () => {
    readPlans.mockRejectedValue(new Error('busy'));
    mounted = await mount(h(UsagePage));
    await choose('usage-more-tabs');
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
