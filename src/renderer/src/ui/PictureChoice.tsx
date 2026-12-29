import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { segmentTarget } from './SegmentedControl';
import type { CommonProps } from './types';
import { cx } from './cx';
import './PictureChoice.css';

export type PictureOption<T extends string> = { value: T; label: string; picture: ReactNode; testId?: string; title?: string; /** A small line under the name. */ note?: ReactNode };

export type PictureChoiceProps<T extends string> = CommonProps & {
  options: readonly PictureOption<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
  /** The chosen one, in a form. Left out where a press leads on (the first screen): then they are large cards and plain buttons. */
  value?: T;
  disabled?: boolean;
};

/** A few things to choose from by their picture: the kinds of a database. In a form one tab stop, and the arrows choose. */
export function PictureChoice<T extends string>({ options, onChange, ariaLabel, value, disabled = false, testId, className }: PictureChoiceProps<T>) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const isForm = value !== undefined;
  const chosen = options.findIndex((option) => option.value === value);
  const onKeyDown = (e: KeyboardEvent, index: number) => {
    const next = isForm ? segmentTarget(e.key, index, options.length) : null;
    if (next === null) return;
    e.preventDefault();
    buttons.current[next]?.focus();
    onChange(options[next].value);
  };
  return (
    <div role={isForm ? 'radiogroup' : 'group'} aria-label={ariaLabel} className={cx('ui-picture-choice', !isForm && 'ui-picture-choice--cards', className)} data-testid={testId}>
      {options.map((option, i) => (
        <button
          key={option.value}
          ref={(el) => { buttons.current[i] = el; }}
          type="button"
          role={isForm ? 'radio' : undefined}
          aria-checked={isForm ? i === chosen : undefined}
          tabIndex={!isForm || i === Math.max(0, chosen) ? 0 : -1}
          className={cx('ui-picture-choice__option', i === chosen && 'is-chosen')}
          disabled={disabled}
          title={option.title}
          data-testid={option.testId}
          onClick={() => { if (i !== chosen) onChange(option.value); }}
          onKeyDown={(e) => onKeyDown(e, i)}
        >
          {option.picture}
          <span className="ui-picture-choice__label">{option.label}</span>
          {option.note && <span className="ui-picture-choice__note">{option.note}</span>}
        </button>
      ))}
    </div>
  );
}
