/** What explains the cost of a chat, in its details. */
import { formatRate, formatUsd } from '../../../shared/usageView';
import { useI18n } from '../i18n';
import { COST_SOURCES } from './costText';
import { useThreadCost } from './ledgerCosts';

/**
 * What stands below the total, which adds up the turns as the chat shows them. The ledger counts the calls of Claude and Codex
 * from their transcripts, so its amount can differ and stands on a line of its own.
 */
export function CostLines({ threadId, isPartial }: { threadId: string; isPartial: boolean }) {
  const { tr, language } = useI18n();
  const cost = useThreadCost(threadId);
  const counted = formatUsd(cost?.usd ?? null, language);
  const rate = formatRate(cost?.cacheHitRate ?? null, language);
  return (
    <>
      {cost && counted !== null && <div><span>{COST_SOURCES[cost.source].map((key) => tr(key)).join(' + ')}</span><span>{counted}</span></div>}
      {rate !== null && <div>{tr('Trafienia w cache: {rate}', { rate })}</div>}
      {isPartial && <div>{tr('Część tur bez ceny')}</div>}
    </>
  );
}
