export interface TooltipRow { id: string; label: string; color: string; value: string }

/**
 * The value box of the active label, placed by the chart frame next to `x` (on the right of it in the left half of
 * the plot, on the left of it in the right half) at height `y`. Hidden from assistive technology: the frame
 * announces the same text through its live region.
 */
export function ChartTooltip({ title, rows, x, y, width }: { title: string; rows: readonly TooltipRow[]; x: number; y: number; width: number }) {
  const place = x < width / 2 ? { left: Math.round(x + 12) } : { right: Math.round(width - x + 12) };
  return (
    <div className="ui-chart-tooltip" style={{ ...place, top: Math.round(y) }} aria-hidden="true">
      <div className="ui-chart-tooltip-title">{title}</div>
      {rows.map((row) => (
        <div key={row.id} className="ui-chart-tooltip-row">
          <span className="ui-chart-swatch" style={{ background: row.color }} />
          <span className="ui-chart-tooltip-label">{row.label}</span>
          <span className="ui-chart-tooltip-value">{row.value}</span>
        </div>
      ))}
    </div>
  );
}

/** The tooltip as one sentence for the live region. */
export const tooltipText = (title: string, rows: readonly TooltipRow[]): string =>
  [title, ...rows.map((row) => `${row.label}: ${row.value}`)].join(', ');
