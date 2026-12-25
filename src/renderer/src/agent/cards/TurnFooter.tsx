import { useI18n } from '../../i18n';
import { modelName } from '../../models/modelNames';
import { Callout } from '../../ui/Callout';
import { Tooltip } from '../../ui/Tooltip';
import { formatTokens, turnTime } from '../chatText';
import { turnCostText } from '../costText';
import { CUT_OFF } from '../nextStep';
import type { Entry } from '../threadModel';
import { NextStepButton, useNextStep } from './NextStepButton';
import { useThread } from '../threadIndex';
import { useRowThread } from './threadContext';

export type TurnEndEntry = Extract<Entry, { kind: 'turnEnd' }>;

/** What the user can do after a turn that was stopped, while it is the last one. */
function AfterStop({ turnId, isCutOff = false }: { turnId: string; isCutOff?: boolean }) {
  const { tr } = useI18n();
  const threadId = useRowThread();
  const step = useNextStep(threadId, turnId);
  if (!step) return null;
  const button = <NextStepButton threadId={threadId} turnId={turnId} step={step} isQuiet={!isCutOff} />;
  return isCutOff ? <Callout className="chat-footer__cut" tone="info" title={tr(CUT_OFF)} testId="chat-cut-off" actions={button} /> : button;
}

export function TurnFooter({ entry, hasWork = false }: { entry: TurnEndEntry; /** The row of its steps says how long it took. */ hasWork?: boolean }) {
  const { turnId, status, usage, isCutOff } = entry;
  const { tr, language } = useI18n();
  const provider = useThread(useRowThread())?.provider ?? '';
  const tokens = usage && formatTokens(usage.tokens, language);
  const cost = turnCostText(usage, language);
  const time = turnTime(entry);
  const hasTime = time !== null && (!hasWork || !(tokens || usage?.model || cost));
  return (
    <div className="chat-footer">
      {status.status === 'interrupted' && <span>{tr('Przerwano')}</span>}
      {hasTime && <span>{time}</span>}
      {tokens && <span>{tokens}</span>}
      {usage?.model && <span title={usage.model}>{modelName(provider, usage.model)}</span>}
      {cost && <Tooltip content={tr(cost.source)}><span data-testid={`chat-turn-cost-${turnId}`}>{cost.text}</span></Tooltip>}
      {status.status === 'interrupted' && <AfterStop turnId={turnId} isCutOff={isCutOff} />}
    </div>
  );
}
