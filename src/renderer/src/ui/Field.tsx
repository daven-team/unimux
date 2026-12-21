import { createContext, useContext, useId, type ReactNode } from 'react';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Field.css';

/** What a Field tells the control inside it: the id its label points at, the ids of its hint and error, and whether it has an error. */
type FieldInfo = { controlId: string; describedBy: string | undefined; invalid: boolean };

const FieldContext = createContext<FieldInfo | null>(null);

/**
 * The attributes a form control takes from the Field around it: its id (its own first), aria-describedby (its own ids plus
 * the Field's hint and error) and aria-invalid (its own `invalid`, else whether the Field shows an error).
 */
export function useFieldControl(own: { id?: string; describedBy?: string; invalid?: boolean }): { id: string | undefined; 'aria-describedby': string | undefined; 'aria-invalid': true | undefined } {
  const field = useContext(FieldContext);
  const describedBy = [own.describedBy, field?.describedBy].filter(Boolean).join(' ') || undefined;
  const invalid = own.invalid ?? field?.invalid ?? false;
  return { id: own.id ?? field?.controlId, 'aria-describedby': describedBy, 'aria-invalid': invalid || undefined };
}

export type FieldProps = CommonProps & {
  label: string;
  /** A short help text under the control. */
  hint?: string;
  /** An error under the control (in the danger colour); it also marks the control invalid. */
  error?: string | null;
  /** The id of the control the label names; without it the Field gives the control inside it an id of its own. */
  htmlFor?: string;
  /** Label on the left, control on the right (settings rows); hint and error stay under both. */
  inline?: boolean;
  children: ReactNode;
};

/** A labelled form row: ties its label, hint and error to the control inside it (htmlFor, aria-describedby, aria-invalid). */
export function Field({ label, hint, error, htmlFor, inline = false, children, testId, className }: FieldProps) {
  const base = useId();
  const controlId = htmlFor ?? `${base}-control`;
  const hintId = hint ? `${base}-hint` : undefined;
  const errorId = error ? `${base}-error` : undefined;
  const info: FieldInfo = { controlId, describedBy: [hintId, errorId].filter(Boolean).join(' ') || undefined, invalid: !!error };
  return (
    <div className={cx('ui-field', inline && 'ui-field--inline', className)} data-testid={testId}>
      <label className="ui-field__label" htmlFor={controlId}>{label}</label>
      <div className="ui-field__control">
        <FieldContext.Provider value={info}>{children}</FieldContext.Provider>
      </div>
      {hint ? <div id={hintId} className="ui-field__hint">{hint}</div> : null}
      {error ? <div id={errorId} className="ui-field__error">{error}</div> : null}
    </div>
  );
}
