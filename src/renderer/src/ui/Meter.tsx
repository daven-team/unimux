import type { CSSProperties, HTMLAttributes, Ref } from 'react';
import { providerVar } from '../theme/tokens';
import { autoTone, clampPercent } from './ringGeometry';
import type { CommonProps, ProviderId, Tone } from './types';
import { cx } from './cx';
import './Meter.css';

type NativeDivProps = Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style' | 'children' | 'role'>;

export type MeterProps = CommonProps & NativeDivProps & {
  /** Used percent, 0-100 (clamped). */
  value: number;
  /**
   * The colour role; 'auto' picks it from the remaining percent (100 - value): neutral at 30 % and above, warning under 30,
   * danger under 10. Defaults to 'provider' when `provider` is set, else 'neutral'.
   */
  tone?: Tone | 'auto';
  /** Whose colour fills a neutral or provider meter (unknown ids and endpoints take --provider-custom). */
  provider?: ProviderId;
  /** The accessible name (aria-label), for example the window name "5h". */
  label?: string;
  /** Where the value would be at an even pace, in percent: a 1 px tick on the bar. */
  pace?: number;
  /** Bar height: 'sm' (4 px) or 'md' (6 px, the default). */
  size?: 'sm' | 'md';
  ref?: Ref<HTMLDivElement>;
};

/** The tone a meter shows for `value` used percent. */
export function meterTone(value: number, tone: Tone | 'auto' | undefined, provider: ProviderId | undefined): Tone {
  if (tone === 'auto') return autoTone(100 - (clampPercent(value) ?? 0));
  return tone ?? (provider ? 'provider' : 'neutral');
}

/** A usage bar (a limit window, a quota) on the track, in a tone, with an optional pace tick. */
export function Meter({ value, tone, provider, label, pace, size = 'md', testId, className, ref, ...rest }: MeterProps) {
  const shown = meterTone(value, tone, provider);
  const used = clampPercent(value) ?? 0;
  const tick = clampPercent(pace);
  const style = provider && (shown === 'provider' || shown === 'neutral') ? ({ '--ui-tone': providerVar(provider) } as CSSProperties) : undefined;
  return (
    <div
      {...rest}
      ref={ref}
      role="meter"
      aria-valuenow={used}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
      className={cx('ui-meter', `ui-meter--${size}`, `ui-meter--${shown}`, className)}
      style={style}
      data-testid={testId}
    >
      <span className="ui-meter__fill" style={{ width: `${used}%` }} />
      {tick == null ? null : <span className="ui-meter__pace" style={{ left: `${tick}%` }} aria-hidden="true" />}
    </div>
  );
}
