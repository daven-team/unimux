import type { ButtonHTMLAttributes, MouseEvent, ReactNode, Ref } from 'react';
import { BusyRing } from './Spinner';
import { Icon, type IconSize } from './Icon';
import type { IconName } from './icons/registry';
import type { CommonProps, IconButtonSize } from './types';
import { cx } from './cx';
import './Button.css';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'link';

/** Native attributes a button may still pass (aria-*, data-*, autoFocus, id, pointer and key handlers); never `style`. */
type NativeButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'className' | 'style' | 'children' | 'title' | 'disabled' | 'onClick'>;

export type ButtonProps = CommonProps & NativeButtonProps & {
  variant?: ButtonVariant;
  size?: IconButtonSize;
  icon?: IconName;
  iconRight?: IconName;
  /** Shows the busy ring instead of the icon and blocks clicks until the work is done. */
  loading?: boolean;
  /** While it is loading the button keeps the focus (aria-disabled): for one that can be pressed again after a failure. */
  keepsFocus?: boolean;
  /** A quiet line that opens or leads on, in the flow of a text: its words begin where the text does, the fill of the pointer goes around them. */
  inline?: boolean;
  /** Its words wrap and are never cut: an answer that says all that it allows. */
  wraps?: boolean;
  /** A row of a form that opens a choice: as wide as the form, and its text stands where that of a `Select` does. */
  field?: boolean;
  /** A circle with its icon alone: what sends and stops in a field, nothing else. */
  round?: boolean;
  disabled?: boolean;
  type?: 'button' | 'submit';
  title?: string;
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  children?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
};

/** The icon size that goes with a control size. */
export const ICON_SIZE: Record<IconButtonSize, IconSize> = { xs: 12, sm: 14, md: 16, lg: 16 };

/** A text button: primary, secondary (default), ghost, danger or link, in three sizes (and `xs` for the bar at the bottom), with an optional icon and loading state. */
export function Button({ variant = 'secondary', size = 'md', icon, iconRight, loading = false, keepsFocus = false, inline = false, wraps = false, field = false, round = false, disabled = false, type = 'button', title, onClick, children, testId, className, ref, ...rest }: ButtonProps) {
  // The arrow of a button that opens something is that of a Select.
  const isArrow = iconRight?.startsWith('chevron-');
  const isHeld = loading && keepsFocus && !disabled;
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      className={cx('ui-button', `ui-button--${variant}`, `ui-button--${size}`, inline && 'ui-button--inline', wraps && 'ui-button--wraps', field && 'ui-button--field', round && 'ui-button--round', loading && 'is-loading', className)}
      disabled={disabled || (loading && !isHeld)}
      aria-disabled={isHeld || rest['aria-disabled']}
      aria-busy={loading || undefined}
      title={title}
      data-testid={testId}
      onClick={isHeld ? (e) => e.preventDefault() : onClick}
    >
      {loading ? <BusyRing className="ui-button__spinner" /> : icon ? <Icon name={icon} size={ICON_SIZE[size]} /> : null}
      {children !== undefined && children !== null && children !== false ? <span className="ui-button__label">{children}</span> : null}
      {iconRight ? <Icon name={iconRight} size={isArrow ? ICON_SIZE.sm : ICON_SIZE[size]} className={isArrow ? 'ui-button__arrow' : undefined} /> : null}
    </button>
  );
}
