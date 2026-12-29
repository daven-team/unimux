// The Usage page's view logic (1.3.0, plan 07): money, tokens and rates in the shown language, the sums, the notes
// and the filter lists.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  chartData, formatDay, formatRate, formatTokens, formatUsd, formatUsdTick, historyNote, PRICE_SOURCES, tableRows, usageFilterOptions,
  usageGaps, usageShares, usageSums, withUsageFilter,
} from '../src/shared/usageView';
import type { LedgerStatus, UsageReport } from '../src/shared/usageLedger';

const report: UsageReport = JSON.parse(readFileSync('test/fixtures/usage-ledger/report.json', 'utf8'));
const status: LedgerStatus = { historyFrom: '2026-10-01', backfill: { running: false, filesDone: 9, filesTotal: 9 }, readOnly: false };
/** Intl separates with no-break spaces; the tests read them as plain ones. */
const plain = (text: string | null) => text?.replace(/[\u00a0\u202f]/g, ' ') ?? null;

describe('usage view', () => {
  it('formats money honestly', () => {
    expect(formatUsd(1.844, 'en')).toBe('$1.84');
    expect(formatUsd(1234.5, 'en')).toBe('$1,234.50');
    expect(formatUsd(0.004, 'en')).toBe('<$0.01');
    expect(formatUsd(null, 'en')).toBeNull();
    expect(formatUsd(1.84, 'pl')).toContain('1,84');
    expect(formatTokens(1_234_567, 'en')).toBe('1.2M');
    expect(formatRate(0.5, 'en')).toBe('50%');
  });
  it('writes money the way the shown language does', () => {
    expect(plain(formatUsd(1.84, 'pl'))).toBe('1,84 $');
    expect(plain(formatUsd(0.004, 'pl'))).toBe('<0,01 $');
    expect(plain(formatUsd(1.84, 'de'))).toBe('1,84 $');
  });
  it('keeps the sign, a real zero and a tiny negative amount apart', () => {
    expect(formatUsd(0, 'en')).toBe('$0.00');
    expect(formatUsd(-12.5, 'en')).toBe('-$12.50');
    expect(formatUsd(-0.004, 'en')).toBe('>-$0.01');
    expect(formatUsd(Number.NaN, 'en')).toBeNull();
  });
  it('shortens token counts only above 10 000', () => {
    expect(formatTokens(0, 'en')).toBe('0');
    expect(formatTokens(10_000, 'en')).toBe('10,000');
    expect(formatTokens(12_345, 'en')).toBe('12.3K');
    expect(plain(formatTokens(48_600_000, 'pl'))).toBe('48,6 mln');
    expect(formatRate(null, 'en')).toBeNull();
  });
  it('writes a ledger day as a local date', () => {
    expect(formatDay('2026-11-02', 'pl')).toBe('2 listopada 2026');
    expect(formatDay('2026-11-02', 'en')).toBe('November 2, 2026');
    expect(formatDay('soon', 'en')).toBe('soon');
    expect(formatDay('2026-12-15', 'pl', 'medium')).toBe('15 gru 2026');
    expect(formatDay('2026-12-15', 'pl', 'short')).toBe('15 gru');
  });

  it('shows unknown sums as unknown, never as zero', () => {
    const sums = usageSums({ ...report, totals: { ...report.totals, apiUsd: null, paidUsd: null } }, 'en');
    expect([sums.api, sums.paid]).toEqual([null, null]);
    expect(sums.tokens).not.toBeNull();
  });
  it('shows a loss on the plans with a minus sign', () => {
    const sums = usageSums({ ...report, totals: { ...report.totals, paidUsd: 20, savedUsd: -12.5, valuePerDollar: 0.375 } }, 'en');
    expect([sums.paid, sums.saved, sums.value]).toEqual(['$20.00', '-$12.50', '$0.38']);
  });

  it('says what the sums leave out: turns without tokens, models without a price and plans nobody knows the price of', () => {
    const r = { ...report, missingUsage: [{ provider: 'opencode', turns: 3 }], unpriced: [{ provider: 'claude', model: 'mystery', tokens: 5 }], unknownPlans: ['codex'] };
    expect(usageGaps(r, (id) => id.toUpperCase()).map(({ params }) => params)).toEqual([{ providers: 'OPENCODE' }, { models: 'mystery' }, { providers: 'CODEX' }]);
    expect(usageGaps({ ...report, missingUsage: [], unpriced: [], unknownPlans: [] }, (id) => id)).toEqual([]);
  });
  it('says that the history is being read, but gives no file count before the files are listed', () => {
    const reading = (filesDone: number, filesTotal: number, running = true) => historyNote({ ...status, backfill: { running, filesDone, filesTotal } });
    expect(reading(2, 9)?.params).toEqual({ done: '2', total: '9' });
    expect([reading(0, 0), reading(9, 9, false)]).toEqual([null, null]);
  });

  it('lists the filters from the breakdowns, without the rows of no project or agent', () => {
    const label = (dim: string, key: string) => (key === 'p2' ? null : `${dim}:${key}`);
    expect(usageFilterOptions(report, { days: 30 }, label)).toEqual({
      providers: [{ value: 'claude', label: 'provider:claude' }, { value: 'codex', label: 'provider:codex' }],
      projects: [{ value: 'p1', label: 'project:p1' }],
      agents: [],
    });
  });
  it('keeps the chosen filter in its list when the period has no data for it', () => {
    const options = usageFilterOptions(report, { days: 7, providers: ['gemini'], projectId: 'gone', agentRef: 'user:x' }, (_dim, key) => (key === 'gone' ? null : key));
    expect(options.providers.map((o) => o.value)).toEqual(['claude', 'codex', 'gemini']);
    expect(options.projects).toEqual([{ value: 'p1', label: 'p1' }, { value: 'p2', label: 'p2' }, { value: 'gone', label: 'gone' }]);
    expect(options.agents).toEqual([{ value: 'user:x', label: 'user:x' }]);
  });
  it('sets and clears one filter and leaves the others', () => {
    expect(withUsageFilter({ days: 30, projectId: 'p1' }, 'provider', 'codex')).toEqual({ days: 30, projectId: 'p1', providers: ['codex'] });
    const cleared = withUsageFilter({ days: 30, projectId: 'p1', providers: ['codex'] }, 'project', '');
    expect(cleared).toEqual({ days: 30, providers: ['codex'] });
    expect('projectId' in cleared).toBe(false);
  });

  it('builds one series per provider with unknown money as null', () => {
    const d = chartData(report, 'cost', (p) => p, 'en');
    expect(d.labels.length).toBe(report.series.length);
    expect(new Set(d.series.map((s) => s.id))).toEqual(new Set(report.byProvider.map((b) => b.key)));
    expect(chartData(report, 'tokens', (p) => p, 'en').series.every((s) => s.values.every((v) => v !== null))).toBe(true);
    const unpriced = { ...report, series: [{ day: '2026-12-21', byProvider: { claude: { usd: null, tokens: 5 } } }] };
    // Tokens without a price are unknown money; a provider without records that day cost nothing.
    expect(chartData(unpriced, 'cost', (p) => p, 'en').series.map((s) => [s.id, s.values])).toEqual([['claude', [null]], ['codex', [0]]]);
  });
  it('orders the series like the provider registry, custom ones last, with their colours and names', () => {
    const row = (key: string) => ({ key, label: key, usd: 1, share: 0.25, tokens: 1, cacheHitRate: null });
    const d = chartData({ ...report, byProvider: ['custom-x', 'gemini', 'codex', 'claude'].map(row) }, 'cost', (p) => p.toUpperCase(), 'pl');
    expect(d.series.map((s) => s.id)).toEqual(['claude', 'codex', 'gemini', 'custom-x']);
    expect(d.series[0]).toMatchObject({ label: 'CLAUDE', color: 'var(--provider-claude)' });
    expect(d.labels.at(-1)).toBe('21 gru');
  });
  it('writes axis amounts without empty cents', () => {
    expect(plain(formatUsdTick(80, 'pl'))).toBe('80 $');
    expect(plain(formatUsdTick(2.5, 'pl'))).toBe('2,5 $');
    expect(formatUsdTick(0, 'en')).toBe('$0');
  });

  it('table rows follow the metric and name the empty keys', () => {
    const rows = tableRows({ ...report, byProject: [{ key: 'none', label: 'none', usd: null, share: 1, tokens: 10, cacheHitRate: null }] }, 'project', 'tokens', (_d, k) => (k === 'none' ? 'Bez projektu' : k), 'en');
    expect(rows).toEqual([{ key: 'none', label: 'Bez projektu', cost: null, share: '100%', tokens: '10', cache: null }]);
    expect(tableRows(report, 'day', 'cost', (_d, k) => k, 'en')[0].key).toBe(report.toDay);
  });
  it('gives no share of the cost to a row whose cost is not known', () => {
    const rows = tableRows(report, 'model', 'cost', (_d, k) => k, 'en');
    expect(rows.map((r) => [r.key, r.cost, r.share])).toEqual([['claude-opus-5-1', '$4.50', '60%'], ['gpt-6.1-sol', '$3.00', '40%'], ['mystery', null, '']]);
    expect(usageShares(report, 'model', 'cost').get('mystery')).toBeNull();
  });
  it('sorts by tokens when tokens are counted', () => {
    const row = (key: string, usd: number, tokens: number) => ({ key, label: key, usd, share: 0, tokens, cacheHitRate: null });
    const ranked = { ...report, byAccount: [row('worker', 4, 10), row('none', 3.5, 20)] };
    expect(tableRows(ranked, 'account', 'cost', (_d, k) => k, 'en').map((r) => r.key)).toEqual(['worker', 'none']);
    expect(tableRows(ranked, 'account', 'tokens', (_d, k) => k, 'en').map((r) => r.key)).toEqual(['none', 'worker']);
  });
  it('keeps the share of accounts a share of everything, since not every record has an account', () => {
    expect(tableRows(report, 'account', 'cost', (_d, k) => k, 'en')[0].share).toBe('40%');
    expect(tableRows(report, 'account', 'tokens', (_d, k) => k, 'en')[0].share).toBe('50%');
  });
  it('sums the providers of a day, newest first, and leaves out days without records', () => {
    const rows = tableRows(report, 'day', 'cost', (_d, k) => k, 'en');
    expect(rows).toEqual([
      { key: '2026-12-21', label: '2026-12-21', cost: '$3.50', share: '47%', tokens: '1M', cache: null },
      { key: '2026-12-20', label: '2026-12-20', cost: '$4.00', share: '53%', tokens: '1M', cache: null },
    ]);
  });

  it('names every page the price table comes from', () => {
    const prices = JSON.parse(readFileSync('src-tauri/crates/unimux-usage/prices.json', 'utf8')) as { entries: { provider: string; sourceUrl: string }[] };
    const wanted = new Set(prices.entries.map((e) => `${e.provider} ${e.sourceUrl}`));
    expect(new Set(PRICE_SOURCES.map((s) => `${s.provider} ${s.url}`))).toEqual(wanted);
  });
});
