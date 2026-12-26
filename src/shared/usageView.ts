// What the Usage page and the cell cost show, without any UI (plan 07): money, token and rate texts in the shown language,
// the hero figures, the banners, the filter lists, the chart data and the rows of the breakdown tables. Money is always written by `formatUsd`; an unknown value is `null`
// here and the translated word "nieznane" on screen, never zero.

import { providerColor } from '../renderer/src/theme/tokens';
import type { ChartSeries } from './chartFormat';
import type { MessageKey, MessageParams } from './i18n';
import type { ProviderId } from './providers';
import { BUILTIN_PROVIDER_IDS } from './providers.gen';
import { normalizeUsagePlans, type BreakdownRow, type LedgerStatus, type PlanInfo, type ReportQuery, type SessionCost, type TokenCounts, type UsagePlans, type UsageReport } from './usageLedger';

/** What the chart and the tables count. */
export type UsageMetric = 'cost' | 'tokens';

/** The filters of a report (the rest of a `ReportQuery` is the period). */
export type UsageFilters = { providers?: string[]; projectId?: string; agentRef?: string };

/** One figure of the hero; `value` is `null` when it is not known. */
export type HeroFigure = { id: 'api' | 'tokens' | 'cache' | 'paid' | 'saved' | 'value'; label: MessageKey; value: string | null };

export type UsageBanner = { tone: 'info' | 'warning'; key: MessageKey; params: Record<string, string>; canChoosePlan?: boolean };

export type UsageFilterOption = { value: string; label: string };
export type UsageFilterOptions = { providers: UsageFilterOption[]; projects: UsageFilterOption[]; agents: UsageFilterOption[] };
export type UsageFilterDim = 'provider' | 'project' | 'agent';

/** The breakdown tables, in the order of their tabs. */
export const USAGE_DIMS = ['model', 'provider', 'project', 'agent', 'account', 'role', 'day'] as const;
export type UsageDim = (typeof USAGE_DIMS)[number];

/** One row of a breakdown table; `cost` and `cache` are `null`, and `share` is empty, when they are not known. */
export type UsageTableRow = { key: string; label: string; cost: string | null; share: string; tokens: string; cache: string | null };

/** The key of the breakdown row that gathers records without a project, an agent or a role. */
export const NONE = 'none';

/** The vendors' public price pages behind `prices.json` (test/usage-view.test.ts keeps the list equal to the table's sources). */
export const PRICE_SOURCES: readonly { provider: ProviderId; url: string }[] = [
  { provider: 'claude', url: 'https://platform.claude.com/docs/en/about-claude/pricing' },
  { provider: 'codex', url: 'https://developers.openai.com/api/docs/pricing' },
];

/** A plan of the plan table: its monthly price in USD and the account plan labels (`ProviderUsage.plan`, lower case) that mean it. */
export type PlanOption = { provider: ProviderId; id: string; name: string; monthlyUsd: number; hints: readonly string[] };

/** The plans of `plans.json`, in its order (test/usage-settings.test.ts keeps the list equal to the table). */
export const PLAN_OPTIONS: readonly PlanOption[] = [
  { provider: 'claude', id: 'claude-pro', name: 'Pro', monthlyUsd: 20, hints: ['pro'] },
  { provider: 'claude', id: 'claude-max-5x', name: 'Max', monthlyUsd: 100, hints: ['max 5x'] },
  { provider: 'claude', id: 'claude-max-20x', name: 'Ultra', monthlyUsd: 200, hints: ['max 20x'] },
  { provider: 'codex', id: 'chatgpt-free', name: 'ChatGPT Free', monthlyUsd: 0, hints: ['free'] },
  { provider: 'codex', id: 'chatgpt-plus', name: 'ChatGPT Plus', monthlyUsd: 20, hints: ['plus'] },
  { provider: 'codex', id: 'chatgpt-pro-100', name: 'ChatGPT Pro 100', monthlyUsd: 100, hints: [] },
  { provider: 'codex', id: 'chatgpt-pro-200', name: 'ChatGPT Pro 200', monthlyUsd: 200, hints: [] },
  { provider: 'codex', id: 'chatgpt-pro-500', name: 'ChatGPT Pro 500', monthlyUsd: 500, hints: [] },
];

/** What Settings can say about an account's plan: as the app reads it, a plan of the table, or an own monthly amount. */
export type PlanChoice = { kind: 'auto' } | { kind: 'plan'; planId: string } | { kind: 'amount'; monthlyUsd: number };

