import type { HTMLAttributes, ReactNode, Ref } from 'react';
import { clampPercent, ringDash, RING_SIZE, RING_STROKE, USED_RING_SIZE, USED_RING_STROKE } from './ringGeometry';
import type { CommonProps, Tone } from './types';
import { cx } from './cx';
import './Ring.css';

type NativeSpanProps = Omit<HTMLAttributes<HTMLSpanElement>, 'className' | 'style' | 'children' | 'role'>;

export type RingProps = CommonProps & NativeSpanProps & {
  /** The percent left, the number of its name: the arc. Null when it is not known (the plain track); 0 colours the track. */
  left: number | null;
  /** The colour role. `provider` is a limit with enough left: green for every provider, whose mark stands inside. */
  tone: Tone;
  /** Box size in px. An even one keeps the edges on whole pixels. */
  size?: number;
  /** The accessible name (role="img"), for example "Codex: 20 % zostało". */
  label: string;
  /** Centred inside the ring (the provider icon). */
  children?: ReactNode;
  ref?: Ref<HTMLSpanElement>;
};

function Circles({ size, r, stroke, percent }: { size: number; r: number; stroke: number; percent: number | null }) {
  const c = size / 2;
  const dash = percent ? ringDash(percent, r, stroke) : null;
  return (
    <svg className="ui-ring__svg" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" focusable="false">
      <circle className="ui-ring__track" cx={c} cy={c} r={r} strokeWidth={stroke} />
      {percent ? (
        <circle className="ui-ring__arc" cx={c} cy={c} r={r} strokeWidth={stroke}
          {...(dash && { strokeDasharray: `${dash.dash} ${dash.around}`, strokeDashoffset: dash.offset, transform: `rotate(-90 ${c} ${c})` })} />
      ) : null}
    </svg>
  );
}

/** One thick ring with one number: what is left, clockwise from 12 o'clock. */
export function Ring({ left, tone, size = RING_SIZE, label, children, testId, className, ref, ...rest }: RingProps) {
  const percent = clampPercent(left);
  return (
    <span {...rest} ref={ref} role="img" aria-label={label} className={cx('ui-ring', `ui-ring--${tone}`, percent === 0 && 'is-empty', className)} style={{ width: size, height: size }} data-testid={testId}>
      <Circles size={size} r={(size - RING_STROKE) / 2} stroke={RING_STROKE} percent={percent} />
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
      <Circles size={size} r={(size - USED_RING_STROKE) / 2 - 1} stroke={USED_RING_STROKE} percent={clampPercent(used)} />
    </span>
  );
}
