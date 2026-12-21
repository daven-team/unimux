// @vitest-environment jsdom
// The Usage page (1.3.0, plan 07): the pure view with a report, and the page that reads the ledger.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LedgerStatus, ReportQuery, UsageReport } from '../src/shared/usageLedger';
import { axeViolations, mount, type Mounted } from './helpers/dom';

const report: UsageReport = JSON.parse(readFileSync('test/fixtures/usage-ledger/report.json', 'utf8'));
const status: LedgerStatus = { historyFrom: '2026-10-01', backfill: { running: false, filesDone: 9, filesTotal: 9 }, readOnly: false };
const props = {
  report, status, query: { days: 30 } as ReportQuery, metric: 'cost', onQuery() {}, onMetric() {}, onOpenSource() {}, providerName: (id: string) => id,
  filterOptions: { providers: [{ value: 'claude', label: 'Claude' }], projects: [], agents: [] },
};

const readReport = vi.fn<(q: ReportQuery) => Promise<UsageReport>>();
const readStatus = vi.fn<() => Promise<LedgerStatus>>();
const listeners = new Set<() => void>();
const mc: Record<string, unknown> = {
  platform: 'win32',
  ledger: { report: readReport, status: readStatus },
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
    const html = render(UsagePageView, { ...props, report: { ...report, totals: { ...report.totals, tokens: 0 } }, status: { ...status, backfill: { running: true, filesDone: 2, filesTotal: 9 } } });
    expect(html).toContain('Brak danych o użyciu w tym okresie');
    expect(html).toContain('Wczytywanie historii: 2 z 9 plików');
    expect(html).not.toContain('data-testid="usage-hero"');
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
  it('explains the estimates with the day and the sources of the prices, and has no accessibility problems', async () => {
    const onOpenSource = vi.fn();
    const mounted = await mount(h(UsagePageView, { ...props, onOpenSource }));
    const about = find('usage-about')!;
    expect(about.textContent).toContain('Ceny sprawdzone 21 grudnia 2026. Źródła:');
    await click(find('usage-source-codex'));
    expect(onOpenSource).toHaveBeenCalledWith('https://developers.openai.com/api/docs/pricing');
    expect(await axeViolations(mounted.container)).toEqual([]);
    await mounted.unmount();
  });
  it('has no fixed colour, size or radius in its styles', () => {
    const css = readFileSync('src/renderer/src/usage/usage.css', 'utf8');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|backdrop-filter/i);
    expect([...css.matchAll(/^\s*\.([a-z-]+)/gm)].every((m) => m[1].startsWith('usage-'))).toBe(true);
  });
  it('shares no class name with the app styles, where the limits panel has its own usage-* rules', () => {
    const classes = (file: string) => new Set([...readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\.(usage-[\w-]+)/g)].map((m) => m[1]));
    const app = classes('src/renderer/src/styles.css');
    expect(app.has('usage-head')).toBe(true);
    expect([...classes('src/renderer/src/usage/usage.css')].filter((name) => app.has(name))).toEqual([]);
  });
});

describe('UsagePage', () => {
  let mounted: Mounted | null = null;
  beforeEach(() => {
    readReport.mockReset().mockResolvedValue(report);
    readStatus.mockReset().mockResolvedValue(status);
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
