import type { HTMLAttributes, ReactNode, Ref } from 'react';
import { clampPercent, ringDash, RING_SIZE, RING_STROKE, TWO_RINGS_AIR, TWO_RINGS_STROKE, USED_RING_SIZE, USED_RING_STROKE } from './ringGeometry';
import type { CommonProps, Tone } from './types';
import { cx } from './cx';
import './Ring.css';

type NativeSpanProps = Omit<HTMLAttributes<HTMLSpanElement>, 'className' | 'style' | 'children' | 'role'>;

export type RingProps = CommonProps & NativeSpanProps & {
  /** The percent left, the number of its name: the arc. Null when it is not known (the plain track); 0 colours the track. */
  left: number | null;
  /** The colour role. `provider` is a limit with enough left: green for every provider, whose mark stands inside. */
  tone: Tone;
  /** A second ring inside the first, with its own number and colour; both are then a little thinner. */
  inner?: { left: number | null; tone: Tone };
  /** Box size in px. An even one keeps the edges on whole pixels. */
  size?: number;
  /** The accessible name (role="img"), for example "Codex: 20 % zostało". */
  label: string;
  /** Centred inside the ring (the provider icon). */
  children?: ReactNode;
  ref?: Ref<HTMLSpanElement>;
};

/** One track and its arc, `edge` px from the edge of the box. */
function Circle({ size, edge = 0, stroke, percent, tone }: { size: number; edge?: number; stroke: number; percent: number | null; tone?: Tone }) {
  const c = size / 2;
  const r = c - edge - stroke / 2;
  const dash = percent ? ringDash(percent, r, stroke) : null;
  return (
    <g className={tone && `ui-ring--${tone}`}>
      <circle className={cx('ui-ring__track', percent === 0 && 'is-empty')} cx={c} cy={c} r={r} strokeWidth={stroke} />
      {percent ? (
        <circle className="ui-ring__arc" cx={c} cy={c} r={r} strokeWidth={stroke}
          {...(dash && { strokeDasharray: `${dash.dash} ${dash.around}`, strokeDashoffset: dash.offset, transform: `rotate(-90 ${c} ${c})` })} />
      ) : null}
    </g>
  );
}

const Drawing = ({ size, children }: { size: number; children: ReactNode }) => (
  <svg className="ui-ring__svg" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" focusable="false">{children}</svg>
);

/** What is left, clockwise from 12 o'clock: one thick ring, or two with a number each. */
export function Ring({ left, tone, inner, size = RING_SIZE, label, children, testId, className, ref, ...rest }: RingProps) {
  const stroke = inner ? TWO_RINGS_STROKE : RING_STROKE;
  return (
    <span {...rest} ref={ref} role="img" aria-label={label} className={cx('ui-ring', `ui-ring--${tone}`, className)} style={{ width: size, height: size }} data-testid={testId}>
      <Drawing size={size}>
        <Circle size={size} stroke={stroke} percent={clampPercent(left)} />
        {inner && <Circle size={size} edge={stroke + TWO_RINGS_AIR} stroke={stroke} percent={clampPercent(inner.left)} tone={inner.tone} />}
      </Drawing>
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

/** One arc of what is USED (`Ring` draws what is left), in the place of an icon. Its button says the number. */
export function UsedRing({ used, tone = 'neutral', size = USED_RING_SIZE, testId, className }: UsedRingProps) {
  return (
    <span className={cx('ui-ring', 'ui-ring--used', `ui-ring--${tone}`, className)} style={{ width: size, height: size }} aria-hidden="true" data-testid={testId}>
      <Drawing size={size}><Circle size={size} edge={1} stroke={USED_RING_STROKE} percent={clampPercent(used)} /></Drawing>
    </span>
  );
}
