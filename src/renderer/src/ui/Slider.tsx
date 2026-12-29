import type { CSSProperties, InputHTMLAttributes, Ref } from 'react';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Slider.css';

type NativeRangeProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'className' | 'style' | 'children' | 'onChange' | 'value' | 'min' | 'max'>;

export type SliderProps = CommonProps & NativeRangeProps & {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  /** The value as it is written beside the track, and said unless `aria-valuetext` says more. */
  shown?: string;
  ref?: Ref<HTMLInputElement>;
};

/** A native range input on a thin track that is filled up to its value. */
export function Slider({ value, min, max, onChange, shown, disabled, testId, className, ref, ...rest }: SliderProps) {
  return (
    <span className={cx('ui-slider', disabled && 'is-disabled', className)} data-testid={testId}>
      <input aria-valuetext={shown} {...rest} ref={ref} type="range" className="ui-slider__input" min={min} max={max} value={value} disabled={disabled}
        style={{ '--fill': (value - min) / (max - min || 1) } as CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
      {shown !== undefined ? <span className="ui-slider__value" aria-hidden="true">{shown}</span> : null}
    </span>
  );
}
