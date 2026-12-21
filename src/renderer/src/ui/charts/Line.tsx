import { ChartAxis } from './ChartAxis';
import { ChartFrame } from './ChartFrame';
import { CHART_HEIGHT, areaPath, cartesianLayout, linePath, seriesColor, valueExtent, type CartesianLayout, type ChartData } from './scale';

/** Lines (and for `fill`, the areas under them) of every series; a null value breaks the line. */
export function LineChart({ fill, ...p }: ChartData & { fill: boolean }) {
  const height = p.height ?? CHART_HEIGHT;
  const [min, max] = valueExtent(p.series.flatMap((s) => s.values));
  const layoutAt = (width: number) => cartesianLayout({ width, height, count: p.labels.length, min, max, unit: p.unit, labels: p.labels });
  const legend = p.series.map((s, i) => ({ id: s.id, label: s.label, color: seriesColor(s, i) }));
  const pointsOf = (l: CartesianLayout, values: readonly (number | null)[]) =>
    p.labels.map((_, i) => {
      const v = values[i] ?? null;
      return v === null ? null : { x: l.center(i), y: l.y(v) };
    });
  return (
    <ChartFrame
      kind={fill ? 'area' : 'line'}
      ariaLabel={p.ariaLabel}
      title={p.title}
      labels={p.labels}
      series={p.series}
      unit={p.unit}
      xLabel={p.xLabel}
      height={height}
      legend={legend}
      testId={p.testId}
      className={p.className}
      geometry={(width) => {
        const l = layoutAt(width);
        return { indexAt: (x) => l.indexAt(x), anchor: (i) => ({ x: l.center(i), y: l.top }) };
      }}
    >
      {({ width, active }) => {
        const l = layoutAt(width);
        const zero = l.y(Math.min(Math.max(0, l.ticks[0]), l.ticks[l.ticks.length - 1]));
        return (
          <>
            <ChartAxis layout={l} labels={p.labels} unit={p.unit} />
            {active !== null ? <line className="ui-chart-guide" x1={l.center(active)} x2={l.center(active)} y1={l.top} y2={l.bottom} /> : null}
            {p.series.map((s, j) => {
              const color = seriesColor(s, j);
              const points = pointsOf(l, s.values);
              // A point with a gap on both sides has no segment to show it: draw it as a dot.
              const lonely = points.map((pt, i) => (pt && !points[i - 1] && !points[i + 1] ? pt : null));
              return (
                <g key={s.id}>
                  {fill ? <path className="ui-chart-area" d={areaPath(points, zero)} fill={color} /> : null}
                  <path className="ui-chart-line" d={linePath(points)} stroke={color} />
                  {lonely.map((pt, i) => (pt && i !== active ? <circle key={i} className="ui-chart-dot" cx={pt.x} cy={pt.y} r={2} fill={color} /> : null))}
                  {active !== null && points[active] ? <circle className="ui-chart-dot ui-chart-dot--active" cx={points[active]!.x} cy={points[active]!.y} r={3.5} fill={color} /> : null}
                </g>
              );
            })}
          </>
        );
      }}
    </ChartFrame>
  );
}

/** Line chart (contract 9.3). */
export function Line(p: ChartData) {
  return <LineChart {...p} fill={false} />;
}
