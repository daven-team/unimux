import type { ButtonHTMLAttributes, MouseEvent, Ref } from 'react';
import { Icon } from './Icon';
import { ICON_SIZE } from './Button';
import type { IconName } from './icons/registry';
import type { CommonProps, Size } from './types';
import { cx } from './cx';
import './IconButton.css';

type NativeButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'className' | 'style' | 'children' | 'title' | 'disabled' | 'onClick' | 'aria-label' | 'aria-pressed'>;

export type IconButtonProps = CommonProps & NativeButtonProps & {
  icon: IconName;
  /** Required: the accessible name and the tooltip (TooltipHost turns the title into the styled bubble). */
  label: string;
  size?: Size;
  variant?: 'ghost' | 'secondary' | 'danger';
  /** A toggle button: renders aria-pressed and the pressed look. */
  pressed?: boolean;
  disabled?: boolean;
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  ref?: Ref<HTMLButtonElement>;
};

/** A square button with one icon; `label` names it for screen readers and shows as its tooltip. */
export function IconButton({ icon, label, size = 'md', variant = 'ghost', pressed, disabled = false, onClick, testId, className, ref, ...rest }: IconButtonProps) {
  return (
    <button
      {...rest}
      ref={ref}
      type="button"
      className={cx('ui-icon-button', `ui-icon-button--${variant}`, `ui-icon-button--${size}`, pressed && 'is-pressed', className)}
      aria-label={label}
      title={label}
      aria-pressed={pressed === undefined ? undefined : pressed}
      disabled={disabled}
      data-testid={testId}
      onClick={onClick}
    >
      <Icon name={icon} size={ICON_SIZE[size]} />
    </button>
  );
}
