import { useMemo } from 'react';
import { chartData, parseChart } from '../../../../shared/chartFormat';
import { useI18n } from '../../i18n';
import { Area } from './Area';
import { Bars } from './Bars';
import { Donut } from './Donut';
import { Line } from './Line';
import type { ChartData } from './scale';
import { StackedBars } from './StackedBars';
import './charts.css';

/**
 * A chart from the chart text format (docs/dashboard-charts.md), as written by agents in chat, Markdown pages and
 * dashboard cards. A source the parser refuses shows a warning with the parser's English error, which is what the
 * agent that wrote it reads through MCP too.
 */
export function ChartBlock({ source, testId, className }: { source: string; testId?: string; className?: string }) {
  const { tr } = useI18n();
  const parsed = useMemo(() => parseChart(source), [source]);
  if (!parsed.ok) {
    return (
      <div className={className ? `ui-chart-error ${className}` : 'ui-chart-error'} role="note" data-testid={testId}>
        <div className="ui-chart-error-title">{tr('Nie można narysować wykresu')}</div>
        <code>{parsed.error}</code>
      </div>
    );
  }
  const { spec } = parsed;
  const data = chartData(spec);
  const props: ChartData = {
    ...data,
    ariaLabel: spec.title ?? data.series.map((s) => s.label).join(', '),
    title: spec.title,
    xLabel: spec.x ?? spec.columns[0],
    testId,
    className,
  };
  switch (spec.type) {
    case 'line': return <Line {...props} />;
    case 'area': return <Area {...props} />;
    case 'donut': return <Donut {...props} />;
    case 'stackedBar': return <StackedBars {...props} stack={spec.stack === 'percent' ? 'percent' : 'normal'} />;
    default: return <Bars {...props} />;
  }
}
