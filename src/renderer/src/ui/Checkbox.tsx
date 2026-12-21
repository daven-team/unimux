import { useId, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react';
import { Icon } from './Icon';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Checkbox.css';

type NativeCheckboxProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'className' | 'style' | 'children' | 'onChange' | 'onClick' | 'disabled' | 'role' | 'aria-checked'>;

export type CheckboxProps = CommonProps & NativeCheckboxProps & {
  /** 'mixed' for a parent of partly checked rows (aria-checked="mixed"); a click then checks it. */
  checked: boolean | 'mixed';
  onChange: (checked: boolean) => void;
  /** The text after the box; clicking it toggles too. Without it pass aria-label. */
  label?: ReactNode;
  disabled?: boolean;
  ref?: Ref<HTMLButtonElement>;
};

/** A checkbox (role="checkbox") with an optional label; a click, Space or a click on the label toggles it. */
export function Checkbox({ checked, onChange, label, disabled = false, testId, className, ref, ...rest }: CheckboxProps) {
  const labelId = useId();
  const hasLabel = label !== undefined && label !== null && label !== false && label !== '';
  const box = (
    <button
      {...rest}
      ref={ref}
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-labelledby={rest['aria-labelledby'] ?? (hasLabel && !rest['aria-label'] ? labelId : undefined)}
      className={cx('ui-checkbox__box', checked !== false && 'is-checked')}
      disabled={disabled}
      data-testid={testId}
      onClick={() => onChange(checked !== true)}
    >
      {checked === 'mixed' ? <Icon name="minus" size={12} /> : checked ? <Icon name="check" size={12} /> : null}
    </button>
  );
  if (!hasLabel) return <span className={cx('ui-checkbox', disabled && 'is-disabled', className)}>{box}</span>;
  return (
    <label className={cx('ui-checkbox', disabled && 'is-disabled', className)}>
      {box}
      <span id={labelId} className="ui-checkbox__label">{label}</span>
    </label>
  );
}
