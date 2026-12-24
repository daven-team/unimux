/** The cost of a thread in the head of its chat, with a card that explains it. A narrow head has no room for it: the details do. */
import { useRef } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { formatRate, formatUsd } from '../../../shared/usageView';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { HoverCard, type HoverCardHandle } from '../ui/HoverCard';
import { COST_SOURCES, threadCostText } from './costText';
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

function CostCard({ threadId, total, isPartial }: { threadId: string; total: string; isPartial: boolean }) {
  const { tr } = useI18n();
  return (
    <div className="chat-cost-card" data-testid="chat-cost-card">
      <div className="chat-cost-card__total"><span>{tr('Koszt wątku')}</span><span>{total}</span></div>
      <CostLines threadId={threadId} isPartial={isPartial} />
    </div>
  );
}

/** Nothing while no turn has a known price. */
export function ThreadCost({ thread }: { thread: ChatThread }) {
  const { tr, language } = useI18n();
  const card = useRef<HoverCardHandle>(null);
  const total = threadCostText(thread, language);
  const isPartial = thread.costPartial === true;
  if (total === null) return null;
  return (
    <HoverCard
      handle={card}
      placement="bottom-end"
      trigger={(
        <Button variant="ghost" size="sm" className="chat-head__cost" aria-label={`${tr('Koszt wątku')}: ${total}${isPartial ? ` (${tr('Część tur bez ceny')})` : ''}`} testId="chat-cost" onClick={() => card.current?.open()}>
          {total}
        </Button>
      )}
      content={() => <CostCard threadId={thread.id} total={total} isPartial={isPartial} />}
    />
  );
}
