// The usage ledger's shared types and pure helpers (plan 07): this file starts with the per-account plan prices of
// `settings.usagePlans`; the ledger API and report types follow in later tasks.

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
