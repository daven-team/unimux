// The six figures at the top of the Usage page (contract 9.4: `usage-hero`).
import { heroFigures } from '../../../shared/usageView';
import type { UsageReport } from '../../../shared/usageLedger';
import { Card } from '../ui/Card';
import { uiLanguage, useUiText } from '../ui/text';

export function UsageHero({ report }: { report: UsageReport }) {
  const tr = useUiText();
  return (
    <Card padding="none" testId="usage-hero">
      <dl className="usage-hero">
        {heroFigures(report, uiLanguage()).map((figure) => (
          <div key={figure.id} className="usage-figure" data-testid={`usage-figure-${figure.id}`}>
            <dt className="usage-figure-label">{tr(figure.label)}</dt>
            <dd className={figure.value === null ? 'usage-figure-value is-unknown' : 'usage-figure-value'}>{figure.value ?? tr('nieznane')}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
