// What the chosen period adds up to: one big number, the other one beside it, and what the plans really cost.
import { usageSums, type UsageMetric } from '../../../shared/usageView';
import type { UsageReport } from '../../../shared/usageLedger';
import { Button } from '../ui/Button';
import { uiLanguage, useUiText } from '../ui/text';

export function UsageSum({ report, metric, onChoosePlan, onAbout }: { report: UsageReport; metric: UsageMetric; onChoosePlan?: () => void; onAbout: () => void }) {
  const tr = useUiText();
  const value = usageSums(report, uiLanguage());
  // Without a known price the tokens are all there is to add up.
  const isCost = metric === 'cost' && value.api !== null;
  // Models without a price and turns without tokens are in no number here: which ones, "O tych kwotach" says.
  const hasGaps = report.missingUsage.length > 0 || (value.api !== null && report.unpriced.length > 0);
  const needsPlan = !!report.unknownPlans?.length && onChoosePlan;
  return (
    <div className="usage-sum" data-testid="usage-hero">
      <p className="usage-sum-main">
        <span className="usage-sum-number" data-testid={isCost ? 'usage-figure-api' : 'usage-figure-tokens'}>{isCost ? value.api : value.tokens}</span>{' '}
        <span className="usage-sum-words">{tr(isCost ? 'według cen API' : 'tokenów')}</span>
      </p>
      <p className="usage-sum-rest">
        {isCost
          ? <span data-testid="usage-figure-tokens">{tr('{tokens} tokenów', { tokens: value.tokens ?? '' })}</span>
          : value.api !== null && <span data-testid="usage-figure-api">{tr('{cost} według cen API', { cost: value.api })}</span>}
        {needsPlan ? <Button variant="link" size="sm" testId="usage-choose-plan" onClick={onChoosePlan}>{tr('Ustaw swój plan')}</Button>
          : value.paid !== null && <span data-testid="usage-figure-paid">{tr('Płacisz {cost}', { cost: value.paid })}</span>}
        {hasGaps && <Button variant="link" size="sm" testId="usage-gaps" onClick={onAbout}>{tr('Suma nie obejmuje wszystkiego')}</Button>}
      </p>
    </div>
  );
}
