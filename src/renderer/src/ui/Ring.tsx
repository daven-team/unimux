import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react';
import { providerVar } from '../theme/tokens';
import { pointAt, ringArcs, ringRadii, RING_SIZE, RING_STROKE, usedArc, USED_RING_SIZE, USED_RING_STROKE, type RingArc } from './ringGeometry';
import type { CommonProps, ProviderId, Tone } from './types';
import { cx } from './cx';
import './Ring.css';

type NativeSpanProps = Omit<HTMLAttributes<HTMLSpanElement>, 'className' | 'style' | 'children' | 'role'>;

export type RingProps = CommonProps & NativeSpanProps & {
  /** Remaining percent of the shortest window (the outer arc); null when unknown (only the track is drawn). */
  outer: number | null;
  /** Remaining percent of the weekly window (the inner arc); null draws only its track, undefined leaves it out. */
  inner?: number | null;
  /** The colour role: neutral and provider draw in the provider's colour, the others in their status tokens. */
  tone: Tone;
  /** Whose colour a neutral or provider ring takes (unknown ids and endpoints take --provider-custom). */
  provider?: ProviderId;
  /** Where the outer window would be at an even rate until its reset, in percent: a tick across the outer arc. */
  pace?: number;
  /** Box size in px (34, the rail rings; 26 for compact rows). */
  size?: number;
  /** The accessible name (role="img"), for example "Codex: 20 % zostało". */
  label: string;
  /** Centred inside the rings (the provider icon). */
  children?: ReactNode;
  ref?: Ref<HTMLSpanElement>;
};

function Arc({ arc, c, className, stroke = RING_STROKE }: { arc: RingArc; c: number; className: string; stroke?: number }) {
  return (
    <circle className={className} cx={c} cy={c} r={arc.r} strokeWidth={stroke}
      strokeDasharray={`${arc.dash} ${arc.circumference}`} transform={`rotate(-90 ${c} ${c})`} />
  );
}

/** Usage rings: the outer arc is the shortest window, the inner arc the weekly one, both clockwise from 12 o'clock. */
export function Ring({ outer, inner, tone, provider, pace, size = RING_SIZE, label, children, testId, className, ref, ...rest }: RingProps) {
  const c = size / 2;
  const radii = ringRadii(size);
  const arcs = ringArcs({ outer, inner, size, pace });
  const byProvider = tone === 'provider' || (tone === 'neutral' && provider !== undefined);
  const style = { width: size, height: size, ...(byProvider ? { '--ui-tone': providerVar(provider ?? 'custom') } : null) } as CSSProperties;
  // The pace tick crosses the outer stroke and stays inside the box (the outer edge is half a pixel in).
  const tick = arcs.outer && arcs.paceAngle != null
    ? [pointAt(c, radii.outer - RING_STROKE / 2 - 1, arcs.paceAngle), pointAt(c, radii.outer + RING_STROKE / 2, arcs.paceAngle)]
    : null;
  return (
    <span {...rest} ref={ref} role="img" aria-label={label} className={cx('ui-ring', `ui-ring--${tone}`, className)} style={style} data-testid={testId}>
      <svg className="ui-ring__svg" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" focusable="false">
        <circle className="ui-ring__track" cx={c} cy={c} r={radii.outer} strokeWidth={RING_STROKE} />
        {inner === undefined ? null : <circle className="ui-ring__track" cx={c} cy={c} r={radii.inner} strokeWidth={RING_STROKE} />}
        {arcs.outer ? <Arc arc={arcs.outer} c={c} className="ui-ring__arc ui-ring__arc--outer" /> : null}
        {arcs.inner ? <Arc arc={arcs.inner} c={c} className="ui-ring__arc ui-ring__arc--inner" /> : null}
        {tick ? <line className="ui-ring__pace" x1={tick[0].x} y1={tick[0].y} x2={tick[1].x} y2={tick[1].y} /> : null}
      </svg>
      {children == null ? null : <span className="ui-ring__content">{children}</span>}
    </span>
  );
}

export type UsedRingProps = CommonProps & {
  /** Used percent, 0-100 (clamped). */
  used: number;
  /** Neutral: the colour of the text around it, so in a button it answers the pointer as an icon does. */
  tone?: 'neutral' | 'warning' | 'danger';
  /** Box size in px: that of an icon in a button (18). */
  size?: number;
};

/** One thin arc of what is USED (`Ring` draws what is left), in the place of an icon. Its button says the number. */
export function UsedRing({ used, tone = 'neutral', size = USED_RING_SIZE, testId, className }: UsedRingProps) {
  const c = size / 2;
  const arc = usedArc(used, size);
  return (
    <span className={cx('ui-ring', 'ui-ring--used', `ui-ring--${tone}`, className)} style={{ width: size, height: size }} aria-hidden="true" data-testid={testId}>
      <svg className="ui-ring__svg" width={size} height={size} viewBox={`0 0 ${size} ${size}`} focusable="false">
        <circle className="ui-ring__track" cx={c} cy={c} r={arc.r} strokeWidth={USED_RING_STROKE} />
        <Arc arc={arc} c={c} className="ui-ring__arc" stroke={USED_RING_STROKE} />
      </svg>
    </span>
  );
}
