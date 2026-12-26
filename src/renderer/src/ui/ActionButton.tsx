import type { PointerEvent } from 'react';
import { isCut } from './Clip';
import { cx } from './cx';
import { Button, type ButtonVariant } from './Button';
import type { Action, Size } from './types';
import './ActionButton.css';

/**
 * A button from an Action. With `collapses` only its icon is left in a narrow head, and one without an icon may end with an
 * ellipsis; the label stays its name and becomes its tooltip there.
 */
export function ActionButton({ action, variant, size, collapses = false, className }: { action: Action; variant?: ButtonVariant; size?: Size; collapses?: boolean; className?: string }) {
  const { id, label, icon, title, loading, keepsFocus, disabled, testId, onClick } = action;
  const onPointerEnter = ({ currentTarget: el }: PointerEvent<HTMLButtonElement>) => {
    const words = el.querySelector<HTMLElement>('.ui-button__label');
    if (title === undefined && collapses && words) el.title = words.offsetWidth === 0 || isCut(words) ? label : '';
  };
  return (
    <Button variant={variant} size={size} className={cx(collapses && icon && 'ui-action-collapses', className)} icon={icon} title={title} loading={loading} keepsFocus={keepsFocus} disabled={disabled} testId={testId} data-action={id} aria-label={icon ? label : undefined} onPointerEnter={onPointerEnter} onClick={onClick}>
      {label}
    </Button>
  );
}
