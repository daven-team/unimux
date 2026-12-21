// Warns (never fails) when an entry of src-tauri/crates/unimux-usage/prices.json or plans.json was verified more than
// 90 days ago, so the prices and plans get checked on the vendors' pricing pages before a release. Exit code 1 only when
// a file is unreadable or not the expected JSON, or `--today` is not followed by a real YYYY-MM-DD day. `--today
// YYYY-MM-DD` overrides the current UTC day (tests).
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PRICES_JSON = join(ROOT, 'src-tauri', 'crates', 'unimux-usage', 'prices.json');
export const PLANS_JSON = join(ROOT, 'src-tauri', 'crates', 'unimux-usage', 'plans.json');
export const MAX_AGE_DAYS = 90;

const MS_PER_DAY = 86_400_000;

/** Days since 1970-01-01 of a `YYYY-MM-DD` day, or null when it is not one. */
function dayNumber(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof day === 'string' ? day : '');
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const back = new Date(ms).toISOString().slice(0, 10);
  return back === day ? ms / MS_PER_DAY : null;
}

/** The rows whose `verifiedAt` is more than 90 days before `today` (a missing or invalid date counts as stale). */
export function staleEntries(entries, today) {
  const now = dayNumber(today);
  if (now === null) throw new Error(`not a day: ${today}`);
  return entries.filter((e) => {
    const at = dayNumber(e?.verifiedAt);
    return at === null || now - at > MAX_AGE_DAYS;
  });
}

function readTable(path, key) {
  const data = JSON.parse(readFileSync(path, 'utf8'));
  if (!data || !Array.isArray(data[key])) throw new Error(`${path}: no "${key}" array`);
  return data[key];
}

/** The `--today` value, or the current UTC day without the flag; throws when the flag has no valid day. */
function todayArg(argv) {
  const i = argv.indexOf('--today');
  if (i < 0) return new Date().toISOString().slice(0, 10);
  const day = argv[i + 1];
  if (dayNumber(day) === null) throw new Error(`--today needs a YYYY-MM-DD day, got ${day === undefined ? 'nothing' : JSON.stringify(day)}`);
  return day;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let prices;
  let plans;
  let today;
  try {
    today = todayArg(process.argv);
    prices = readTable(PRICES_JSON, 'entries');
    plans = readTable(PLANS_JSON, 'plans');
  } catch (e) {
    console.error(`check-prices: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
  const stalePrices = staleEntries(prices, today);
  const stalePlans = staleEntries(plans, today);
  if (stalePrices.length + stalePlans.length === 0) {
    console.log(`prices and plans verified within ${MAX_AGE_DAYS} days`);
  } else {
    console.log(
      `warning: ${stalePrices.length} price entries and ${stalePlans.length} plans were verified more than ${MAX_AGE_DAYS} days ago; ` +
        'check them on the vendors\' pricing pages and update verifiedAt',
    );
    for (const e of stalePrices) console.log(`  price ${e.provider} ${e.model} verified ${e.verifiedAt}`);
    for (const p of stalePlans) console.log(`  plan ${p.provider} ${p.id} verified ${p.verifiedAt}`);
  }
}
