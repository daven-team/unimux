/** What a chat used so far: one line with the cost and the tokens, and under it what explains them. */
import { useId, useState } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { formatRate, formatUsd } from '../../../shared/usageView';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { cx } from '../ui/cx';
import { Icon } from '../ui/Icon';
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

export function ThreadCost({ thread }: { thread: ChatThread }) {
  const { tr, language } = useI18n();
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  const lines = useLines(thread);
  const tokens = thread.tokens ? formatTokenTotal(thread.tokens, language) : '';
  const total = [threadCostText(thread, language), tokens && tr('{tokens} tokenów', { tokens })].filter(Boolean).join(' · ');
  const lastWord = total.lastIndexOf(' ') + 1;
  return (
    <div className="thread-cost" data-testid="chat-details-cost">
      {lines.length === 0 ? <span>{total}</span> : (
        <Button variant="link" className="thread-cost__total" aria-expanded={isOpen} aria-controls={isOpen ? id : undefined} testId="chat-usage" onClick={() => setOpen(!isOpen)}>
          {total.slice(0, lastWord)}<span className="thread-cost__end">{total.slice(lastWord)}<Icon name="chevron-right" size={12} className={cx('thread-cost__sign', isOpen && 'is-open')} /></span>
        </Button>
      )}
      {isOpen && lines.length > 0 && (
        <div id={id} className="thread-cost__lines">
          {lines.map(({ label, value }) => <div key={label}><span>{label}</span>{value !== undefined && <span>{value}</span>}</div>)}
        </div>
      )}
    </div>
  );
}
