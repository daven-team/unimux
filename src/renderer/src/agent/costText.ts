/** What the chat says about money. The amounts are written by `formatUsd`, as on the Usage page. */
import type { ChatThread } from '../../../shared/chat';
import type { MessageKey } from '../../../shared/i18n';
import type { SessionCost, UsageReport } from '../../../shared/usageLedger';
import { formatUsd } from '../../../shared/usageView';
import type { UsageInfo } from './threadModel';

const REPORTED: MessageKey = 'podane przez dostawcę';
const ESTIMATE: MessageKey = 'szacunek wg cen API';

/** Who priced the calls of a cost of the ledger. */
export const COST_SOURCES: Record<SessionCost['source'], readonly MessageKey[]> = {
  reported: [REPORTED], estimate: [ESTIMATE], mixed: [REPORTED, ESTIMATE],
};

/** The cost of a turn and who priced it; `null` when nobody knows a price. */
export function turnCostText(u: UsageInfo | null, lang: string): { text: string; source: MessageKey } | null {
  const text = formatUsd(u?.costUsd ?? null, lang);
  return text === null ? null : { text, source: u?.costSource === 'reported' ? REPORTED : ESTIMATE };
}

/** What a thread cost so far; `null` when nobody knows. A total that misses the turns without a price reads as a lower bound. */
export function threadCostText({ costUsd, costPartial }: Pick<ChatThread, 'costUsd' | 'costPartial'>, lang: string): string | null {
  const text = formatUsd(costUsd ?? null, lang);
  if (text === null || !costPartial) return text;
  // "Less than a cent" is no lower bound.
  return `≥ ${text.startsWith('<') ? formatUsd(0, lang) : text}`;
}

/** What the last day of a daily report cost, over all providers with a known cost; `null` when none has one. */
export function todayCost(report: UsageReport): number | null {
  const today = report.series.find((row) => row.day === report.toDay);
  const known = Object.values(today?.byProvider ?? {}).flatMap(({ usd }) => usd ?? []);
  return known.length > 0 ? known.reduce((a, b) => a + b, 0) : null;
}
