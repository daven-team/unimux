import type { ButtonHTMLAttributes, Ref } from 'react';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Switch.css';

type NativeSwitchProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'className' | 'style' | 'children' | 'onChange' | 'onClick' | 'disabled' | 'role' | 'aria-checked' | 'aria-label'>;

export type SwitchProps = CommonProps & NativeSwitchProps & {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The accessible name (the visible text sits next to the switch, in the row). */
  label: string;
  disabled?: boolean;
  ref?: Ref<HTMLButtonElement>;
};

/** An on/off switch (role="switch"); a click, Space or Enter flips it. */
export function Switch({ checked, onChange, label, disabled = false, testId, className, ref, onKeyDown, ...rest }: SwitchProps) {
  return (
    <button
      {...rest}
      ref={ref}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={cx('ui-switch', checked && 'is-on', className)}
      disabled={disabled}
      data-testid={testId}
      onClick={() => onChange(!checked)}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.defaultPrevented) return;
        // Handled here (and the native click on Space keyup and Enter keydown prevented) so a key flips it exactly once.
        if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!disabled) onChange(!checked); }
      }}
    >
      <span className="ui-switch__knob" aria-hidden="true" />
    </button>
  );
}
