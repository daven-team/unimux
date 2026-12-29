import type { ButtonHTMLAttributes, MouseEvent, Ref } from 'react';
import { Icon } from './Icon';
import { ICON_SIZE } from './Button';
import type { IconName } from './icons/registry';
import type { CommonProps, IconButtonSize } from './types';
import { cx } from './cx';
import './Spinner.css';
import './IconButton.css';

type NativeButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'className' | 'style' | 'children' | 'title' | 'disabled' | 'onClick' | 'aria-label' | 'aria-pressed'>;

export type IconButtonProps = CommonProps & NativeButtonProps & {
  icon: IconName;
  /** Required: the accessible name and the tooltip (TooltipHost turns the title into the styled bubble). */
  label: string;
  size?: IconButtonSize;
  variant?: 'ghost' | 'secondary' | 'danger';
  /** A toggle button: renders aria-pressed and the pressed look. */
  pressed?: boolean;
  /** For a refresh button: its arrow turns while true (the same mark as RefreshIcon). Leave it out for other buttons. */
  spinning?: boolean;
  disabled?: boolean;
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  ref?: Ref<HTMLButtonElement>;
};

/** A square button with one icon; `label` names it for screen readers and shows as its tooltip. */
export function IconButton({ icon, label, size = 'md', variant = 'ghost', pressed, spinning, disabled = false, onClick, testId, className, ref, ...rest }: IconButtonProps) {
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
      {spinning === undefined ? <Icon name={icon} size={ICON_SIZE[size]} /> : (
        <span data-testid="refresh-icon" data-state={spinning ? 'spinning' : undefined} className={cx('ui-refresh-icon', spinning && 'is-spinning')} aria-hidden="true">
          <Icon name={icon} size={ICON_SIZE[size]} />
        </span>
      )}
    </button>
  );
}
