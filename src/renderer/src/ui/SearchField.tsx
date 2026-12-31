import { useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { useUiText } from './text';
import { useFieldControl } from './Field';
import { Icon } from './Icon';
import { IconButton } from './IconButton';
import type { NativeInputProps } from './Input';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Input.css';

export type SearchFieldProps = CommonProps & NativeInputProps & {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Called after the field was cleared (Esc or the clear button), besides onChange(''). */
  onClear?: () => void;
  autoFocus?: boolean;
  /** Runs for every key but the Esc that clears a non-empty field. */
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  id?: string;
  /** Round ends, for the search beside a round primary IconButton. */
  round?: boolean;
  /** Controls inside the box after the clear button (the find toggles). */
  trailing?: ReactNode;
  ref?: Ref<HTMLInputElement>;
};

/**
 * A search box with a clear button while it holds text. Esc clears a non-empty field and stops there (a panel or dialog
 * around it stays open); in an empty field Esc goes on as usual.
 */
export function SearchField({ value, onChange, placeholder, onClear, autoFocus, onKeyDown, id, round, trailing, testId, className, ref, disabled, ...rest }: SearchFieldProps) {
  const tr = useUiText();
  const input = useRef<HTMLInputElement | null>(null);
  const field = useFieldControl({ id, describedBy: rest['aria-describedby'] });
  const clear = () => { onChange(''); onClear?.(); };
  const setRef = (el: HTMLInputElement | null) => {
    input.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) (ref as { current: HTMLInputElement | null }).current = el;
  };
  return (
    <div
      className={cx('ui-input', 'ui-input--md', 'ui-input--box', 'ui-search-field', round && 'ui-search-field--round', disabled && 'is-disabled', className)}
      data-testid={testId}
      onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); input.current?.focus(); } }}
    >
      <Icon name="search" size={14} />
      <input
        {...rest}
        {...field}
        ref={setRef}
        type="text"
        role={rest.role ?? 'searchbox'}
        className="ui-input__native"
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        disabled={disabled}
        spellCheck={rest.spellCheck ?? false}
        // While it holds text, Esc clears it instead of closing the dialog or popover it sits in (ui/layers.ts).
        data-ui-own-escape={value !== '' ? '' : undefined}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.nativeEvent.isComposing && value !== '') {
            e.preventDefault();
            e.stopPropagation();
            clear();
            return;
          }
          onKeyDown?.(e);
        }}
      />
      {value !== '' && !disabled ? (
        <IconButton
          icon="close"
          label={tr('Wyczyść')}
          size="sm"
          className="ui-input__clear"
          onClick={() => { clear(); input.current?.focus(); }}
        />
      ) : null}
      {trailing}
    </div>
  );
}
