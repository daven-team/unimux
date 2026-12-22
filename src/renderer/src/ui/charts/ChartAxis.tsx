import { formatValue, shortLabel, type CartesianLayout } from './scale';

/** Horizontal grid lines with their values on the left and the labels under the plot (thinned so they never overlap). */
export function ChartAxis({ layout, labels, unit, tickText }: { layout: CartesianLayout; labels: readonly string[]; unit?: string; tickText?(value: number): string }) {
  const { left, right, bottom, ticks, labelEvery } = layout;
  return (
    <g className="ui-chart-axis" aria-hidden="true">
      {ticks.map((t) => {
        const y = Math.round(layout.y(t)) + 0.5;
        return (
          <g key={t}>
            <line className="ui-chart-grid" x1={left} x2={right} y1={y} y2={y} />
            <text className="ui-chart-tick" x={left - 6} y={y} textAnchor="end" dominantBaseline="middle">{tickText ? tickText(t) : formatValue(t, unit)}</text>
          </g>
        );
      })}
      {labels.map((label, i) => (i % labelEvery === 0 ? (
        <text key={i} className="ui-chart-tick" x={layout.center(i)} y={bottom + 15} textAnchor="middle">{shortLabel(label)}</text>
      ) : null))}
    </g>
  );
}
