import type { Tone } from '../types';
import { linePath, valueExtent } from './scale';
import './charts.css';

export interface SparklineProps {
  values: readonly number[];
  tone?: Tone;
  /** Names the trend for assistive technology; without it the line is decoration (the value is shown next to it). */
  ariaLabel?: string;
  width?: number;
  height?: number;
  testId?: string;
  className?: string;
}

/** A small trend line without axes, in the tone's colour. */
export function Sparkline({ values, tone = 'neutral', ariaLabel, width = 80, height = 24, testId, className }: SparklineProps) {
  const finite = values.filter((v) => Number.isFinite(v));
  const [min, max] = valueExtent(finite);
  const span = max - min || 1;
  const pad = 2;
  const stepX = finite.length > 1 ? (width - pad * 2) / (finite.length - 1) : 0;
  const points = finite.map((v, i) => ({
    x: finite.length > 1 ? pad + i * stepX : width / 2,
    y: max === min ? height / 2 : pad + (1 - (v - min) / span) * (height - pad * 2),
  }));
  const label = ariaLabel ? { role: 'img', 'aria-label': ariaLabel } : { 'aria-hidden': true };
  const classes = ['ui-sparkline', `ui-sparkline--${tone}`, className].filter(Boolean).join(' ');
  return (
    <svg className={classes} width={width} height={height} viewBox={`0 0 ${width} ${height}`} data-testid={testId} {...label}>
      {points.length > 1 ? <path d={linePath(points)} /> : null}
      {points.length === 1 ? <circle cx={points[0].x} cy={points[0].y} r={1.5} /> : null}
    </svg>
  );
}
