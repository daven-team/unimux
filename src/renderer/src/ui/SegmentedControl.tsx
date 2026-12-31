import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Badge } from './Badge';
import { Icon } from './Icon';
import type { IconName } from './icons/registry';
import type { CommonProps } from './types';
import { cx } from './cx';
import './SegmentedControl.css';

export type SegmentedOption<T extends string> = { value: T; label: string; icon?: IconName; testId?: string; /** A count or a state after the label; text and numbers are drawn as a Badge. */ badge?: ReactNode; /** What a dot on the option says; without a text there is none. */ news?: string };

export type SegmentedControlProps<T extends string> = CommonProps & {
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (v: T) => void;
  ariaLabel: string;
  /** The options are views of one place: the roles are those of tabs, not of radios. */
  tabs?: boolean;
  size?: 'sm' | 'md';
  /** Greys the whole row out: no option takes a press, a key or focus. */
  disabled?: boolean;
  /** Options that do not fit one line go to the next one instead of being cut: for forms, not for bars of a fixed height. */
  wrap?: boolean;
  /** Only the icons, in a narrow bar: the labels are the names and the tooltips. */
  isIconOnly?: boolean;
  /** As wide as its place, the options share it: over a list, in line with the field and the button there. */
  fill?: boolean;
};

/** The option a key moves to from `index` (Left/Up back, Right/Down on, both wrapping; Home and End), or null for other keys. */
export function segmentTarget(key: string, index: number, count: number): number | null {
  if (count === 0) return null;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (index - 1 + count) % count;
  if (key === 'ArrowRight' || key === 'ArrowDown') return (index + 1) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/**
 * A few exclusive options with short names: values (role="radiogroup") or, with `tabs`, the views of one place (role="tablist").
 * One tab stop, on the chosen option; the arrows
 * move and choose, Home and End jump to the ends.
 */
export function SegmentedControl<T extends string>({ value, options, onChange, ariaLabel, tabs = false, size = 'md', disabled = false, wrap = false, fill = false, isIconOnly = false, testId, className }: SegmentedControlProps<T>) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = options.findIndex((o) => o.value === value);
  const tabStop = selected >= 0 ? selected : 0;
  const choose = (index: number) => {
    const option = options[index];
    if (!option || disabled) return; // An option focused when the row was turned off still gets the keys.
    buttons.current[index]?.focus();
    if (option.value !== value) onChange(option.value);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = segmentTarget(e.key, index, options.length);
    if (next === null) return;
    e.preventDefault();
    choose(next);
  };
  return (
    <div role={tabs ? 'tablist' : 'radiogroup'} aria-label={ariaLabel} aria-disabled={disabled || undefined} className={cx('ui-segmented', `ui-segmented--${size}`, wrap && 'ui-segmented--wrap', fill && 'ui-segmented--fill', isIconOnly && 'ui-segmented--icons', className)} data-testid={testId}>
      {options.map((option, index) => (
        <button
          key={option.value}
          ref={(el) => { buttons.current[index] = el; }}
          type="button"
          role={tabs ? 'tab' : 'radio'}
          aria-checked={tabs ? undefined : index === selected}
          aria-selected={tabs ? index === selected : undefined}
          tabIndex={index === tabStop ? 0 : -1}
          className={cx('ui-segmented__option', index === selected && 'is-selected')}
          disabled={disabled}
          aria-label={isIconOnly ? option.label : undefined}
          title={isIconOnly ? option.label : undefined}
          data-testid={option.testId}
          onClick={() => choose(index)}
          onKeyDown={(e) => onKeyDown(e, index)}
        >
          {option.icon ? <Icon name={option.icon} size={size === 'sm' ? 12 : 14} /> : null}
          {!isIconOnly && <span className="ui-segmented__label">{option.label}</span>}
          {option.badge == null ? null : typeof option.badge === 'string' || typeof option.badge === 'number' ? <Badge>{option.badge}</Badge> : option.badge}
          {option.news ? <span className="ui-segmented__dot" role="img" aria-label={option.news} title={option.news} /> : null}
        </button>
      ))}
    </div>
  );
}
