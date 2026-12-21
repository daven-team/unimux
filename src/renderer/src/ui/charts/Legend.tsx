export interface LegendItem { id: string; label: string; color: string }

/** Colour swatches with the series (or slice) names. */
export function Legend({ items, testId, className }: { items: readonly LegendItem[]; testId?: string; className?: string }) {
  return (
    <ul className={className ? `ui-chart-legend ${className}` : 'ui-chart-legend'} data-testid={testId}>
      {items.map((item) => (
        <li key={item.id} className="ui-chart-legend-item">
          <span className="ui-chart-swatch" style={{ background: item.color }} aria-hidden="true" />
          <span>{item.label}</span>
        </li>
      ))}
    </ul>
  );
}
