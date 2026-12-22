import { useMemo } from 'react';
import { chartData, parseChart } from '../../../../shared/chartFormat';
import { useI18n } from '../../i18n';
import { Callout } from '../Callout';
import { Area } from './Area';
import { Bars } from './Bars';
import { Donut } from './Donut';
import { Line } from './Line';
import type { ChartData } from './scale';
import { StackedBars } from './StackedBars';
import './charts.css';

export interface ChartBlockProps {
  source: string;
  /** The height of the plot, for an owner with a box of a fixed size (a dashboard card). */
  height?: number;
  /** Leaves out the title above the plot (it still names the chart for assistive technology). */
  hideTitle?: boolean;
  testId?: string;
  className?: string;
}

/**
 * A chart from the chart text format (docs/dashboard-charts.md), as written by agents in chat, Markdown pages and
 * dashboard cards. A source the parser refuses shows a warning with the parser's English error, which is what the
 * agent that wrote it reads through MCP too.
 */
export function ChartBlock({ source, height, hideTitle = false, testId, className }: ChartBlockProps) {
  const { tr } = useI18n();
  const parsed = useMemo(() => parseChart(source), [source]);
  if (!parsed.ok) {
    return (
      <Callout tone="warning" title={tr('Nie można narysować wykresu')} testId={testId} className={className ? `ui-chart-error ${className}` : 'ui-chart-error'}>
        <code>{parsed.error}</code>
      </Callout>
    );
  }
  const { spec } = parsed;
  const data = chartData(spec);
  const props: ChartData = {
    ...data,
    ariaLabel: spec.title ?? data.series.map((s) => s.label).join(', '),
    title: hideTitle ? undefined : spec.title,
    height,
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
