import type { PointerEvent } from 'react';
import { cx } from './cx';
import { Button, type ButtonVariant } from './Button';
import type { Action, Size } from './types';
import './ActionButton.css';

/**
 * A button from an Action. With `collapses` only its icon is left in a narrow head; the label stays its name and becomes its
 * tooltip there.
 */
export function ActionButton({ action, variant, size, collapses = false, className }: { action: Action; variant?: ButtonVariant; size?: Size; collapses?: boolean; className?: string }) {
  const { label, icon, title, loading, disabled, testId, onClick } = action;
  const onPointerEnter = ({ currentTarget: el }: PointerEvent<HTMLButtonElement>) => {
    if (title === undefined && icon && collapses) el.title = el.querySelector<HTMLElement>('.ui-button__label')?.offsetWidth === 0 ? label : '';
  };
  return (
    <Button variant={variant} size={size} className={cx(collapses && icon && 'ui-action-collapses', className)} icon={icon} title={title} loading={loading} disabled={disabled} testId={testId} aria-label={icon ? label : undefined} onPointerEnter={onPointerEnter} onClick={onClick}>
      {label}
    </Button>
  );
}
