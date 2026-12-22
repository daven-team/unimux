import type { InputHTMLAttributes, KeyboardEvent, Ref } from 'react';
import { useFieldControl } from './Field';
import type { CommonProps, Size } from './types';
import { cx } from './cx';
import './Input.css';

/** Native attributes an input may still pass (aria-*, data-*, name, autoComplete, readOnly, disabled, focus handlers); never `style`. */
export type NativeInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'className' | 'style' | 'size' | 'value' | 'onChange' | 'children' | 'id' | 'placeholder' | 'autoFocus' | 'onKeyDown'>;

export type InputProps = CommonProps & NativeInputProps & {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  size?: Size;
  /** Marks the field invalid (aria-invalid and the danger border); inside a Field with an error this is the default. */
  invalid?: boolean;
  type?: 'text' | 'password' | 'url' | 'time' | 'datetime-local';
  autoFocus?: boolean;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  id?: string;
  ref?: Ref<HTMLInputElement>;
};

/** A one-line text field; inside a Field it takes the Field's id, hint and error. */
export function Input({ value, onChange, placeholder, size = 'md', invalid, type = 'text', autoFocus, onKeyDown, id, testId, className, ref, ...rest }: InputProps) {
  const field = useFieldControl({ id, describedBy: rest['aria-describedby'], invalid });
  return (
    <input
      {...rest}
      {...field}
      ref={ref}
      type={type}
      className={cx('ui-input', `ui-input--${size}`, className)}
      value={value}
      placeholder={placeholder}
      autoFocus={autoFocus}
      spellCheck={rest.spellCheck ?? false}
      data-testid={testId}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
    />
  );
}