/** `settings.usagePlans` with the choice for one account; automatic removes its entry, and no entries are `undefined`. */
export function applyPlanChoice(plans: UsagePlans | undefined, accountKey: string, choice: PlanChoice): UsagePlans | undefined {
  const next: UsagePlans = { ...plans };
  if (choice.kind === 'auto') delete next[accountKey];
  else next[accountKey] = choice.kind === 'plan' ? { planId: choice.planId } : { monthlyUsd: choice.monthlyUsd, currency: 'USD' };
  return normalizeUsagePlans(next);
}

/**
 * The choice that counts for an account, as `resolve_plans` of the ledger takes it: the amount first, then the plan; a plan of
 * another provider, or one the table no longer has, is automatic.
 */
export function planChoiceOf(info: PlanInfo, plans: UsagePlans | undefined): PlanChoice {
  const entry = plans?.[info.accountKey];
  if (entry?.monthlyUsd !== undefined) return { kind: 'amount', monthlyUsd: entry.monthlyUsd };
  const plan = PLAN_OPTIONS.find((p) => p.id === entry?.planId && p.provider === info.provider);
  return plan ? { kind: 'plan', planId: plan.id } : { kind: 'auto' };
}

/**
 * The plan an account has without a choice of the user; `null` when it is not known. While a choice is on, `info` holds the
 * chosen plan, so the plan label of the account card says it.
 */
export function automaticPlan(info: PlanInfo, accountPlan: string | undefined): PlanOption | null {
  const hint = accountPlan?.trim().toLowerCase();
  return PLAN_OPTIONS.find((p) => p.provider === info.provider && (hint ? p.hints.includes(hint) : info.source === 'auto' && p.id === info.planId)) ?? null;
}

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

