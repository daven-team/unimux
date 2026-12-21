import { ChartFrame } from './ChartFrame';
import { CHART_HEIGHT, arcPath, formatValue, paletteColor, type ChartData } from './scale';

const TAU = Math.PI * 2;

/**
 * A ring of the first series' values, one slice per label in the palette colours, the total in the middle. Null,
 * zero and negative values get no slice (they still have a table row).
 */
export function Donut(p: ChartData) {
  const height = p.height ?? CHART_HEIGHT;
  const series = p.series[0];
  const values = p.labels.map((_, i) => {
    const v = series?.values[i] ?? null;
    return v !== null && v > 0 ? v : 0;
  });
  const total = values.reduce((a, b) => a + b, 0);
  const slices: { index: number; a0: number; a1: number }[] = [];
  let angle = 0;
  values.forEach((v, index) => {
    if (v <= 0 || total <= 0) return;
    const a1 = angle + (v / total) * TAU;
    slices.push({ index, a0: angle, a1 });
    angle = a1;
  });
  const legend = p.labels.map((label, i) => ({ id: `${i}`, label, color: paletteColor(i) }));
  const ring = (width: number) => {
    const r1 = Math.max(8, height / 2 - 4);
    return { cx: width / 2, cy: height / 2, r0: r1 * 0.62, r1 };
  };
  const share = (v: number) => (total > 0 ? formatValue((v / total) * 100, '%') : '');
  return (
    <ChartFrame
      kind="donut"
      ariaLabel={p.ariaLabel}
      title={p.title}
      labels={p.labels}
      series={series ? [series] : []}
      unit={p.unit}
      xLabel={p.xLabel}
      height={height}
      legend={legend}
      testId={p.testId}
      className={p.className}
      geometry={(width) => {
        const g = ring(width);
        return {
          indexAt: (x, y) => {
            const dx = x - g.cx;
            const dy = y - g.cy;
            const d = Math.hypot(dx, dy);
            if (d < g.r0 || d > g.r1 + 2) return null;
            const a = (Math.atan2(dx, -dy) + TAU) % TAU;
            return slices.find((s) => a >= s.a0 && a < s.a1)?.index ?? null;
          },
          anchor: (i) => {
            const s = slices.find((x) => x.index === i);
            const mid = s ? (s.a0 + s.a1) / 2 : 0;
            return { x: g.cx + Math.sin(mid) * g.r1, y: Math.max(0, g.cy - Math.cos(mid) * g.r1 - 12) };
          },
        };
      }}
      tooltipRows={(i) => {
        const v = series?.values[i] ?? null;
        const value = v === null ? '-' : `${formatValue(v, p.unit)}${v > 0 ? ` (${share(v)})` : ''}`;
        return [{ id: series?.id ?? 'value', label: series?.label ?? '', color: paletteColor(i), value }];
      }}
    >
      {({ width, active }) => {
        const g = ring(width);
        return (
          <>
            <circle className="ui-chart-track" cx={g.cx} cy={g.cy} r={(g.r0 + g.r1) / 2} strokeWidth={g.r1 - g.r0} fill="none" />
            {slices.map((s) => (
              <path
                key={s.index}
                className={active !== null && active !== s.index ? 'ui-chart-slice is-dim' : 'ui-chart-slice'}
                d={arcPath(g.cx, g.cy, g.r0, g.r1, s.a0, s.a1)}
                fill={paletteColor(s.index)}
              />
            ))}
            <text className="ui-chart-total" x={g.cx} y={g.cy} textAnchor="middle" dominantBaseline="middle">{formatValue(total, p.unit)}</text>
          </>
        );
      }}
    </ChartFrame>
  );
}
