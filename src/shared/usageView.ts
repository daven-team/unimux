// What the Usage page and the cell cost show, without any UI (plan 07): money, token and rate texts in the shown language,
// the hero figures, the banners and the filter lists. Money is always written by `formatUsd`; an unknown value is `null`
// here and the translated word "nieznane" on screen, never zero.

import type { MessageKey } from './i18n';
import type { ProviderId } from './providers';
import type { LedgerStatus, ReportQuery, UsageReport } from './usageLedger';

/** What the chart and the tables count. */
export type UsageMetric = 'cost' | 'tokens';

/** The filters of a report (the rest of a `ReportQuery` is the period). */
export type UsageFilters = { providers?: string[]; projectId?: string; agentRef?: string };

/** One figure of the hero; `value` is `null` when it is not known. */
export type HeroFigure = { id: 'api' | 'tokens' | 'cache' | 'paid' | 'saved' | 'value'; label: MessageKey; value: string | null };

export type UsageBanner = { tone: 'info' | 'warning'; key: MessageKey; params: Record<string, string> };

export type UsageFilterOption = { value: string; label: string };
export type UsageFilterOptions = { providers: UsageFilterOption[]; projects: UsageFilterOption[]; agents: UsageFilterOption[] };
export type UsageFilterDim = 'provider' | 'project' | 'agent';

/** The key of the breakdown row that gathers records without a project, an agent or a role. */
const NONE = 'none';

/** The vendors' public price pages behind `prices.json` (test/usage-view.test.ts keeps the list equal to the table's sources). */
export const PRICE_SOURCES: readonly { provider: ProviderId; url: string }[] = [
  { provider: 'claude', url: 'https://platform.claude.com/docs/en/about-claude/pricing' },
  { provider: 'codex', url: 'https://developers.openai.com/api/docs/pricing' },
];

/** The smallest amount written out; anything closer to zero reads as "under a cent", so it is not taken for nothing. */
const CENT = 0.01;

/** An amount in USD the way `lang` writes it ("$1.84", "1,84 $"); `null` when it is not known. */
export function formatUsd(n: number | null, lang: string): string | null {
  if (n === null || !Number.isFinite(n)) return null;
  const money = new Intl.NumberFormat(lang, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' });
  if (n > 0 && n < CENT) return `<${money.format(CENT)}`;
  if (n < 0 && n > -CENT) return `>${money.format(-CENT)}`;
  return money.format(n);
}

/** A token count: every digit up to 10 000, compact above ("1.2M", "1,2 mln"). */
export function formatTokens(n: number, lang: string): string {
  const compact: Intl.NumberFormatOptions = n > 10_000 ? { notation: 'compact', maximumFractionDigits: 1 } : { maximumFractionDigits: 0 };
  return new Intl.NumberFormat(lang, compact).format(n);
}

/** A share from 0 to 1 as whole percents; `null` when it is not known. */
export function formatRate(r: number | null, lang: string): string | null {
  if (r === null || !Number.isFinite(r)) return null;
  return new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 0 }).format(r);
}

/** A ledger day (`YYYY-MM-DD`, a local calendar day) written out; any other text stays as it is. */
export function formatDay(day: string, lang: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  return new Intl.DateTimeFormat(lang, { dateStyle: 'long' }).format(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

/** The six figures at the top of the page, always all of them and in this order. */
export function heroFigures(report: UsageReport, lang: string): HeroFigure[] {
  const t = report.totals;
  return [
    { id: 'api', label: 'Wartość według cen API', value: formatUsd(t.apiUsd, lang) },
    { id: 'tokens', label: 'Przetworzone tokeny', value: formatTokens(t.tokens, lang) },
    { id: 'cache', label: 'Trafienia w cache', value: formatRate(t.cacheHitRate, lang) },
    { id: 'paid', label: 'Faktycznie płacisz', value: formatUsd(t.paidUsd, lang) },
    { id: 'saved', label: 'Oszczędność na planach', value: formatUsd(t.savedUsd, lang) },
    { id: 'value', label: 'Wartość za 1 $', value: formatUsd(t.valuePerDollar, lang) },
  ];
}

const unique = (values: string[]): string => [...new Set(values)].join(', ');

/**
 * What the reader has to know about the numbers: a log of a newer version, the history still being read, turns without token
 * data, models without a price, and the first day of the history (its `date` is the ledger day, see `formatDay`).
 */
export function usageBanners(report: UsageReport, status: LedgerStatus, providerName: (id: string) => string): UsageBanner[] {
  const out: UsageBanner[] = [];
  if (status.readOnly) out.push({ tone: 'info', key: 'Dziennik użycia zapisała nowsza wersja unimux; pokazuję go bez zmian.', params: {} });
  const { running, filesDone, filesTotal } = status.backfill;
  // Before the files are listed there is no count to show.
  if (running && filesTotal > 0) {
    out.push({ tone: 'info', key: 'Wczytywanie historii: {done} z {total} plików', params: { done: String(filesDone), total: String(filesTotal) } });
  }
  if (report.missingUsage.length) {
    out.push({
      tone: 'warning',
      key: 'Niektóre tury dostawców {providers} nie mają danych o tokenach; sumy ich nie obejmują.',
      params: { providers: unique(report.missingUsage.map((m) => providerName(m.provider))) },
    });
  }
  if (report.unpriced.length) {
    out.push({
      tone: 'warning',
      key: 'Niektóre modele nie mają cen ({models}); koszt ich nie obejmuje.',
      params: { models: unique(report.unpriced.map((u) => u.model)) },
    });
  }
  const historyFrom = status.historyFrom ?? report.historyFrom;
  if (historyFrom) out.push({ tone: 'info', key: 'Historia od {date}', params: { date: historyFrom } });
  return out;
}

/** Whether the query narrows the report to a provider, a project or an agent. */
export const hasUsageFilter = (q: ReportQuery): boolean => !!q.providers?.length || q.projectId !== undefined || q.agentRef !== undefined;

/** The query with one filter set, or cleared by an empty value; the period and the other filters stay. */
export function withUsageFilter(q: ReportQuery, dim: UsageFilterDim, value: string): ReportQuery {
  const next: ReportQuery = { ...q };
  if (dim === 'provider') {
    if (value) next.providers = [value]; else delete next.providers;
  } else if (dim === 'project') {
    if (value) next.projectId = value; else delete next.projectId;
  } else if (value) next.agentRef = value;
  else delete next.agentRef;
  return next;
}

/**
 * The filter lists: the keys of the unfiltered report's breakdowns. `label` answers `null` for a key that cannot be named (a
 * project that was removed), which is left out. The chosen value always stays in its list, also when the period has no data
 * for it, so a filter that is on is never hidden.
 */
export function usageFilterOptions(unfiltered: UsageReport, q: ReportQuery, label: (dim: UsageFilterDim, key: string) => string | null): UsageFilterOptions {
  const list = (dim: UsageFilterDim, rows: readonly { key: string }[], chosen: string | undefined): UsageFilterOption[] => {
    const out: UsageFilterOption[] = [];
    for (const { key } of rows) {
      const name = key === NONE ? null : label(dim, key);
      if (name !== null) out.push({ value: key, label: name });
    }
    if (chosen !== undefined && !out.some((o) => o.value === chosen)) out.push({ value: chosen, label: label(dim, chosen) ?? chosen });
    return out;
  };
  return {
    providers: list('provider', unfiltered.byProvider, q.providers?.[0]),
    projects: list('project', unfiltered.byProject, q.projectId),
    agents: list('agent', unfiltered.byAgent, q.agentRef),
  };
}
