// The usage ledger's shared types and pure helpers (plan 07): the per-account plan prices of `settings.usagePlans`, the
// `ledger:*` API of window.mc (contract 7.4) and the report types the Rust side (`unimux-usage`) writes.

import type { ProviderId } from './providers';

/** What an account's plan costs a month, keyed by the account key (`"acct-"` + 16 hex, never the identity). */
export type UsagePlans = Record<string, { planId?: string; monthlyUsd?: number; currency?: 'USD' }>;

const ACCOUNT_KEY = /^acct-[0-9a-f]{16}$/;
const PLAN_ID = /^[a-z0-9-]{1,40}$/;
/** The most entries kept (the first ones in key order). */
export const MAX_USAGE_PLANS = 64;
/** The highest monthly price accepted, in USD. */
export const MAX_MONTHLY_USD = 10000;

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * `settings.usagePlans`: only well-formed account keys, plan ids of lower-case letters, digits and hyphens, a monthly price
 * from 0 to 10000 USD rounded to cents and the currency `'USD'`; an entry with nothing valid is dropped, an empty map is
 * `undefined` (the key stays absent). The Rust twin is `normalize::usage_plans::normalize_usage_plans`.
 */
export function normalizeUsagePlans(v: unknown): UsagePlans | undefined {
  if (!isPlainObject(v)) return undefined;
  const out: UsagePlans = {};
  let count = 0;
  for (const key of Object.keys(v)) {
    if (count >= MAX_USAGE_PLANS) break;
    const entry = v[key];
    if (!ACCOUNT_KEY.test(key) || !isPlainObject(entry)) continue;
    const plan: UsagePlans[string] = {};
    if (typeof entry.planId === 'string' && PLAN_ID.test(entry.planId)) plan.planId = entry.planId;
    const usd = entry.monthlyUsd;
    if (typeof usd === 'number' && Number.isFinite(usd) && usd >= 0 && usd <= MAX_MONTHLY_USD) plan.monthlyUsd = Math.round(usd * 100) / 100;
    if (entry.currency === 'USD') plan.currency = 'USD';
    if (Object.keys(plan).length === 0) continue;
    out[key] = plan;
    count++;
  }
  return count ? out : undefined;
}

/** Token counts of a request, a session or a thread; `null` when the source did not report that count (not zero). */
export interface TokenCounts {
  inputUncached: number | null;
  inputCached: number | null;
  cacheWrite5m: number | null;
  cacheWrite1h: number | null;
  output: number | null;
  reasoning: number | null;
}

/** `ledger:report`: the period ending today, optionally narrowed to providers, a project or an agent. */
export interface ReportQuery {
  days: 7 | 30 | 90;
  providers?: ProviderId[];
  projectId?: string;
  agentRef?: string;
}

/** `ledger:costs`: the sessions and threads whose cost is wanted. */
export interface CostQuery {
  sessionIds?: string[];
  threadIds?: string[];
}

export interface ReportTotals {
  /** What the period would cost at API prices; `null` when no record of it has a known cost. */
  apiUsd: number | null;
  tokens: number;
  cacheHitRate: number | null;
  /** What the counted subscriptions cost over the period (null with a project or agent filter, or no known plan). */
  paidUsd: number | null;
  savedUsd: number | null;
  valuePerDollar: number | null;
}

/** One bucket (a day, or a week above 45 days) with the providers that have records in it. */
export interface DailyRow {
  day: string;
  byProvider: Record<ProviderId, { usd: number | null; tokens: number }>;
}

export interface BreakdownRow {
  key: string;
  label: string;
  usd: number | null;
  share: number;
  tokens: number;
  cacheHitRate: number | null;
}

/** A model in range with no price: its tokens are not summed into `apiUsd` (the page shows a banner). */
export interface UnpricedRow {
  provider: ProviderId;
  model: string;
  tokens: number;
}

export interface UsageReport {
  fromDay: string;
  toDay: string;
  historyFrom: string | null;
  bucket: 'day' | 'week';
  totals: ReportTotals;
  series: DailyRow[];
  byModel: BreakdownRow[];
  byProvider: BreakdownRow[];
  byProject: BreakdownRow[];
  byAgent: BreakdownRow[];
  byAccount: BreakdownRow[];
  byRole: BreakdownRow[];
  missingUsage: { provider: ProviderId; turns: number }[];
  unpriced: UnpricedRow[];
  /** Providers with a paid plan of an unknown price; paid, saved and value per dollar leave them out. Absent when there are none. */
  unknownPlans?: ProviderId[];
  costSource: 'reported' | 'estimate' | 'mixed' | 'none';
  pricesVerifiedAt: string;
}

/** The cost of one session or thread (`ledger:costs`); `usd` is `null` when any of its records has no cost. */
export interface SessionCost {
  usd: number | null;
  source: 'reported' | 'estimate' | 'mixed';
  tokens: TokenCounts;
  cacheHitRate: number | null;
  model: string | null;
}

export interface LedgerStatus {
  /** The earliest day with a record. */
  historyFrom: string | null;
  backfill: { running: boolean; filesDone: number; filesTotal: number };
  /** The ledger file has a newer schema and was opened read-only. */
  readOnly: boolean;
}

