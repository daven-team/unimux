import { useId, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { Button } from '../Button';
import { ChartTooltip, tooltipText, type TooltipRow } from './ChartTooltip';
import { Legend, type LegendItem } from './Legend';
import { formatValue, seriesColor, type ChartSeries, type ChartTexts } from './scale';
import { useChartWidth } from './useChartWidth';
import './charts.css';

export interface FrameGeometry {
  /** The label index under the pointer (plot coordinates), or null outside the marks. */
  indexAt?(x: number, y: number): number | null;
  /** Where the tooltip of a label index points to. */
  anchor(index: number): { x: number; y: number };
}

export interface ChartFrameProps extends Pick<ChartTexts, 'valueText' | 'bare'> {
  /** Modifier of the root class (`ui-chart--<kind>`). */
  kind: string;
  ariaLabel: string;
  title?: string;
  labels: readonly string[];
  series: readonly ChartSeries[];
  unit?: string;
  xLabel?: string;
  height: number;
  legend: readonly LegendItem[];
  geometry(width: number): FrameGeometry;
  /** The tooltip rows of a label index; by default every series' value at it. */
  tooltipRows?(index: number): TooltipRow[];
  children(o: { width: number; height: number; active: number | null }): ReactNode;
  testId?: string;
  className?: string;
}

/**
 * The shell every chart draws in: a focusable SVG with `role="img"` and the label (Left/Right/Home/End move the
 * active label, Escape clears it), the hover and keyboard tooltip, the legend for two or more entries, and the
 * "Pokaż dane" toggle that shows the same numbers as a table (both left to the owner of a `bare` chart).
 */
export function ChartFrame(p: ChartFrameProps) {
  const { tr } = useI18n();
  const [ref, width] = useChartWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const [fromKeys, setFromKeys] = useState(false);
  const [showData, setShowData] = useState(false);
  const tableId = useId();
  const count = p.labels.length;
  const geo = p.geometry(width);
  const index = active !== null && active < count ? active : null;

  const cell = (value: number | null): string => p.valueText?.(value) ?? (value === null ? '-' : formatValue(value, p.unit));

  const rowsAt = (i: number): TooltipRow[] => p.tooltipRows?.(i)
    ?? p.series.map((s, j) => ({ id: s.id, label: s.label, color: seriesColor(s, j), value: cell(s.values[i] ?? null) }));

  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!geo.indexAt) return;
    const box = e.currentTarget.getBoundingClientRect();
    setActive(geo.indexAt(e.clientX - box.left, e.clientY - box.top));
    setFromKeys(false);
  };

  const onKeyDown = (e: KeyboardEvent<SVGSVGElement>) => {
    if (count === 0) return;
    let next: number | null;
    if (e.key === 'ArrowRight') next = index === null ? 0 : Math.min(count - 1, index + 1);
    else if (e.key === 'ArrowLeft') next = index === null ? count - 1 : Math.max(0, index - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = count - 1;
    else if (e.key === 'Escape' && index !== null) next = null;
    else return;
    e.preventDefault();
    e.stopPropagation();
    setActive(next);
    setFromKeys(true);
  };

  const tooltip = index === null ? null : { title: p.labels[index], rows: rowsAt(index), at: geo.anchor(index) };
  const rootClass = ['ui-chart', `ui-chart--${p.kind}`, p.className].filter(Boolean).join(' ');

  return (
    <div className={rootClass} data-testid={p.testId}>
      {p.title ? <div className="ui-chart-title">{p.title}</div> : null}
      <div className="ui-chart-plot" ref={ref}>
        <svg
          className="ui-chart-svg"
          role="img"
          aria-label={p.ariaLabel}
          tabIndex={0}
          width={width}
          height={p.height}
          viewBox={`0 0 ${width} ${p.height}`}
          onPointerMove={onPointerMove}
          onPointerLeave={() => setActive(null)}
          onKeyDown={onKeyDown}
          onBlur={() => setActive(null)}
        >
          {p.children({ width, height: p.height, active: index })}
        </svg>
        {tooltip ? <ChartTooltip title={tooltip.title} rows={tooltip.rows} x={tooltip.at.x} y={tooltip.at.y} width={width} /> : null}
        <div className="ui-chart-sr" aria-live="polite">{tooltip && fromKeys ? tooltipText(tooltip.title, tooltip.rows) : ''}</div>
      </div>
      {p.bare ? null : (
        <div className="ui-chart-foot">
          {p.legend.length >= 2 ? <Legend items={p.legend} /> : null}
          <Button
            variant="link"
            size="sm"
            className="ui-chart-data-toggle"
            aria-expanded={showData}
            aria-controls={showData ? tableId : undefined}
            onClick={() => setShowData((v) => !v)}
          >
            {showData ? tr('Ukryj dane') : tr('Pokaż dane')}
          </Button>
        </div>
      )}
      {showData ? (
        <table id={tableId} className="ui-chart-table">
          <caption>{p.ariaLabel}</caption>
          <thead>
            <tr>
              {p.xLabel ? <th scope="col">{p.xLabel}</th> : <td />}
              {p.series.map((s) => <th key={s.id} scope="col">{s.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {p.labels.map((label, i) => (
              <tr key={i}>
                <th scope="row">{label}</th>
                {p.series.map((s) => <td key={s.id}>{cell(s.values[i] ?? null)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
