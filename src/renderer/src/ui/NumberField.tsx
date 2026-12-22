import { useState, type KeyboardEvent, type Ref } from 'react';
import { useFieldControl } from './Field';
import type { NativeInputProps } from './Input';
import type { CommonProps, Size } from './types';
import { cx } from './cx';
import { uiLanguage } from './text';
import './Input.css';

export type NumberFieldProps = CommonProps & Omit<NativeInputProps, 'min' | 'max' | 'step'> & {
  value: number;
  onChange: (n: number) => void;
  min: number;
  max: number;
  /** The step of the arrows and of the rounding (1 by default); the steps count from `min`. */
  step?: number;
  /** A unit shown after the number (px, ms, %). */
  unit?: string;
  size?: Size;
  /** Marks the field invalid; inside a Field with an error this is the default. */
  invalid?: boolean;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  id?: string;
  ref?: Ref<HTMLInputElement>;
};

const decimals = (n: number) => (String(n).split('.')[1] ?? '').length;

/** `n` clamped to [min, max] and rounded to the nearest step counted from `min` (never past `max`). */
export function clampToStep(n: number, min: number, max: number, step = 1): number {
  const clamped = Math.min(max, Math.max(min, n));
  if (!(step > 0)) return clamped;
  let rounded = min + Math.round((clamped - min) / step) * step;
  if (rounded > max) rounded -= step;
  if (rounded < min) rounded = min;
  return Number(rounded.toFixed(Math.max(decimals(step), decimals(min))));
}

/** A typed number, or null when the text is not one (a comma counts as the decimal point). */
export function parseNumber(text: string): number | null {
  const t = text.trim().replace(',', '.');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** The number as the shown language writes it ("21,99"), every decimal kept and no grouping. */
const numberText = (n: number): string => String(n).replace('.', (1.1).toLocaleString(uiLanguage()).charAt(1));

/**
 * A number with a range: the typed text stays as typed while editing; blur and Enter clamp it to [min, max] and round it to
 * `step`; ArrowUp and ArrowDown step. Text that is not a number goes back to the value.
 */
export function NumberField({ value, onChange, min, max, step = 1, unit, size = 'md', invalid, onKeyDown, id, testId, className, ref, disabled, onBlur, ...rest }: NumberFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const field = useFieldControl({ id, describedBy: rest['aria-describedby'], invalid });
  const emit = (n: number) => { if (n !== value) onChange(n); };
  const commit = () => {
    if (draft === null) return;
    const n = parseNumber(draft);
    setDraft(null);
    if (n !== null) emit(clampToStep(n, min, max, step));
  };
  const stepBy = (dir: 1 | -1) => {
    const base = (draft !== null ? parseNumber(draft) : null) ?? value;
    setDraft(null);
    emit(clampToStep(base + dir * step, min, max, step));
  };
  return (
    <div className={cx('ui-input', `ui-input--${size}`, 'ui-input--box', 'ui-number-field', disabled && 'is-disabled', className)} data-testid={testId}>
      <input
        {...rest}
        {...field}
        ref={ref}
        type="text"
        inputMode="decimal"
        role="spinbutton"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={unit ? `${numberText(value)} ${unit}` : undefined}
        className="ui-input__native"
        value={draft ?? numberText(value)}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => { commit(); onBlur?.(e); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); stepBy(e.key === 'ArrowUp' ? 1 : -1); return; }
          if (e.key === 'Enter') commit();
          onKeyDown?.(e);
        }}
      />
      {unit ? <span className="ui-input__unit" aria-hidden="true">{unit}</span> : null}
    </div>
  );
}