/** The plan of one signed-in account. */
export interface PlanInfo {
  /** `"acct-"` + 16 hex: the key of ledger rows and of `settings.usagePlans`. */
  accountKey: string;
  /** The accounts store id (`ProviderUsage.accountId`), only to find the account's label; never replaces `accountKey`. */
  accountId: string;
  provider: ProviderId;
  planId: string | null;
  name: string | null;
  monthlyUsd: number | null;
  source: 'auto' | 'user' | 'none';
  /** `true` only for a paid subscription (lapsed, unpaid and API-key accounts pay 0). */
  counted: boolean;
}

/** `ledger:changed` (at most once per 15 s): the sessions and threads whose records changed; both lists empty (a reset): all of them. */
export interface LedgerChange {
  at: number;
  sessionIds: string[];
  threadIds: string[];
}

/** window.mc.ledger (contract 7.4). With the `usageLedger` switch off every call answers an empty value. */
export interface LedgerApi {
  report(q: ReportQuery): Promise<UsageReport>;
  costs(q: CostQuery): Promise<Record<string, SessionCost>>;
  status(): Promise<LedgerStatus>;
  plans(): Promise<PlanInfo[]>;
  /** Clears the ledger and reads the history again; `ok: false` when the switch is off or the ledger is read-only. */
  reset(): Promise<{ ok: boolean }>;
}

/** Above this many days the series has weekly buckets. */
const WEEKLY_ABOVE_DAYS = 45;

const pad = (n: number): string => String(n).padStart(2, '0');
/** The local calendar day (`YYYY-MM-DD`) of a date. */
const dayOf = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The report of a ledger with no records: the period ending today (local time), nothing summed, no cost source. */
export function EMPTY_REPORT(days: number): UsageReport {
  const period = days === 7 || days === 90 ? days : 30;
  const today = new Date();
  const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (period - 1));
  return {
    fromDay: dayOf(from),
    toDay: dayOf(today),
    historyFrom: null,
    bucket: period > WEEKLY_ABOVE_DAYS ? 'week' : 'day',
    totals: { apiUsd: null, tokens: 0, cacheHitRate: null, paidUsd: null, savedUsd: null, valuePerDollar: null },
    series: [],
    byModel: [],
    byProvider: [],
    byProject: [],
    byAgent: [],
    byAccount: [],
    byRole: [],
    missingUsage: [],
    unpriced: [],
    costSource: 'none',
    pricesVerifiedAt: '',
  };
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isNumberOrNull = (v: unknown): boolean => v === null || isNumber(v);
const isStringOrNull = (v: unknown): boolean => v === null || typeof v === 'string';
const COST_SOURCES: readonly unknown[] = ['reported', 'estimate', 'mixed', 'none'];
const BREAKDOWNS = ['byModel', 'byProvider', 'byProject', 'byAgent', 'byAccount', 'byRole'] as const;

function isBreakdownRow(v: unknown): boolean {
  return (
    isPlainObject(v) &&
    typeof v.key === 'string' &&
    typeof v.label === 'string' &&
    isNumberOrNull(v.usd) &&
    isNumber(v.share) &&
    isNumber(v.tokens) &&
    isNumberOrNull(v.cacheHitRate)
  );
}

function isDailyRow(v: unknown): boolean {
  if (!isPlainObject(v) || typeof v.day !== 'string' || !isPlainObject(v.byProvider)) return false;
  return Object.values(v.byProvider).every((p) => isPlainObject(p) && isNumberOrNull(p.usd) && isNumber(p.tokens));
}

function isTotals(v: unknown): boolean {
  return (
    isPlainObject(v) &&
    isNumberOrNull(v.apiUsd) &&
    isNumber(v.tokens) &&
    isNumberOrNull(v.cacheHitRate) &&
    isNumberOrNull(v.paidUsd) &&
    isNumberOrNull(v.savedUsd) &&
    isNumberOrNull(v.valuePerDollar)
  );
}

/** Whether `v` has the shape of a `ledger:report` answer (every field, every breakdown, the right kinds). */
export function isUsageReport(v: unknown): v is UsageReport {
  if (!isPlainObject(v)) return false;
  if (typeof v.fromDay !== 'string' || typeof v.toDay !== 'string' || !isStringOrNull(v.historyFrom)) return false;
  if (v.bucket !== 'day' && v.bucket !== 'week') return false;
  if (!isTotals(v.totals) || !Array.isArray(v.series) || !v.series.every(isDailyRow)) return false;
  for (const key of BREAKDOWNS) {
    const rows = v[key];
    if (!Array.isArray(rows) || !rows.every(isBreakdownRow)) return false;
  }
  if (!Array.isArray(v.missingUsage) || !v.missingUsage.every((m) => isPlainObject(m) && typeof m.provider === 'string' && isNumber(m.turns))) return false;
  if (!Array.isArray(v.unpriced) || !v.unpriced.every((u) => isPlainObject(u) && typeof u.provider === 'string' && typeof u.model === 'string' && isNumber(u.tokens))) return false;
  if (v.unknownPlans !== undefined && !(Array.isArray(v.unknownPlans) && v.unknownPlans.every((p) => typeof p === 'string'))) return false;
  return COST_SOURCES.includes(v.costSource) && typeof v.pricesVerifiedAt === 'string';
}