/** An amount on the chart axis, without cents that say nothing ("80 $", "2,5 $"). */
export function formatUsdTick(n: number, lang: string): string {
  return new Intl.NumberFormat(lang, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(n);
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

/** The processed tokens, counted as in the report (cached reads are not processed); `null` when none of the counts is known. */
function processedTokens(t: TokenCounts): number | null {
  const known = [t.inputUncached, t.cacheWrite5m, t.cacheWrite1h, t.output, t.reasoning].filter((n) => n !== null);
  return known.length ? known.reduce((sum, n) => sum + n, 0) : null;
}

/** The tooltip of a session's cost, one fact per line; what is not known has no line. */
export function cellCostTitle(cost: SessionCost, tr: (key: MessageKey, params?: MessageParams) => string, lang: string, providerName: string): string {
  const usd = formatUsd(cost.usd, lang);
  const tokens = processedTokens(cost.tokens);
  const rate = formatRate(cost.cacheHitRate, lang);
  const source = cost.source === 'reported' ? tr('zgłoszony przez {provider}', { provider: providerName }) : tr(cost.source === 'mixed' ? 'mieszany' : 'szacunek');
  return [
    usd === null ? '' : tr('Koszt sesji: {cost}', { cost: usd }),
    tokens === null ? '' : tr('Tokeny: {tokens}', { tokens: formatTokens(tokens, lang) }),
    rate === null ? '' : tr('Trafienia w cache: {rate}', { rate }),
    cost.model ? tr('Model: {model}', { model: cost.model }) : '',
    tr('Źródło: {source}', { source }),
  ].filter(Boolean).join('\n');
}

const DAY_FORMATS: Record<'long' | 'medium' | 'short', Intl.DateTimeFormatOptions> = {
  long: { dateStyle: 'long' },
  medium: { day: 'numeric', month: 'short', year: 'numeric' },
  short: { day: 'numeric', month: 'short' },
};

/** A ledger day (`YYYY-MM-DD`, a local calendar day) written out, by default in full; any other text stays as it is. */
export function formatDay(day: string, lang: string, form: keyof typeof DAY_FORMATS = 'long'): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  return new Intl.DateTimeFormat(lang, DAY_FORMATS[form]).format(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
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
 * data, models without a price, plans without a price, and the first day of the history (its `date` is the ledger day, see `formatDay`).
 */
export function usageBanners(report: UsageReport, status: LedgerStatus, providerName: (id: string) => string, modelName: (id: string) => string = (id) => id): UsageBanner[] {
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
      params: { models: unique(report.unpriced.map((u) => modelName(u.model))) },
    });
  }
  if (report.unknownPlans?.length) {
    out.push({
      tone: 'warning',
      key: 'Nie wiadomo, ile kosztuje plan {providers}, więc „Faktycznie płacisz”, oszczędność i wartość za 1 $ go nie obejmują.',
      canChoosePlan: true,
      params: { providers: unique(report.unknownPlans.map(providerName)) },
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

/** The place of a provider in the registry; custom ones and endpoints come after the built-in ones. */
function registryPlace(id: string): number {
  const at = (BUILTIN_PROVIDER_IDS as readonly string[]).indexOf(id);
  return at < 0 ? BUILTIN_PROVIDER_IDS.length : at;
}

/**
 * The chart of the report's buckets: one series per provider in registry order. A provider without records in a bucket used
 * nothing (0); records without a known cost are `null`, never 0.
 */
export function chartData(report: UsageReport, metric: UsageMetric, label: (provider: string) => string, lang: string): { labels: string[]; series: ChartSeries[]; unit: string } {
  const providers = report.byProvider.map((row) => row.key).sort((a, b) => registryPlace(a) - registryPlace(b));
  return {
    labels: report.series.map((row) => formatDay(row.day, lang, 'short')),
    series: providers.map((id) => ({
      id,
      label: label(id),
      color: providerColor(id),
      values: report.series.map((row) => {
        const used = row.byProvider[id];
        if (!used) return 0;
        return metric === 'cost' ? used.usd : used.tokens;
      }),
    })),
    unit: metric === 'cost' ? 'USD' : '',
  };
}

type DimRow = Omit<BreakdownRow, 'label' | 'share'> & { share: number | null };

/** The days (or weeks) that have records, newest first: the providers summed, an unknown cost left out as in the totals. */
function dayRows(report: UsageReport): Omit<BreakdownRow, 'label'>[] {
  const total = report.totals.apiUsd ?? 0;
  return report.series.flatMap(({ day, byProvider }) => {
    const used = Object.values(byProvider);
    if (used.length === 0) return [];
    const known = used.flatMap((p) => (p.usd === null ? [] : [p.usd]));
    const usd = known.length ? known.reduce((sum, v) => sum + v, 0) : null;
    const tokens = used.reduce((sum, p) => sum + p.tokens, 0);
    // The report's own rule for a share: of the cost, or of the tokens when nothing in the period has a cost.
    const share = total > 0 ? (usd ?? 0) / total : tokens / Math.max(1, report.totals.tokens);
    return [{ key: day, usd, share, tokens, cacheHitRate: null }];
  }).reverse();
}

/** The rows of one breakdown for the counted metric; the share is `null` for a row whose cost is not known. */
function dimRows(report: UsageReport, dim: UsageDim, metric: UsageMetric): DimRow[] {
  const breakdowns = { model: report.byModel, provider: report.byProvider, project: report.byProject, agent: report.byAgent, account: report.byAccount, role: report.byRole };
  const rows = dim === 'day' ? dayRows(report) : breakdowns[dim];
  if (metric === 'cost') return rows.map((row) => ({ ...row, share: row.usd === null ? null : row.share }));
  // Not every record has an agent or an account, so their rows are a part of the whole period; the others add up to it.
  const whole = dim === 'agent' || dim === 'account' ? report.totals.tokens : rows.reduce((sum, row) => sum + row.tokens, 0);
  const shared = rows.map((row) => ({ ...row, share: whole > 0 ? row.tokens / whole : 0 }));
  return dim === 'day' ? shared : shared.sort((a, b) => b.tokens - a.tokens);
}

/** The shares (0 to 1) behind the texts of `tableRows`, by row key; `null` when not known. */
export const usageShares = (report: UsageReport, dim: UsageDim, metric: UsageMetric): ReadonlyMap<string, number | null> =>
  new Map(dimRows(report, dim, metric).map((row) => [row.key, row.share]));

/** The texts of one breakdown table: the largest share of the counted metric first, days newest first. */
export function tableRows(report: UsageReport, dim: UsageDim, metric: UsageMetric, label: (dim: UsageDim, key: string) => string, lang: string): UsageTableRow[] {
  return dimRows(report, dim, metric).map((row) => ({
    key: row.key,
    label: label(dim, row.key),
    cost: formatUsd(row.usd, lang),
    share: formatRate(row.share, lang) ?? '',
    tokens: formatTokens(row.tokens, lang),
    cache: formatRate(row.cacheHitRate, lang),
  }));
}
