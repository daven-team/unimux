/** What a chat used so far: a row with its cost, and under it what explains that. */
import { useId, useState } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { formatRate, formatUsd } from '../../../shared/usageView';
import { useI18n } from '../i18n';
import { Icon } from '../ui/Icon';
import { Item, ItemButton } from '../ui/Item';
import { formatTokens, formatTokenTotal } from './chatText';
import { COST_SOURCES, threadCostText } from './costText';
import { useThreadCost } from './ledgerCosts';
import './threadCost.css';

export const hasUsage = ({ costUsd, tokens }: ChatThread): boolean => typeof costUsd === 'number' || (!!tokens && formatTokenTotal(tokens) !== '');

interface Line {
  label: string;
  value?: string;
}

/**
 * What stands below the total, which adds up the turns as the chat shows them. The ledger counts the calls of Claude and Codex
 * from their transcripts, so its amount can differ and stands on a line of its own.
 */
function useLines({ id, costUsd, costPartial, tokens }: ChatThread): Line[] {
  const { tr, language } = useI18n();
  const cost = useThreadCost(id);
  const counted = formatUsd(cost?.usd ?? null, language);
  const rate = formatRate(cost?.cacheHitRate ?? null, language);
  return [
    ...(cost && counted !== null ? [{ label: COST_SOURCES[cost.source].map((key) => tr(key)).join(' + '), value: counted }] : []),
    ...(tokens ? [{ label: formatTokens(tokens, language) }] : []),
    ...(rate !== null ? [{ label: tr('Trafienia w cache: {rate}', { rate }) }] : []),
    ...(costPartial && typeof costUsd === 'number' ? [{ label: tr('Część odpowiedzi bez ceny') }] : []),
  ].filter(({ label }) => label !== '');
}

/** A row of a `RowCard`. */
export function ThreadCost({ thread }: { thread: ChatThread }) {
  const { tr, language } = useI18n();
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  const known = useLines(thread);
  const cost = threadCostText(thread, language);
  const count = thread.tokens ? formatTokenTotal(thread.tokens, language) : '';
  const tokens = count && tr('{tokens} tokenów', { tokens: count });
  // There is room for one number: the tokens are said beside the arrow only while there is no cost.
  const lines = cost && tokens ? [{ label: tokens }, ...known] : known;
  const row = { density: 'row', media: <Icon name="chart" size={16} />, title: tr('Zużycie'), value: cost || tokens } as const;
  return (
    <div className="thread-cost" data-testid="chat-details-cost">
      {lines.length === 0 ? <Item {...row} /> : (
        <ItemButton {...row} aria-expanded={isOpen} aria-controls={isOpen ? id : undefined} testId="chat-usage" onClick={() => setOpen(!isOpen)} />
      )}
      {isOpen && lines.length > 0 && (
        <div id={id} className="thread-cost__lines">
          {lines.map(({ label, value }) => <div key={label}><span>{label}</span>{value !== undefined && <span>{value}</span>}</div>)}
        </div>
      )}
    </div>
  );
}
