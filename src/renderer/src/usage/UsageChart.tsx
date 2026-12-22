// The period day by day (week by week above 45 days): bars stacked by provider, or the same numbers as a table.
import { useState } from 'react';
import type { UsageReport } from '../../../shared/usageLedger';
import { chartData, formatDay, formatTokens, formatUsd, formatUsdTick, type UsageMetric } from '../../../shared/usageView';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Legend } from '../ui/charts/Legend';
import { StackedBars } from '../ui/charts/StackedBars';
import { uiLanguage, useUiText } from '../ui/text';

const HEIGHT = 260;

export function UsageChart({ report, metric, providerName }: { report: UsageReport; metric: UsageMetric; providerName: (id: string) => string }) {
  const tr = useUiText();
  const lang = uiLanguage();
  const [showData, setShowData] = useState(false);
  const data = chartData(report, metric, providerName, lang);
  const title = tr(report.bucket === 'week' ? 'Tygodniowo' : 'Dziennie');
  const label = `${title}: ${tr(metric === 'cost' ? 'Koszt' : 'Tokeny')}`;
  const valueText = (v: number | null) => (v === null ? null : metric === 'cost' ? formatUsd(v, lang) : formatTokens(v, lang)) ?? tr('nieznane');
  const tickText = (v: number) => (metric === 'cost' ? formatUsdTick(v, lang) : formatTokens(v, lang));
  return (
    <Card padding="none" testId="usage-chart">
      <div className="usage-daily-head">
        <h2 className="usage-daily-title">{title}</h2>
        {/* One provider needs no legend: the tooltip and the table name it. */}
        {data.series.length > 1 ? <Legend items={data.series.map((s) => ({ id: s.id, label: s.label, color: s.color ?? '' }))} /> : null}
        <Button className="usage-daily-toggle" variant="ghost" size="sm" icon={showData ? 'usage' : 'table'} testId="usage-chart-toggle" onClick={() => setShowData((v) => !v)}>
          {tr(showData ? 'Pokaż wykres' : 'Pokaż dane')}
        </Button>
      </div>
      {showData ? (
        <div className="usage-scroll" role="region" aria-label={label} tabIndex={0}>
          <table className="usage-grid">
            <thead>
              <tr>
                <th scope="col">{tr(report.bucket === 'week' ? 'Tydzień' : 'Dzień')}</th>
                {data.series.map((s) => <th key={s.id} scope="col">{s.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {report.series.map((row, i) => (
                <tr key={row.day}>
                  <th scope="row">{formatDay(row.day, lang, 'medium')}</th>
                  {data.series.map((s) => <td key={s.id} className={s.values[i] === null ? 'is-unknown' : undefined}>{valueText(s.values[i])}</td>)}
                </tr>
              )).reverse()}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="usage-daily-plot">
          <StackedBars labels={data.labels} series={data.series} unit={data.unit} height={HEIGHT} ariaLabel={label} valueText={valueText} tickText={tickText} bare />
        </div>
      )}
    </Card>
  );
}
