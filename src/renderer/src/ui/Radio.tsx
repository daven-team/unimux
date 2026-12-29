import { useId, type InputHTMLAttributes, type ReactNode, type Ref } from 'react';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Radio.css';

type NativeRadioProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'className' | 'style' | 'children' | 'onChange' | 'checked' | 'name'>;

export type RadioProps = CommonProps & NativeRadioProps & {
  /** The radios of one choice have one name: the arrows move between them. Put them in a `role="radiogroup"` with a name. */
  name: string;
  checked: boolean;
  onChange: () => void;
  /** Without it (a card that is the label itself) only the ring is drawn. */
  label?: ReactNode;
  /** A line under the label that says what the choice means. */
  description?: ReactNode;
  ref?: Ref<HTMLInputElement>;
};

/** One of a few choices that need words; two or three short ones are a SegmentedControl, many are a Select. */
export function Radio({ label, description, checked, onChange, disabled, testId, className, ref, ...rest }: RadioProps) {
  const id = useId();
  const dot = <input {...rest} ref={ref} type="radio" className={cx('ui-radio__dot', label == null && className)} checked={checked} disabled={disabled} aria-describedby={description != null ? `${id}-text` : rest['aria-describedby']} data-testid={testId} onChange={onChange} />;
  if (label == null) return dot;
  return (
    <div className={cx('ui-radio', disabled && 'is-disabled', className)}>
      <label className="ui-radio__line">{dot}<span className="ui-radio__label">{label}</span></label>
      {description != null ? <div id={`${id}-text`} className="ui-radio__description">{description}</div> : null}
    </div>
  );
}
