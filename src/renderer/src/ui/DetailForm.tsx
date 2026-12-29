// DetailForm: the form of one thing. In the right panel its foot stands at the bottom edge; in the work (a new thing) the
// same form is a column of --form-w in the middle with the foot under its last field. It has no box, no steps and no tabs:
// groups are a space and a small title, and what is seldom needed waits under "Więcej".
import { useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type FormEvent, type HTMLAttributes, type ReactNode, type Ref } from 'react';
import { Button } from './Button';
import { Icon } from './Icon';
import { useUiText } from './text';
import type { CommonProps } from './types';
import { cx } from './cx';
import './DetailForm.css';

type NativeFormProps = Omit<HTMLAttributes<HTMLFormElement>, 'className' | 'style' | 'children' | 'title' | 'onSubmit'>;

export type DetailFormProps = CommonProps & NativeFormProps & {
  /** The groups, rows and "Więcej" of the form. */
  children: ReactNode;
  /** The words of the one filled button ("Zapisz", "Połącz"). */
  submitLabel: string;
  onSubmit: () => void;
  /** The work of the button is under way: it turns, keeps the focus and takes no second press. A wrong field is looked for when it ends. */
  busy?: boolean;
  disabled?: boolean;
  submitTestId?: string;
  /** Buttons left of the filled one ("Testuj", "Anuluj"); never a filled one. */
  secondary?: ReactNode;
  /** What went wrong with the whole of it (a Problem), right above the buttons. */
  problem?: ReactNode;
  ref?: Ref<HTMLFormElement>;
};

/** Puts the focus on the first control in `root` that is wrong, with the words under it in view. */
function focusFirstWrong(root: HTMLElement | null): void {
  const wrong = root?.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (!wrong) return;
  // The field first, with its error: the focus alone brings only the control into view.
  wrong.closest('.ui-field')?.scrollIntoView?.({ block: 'nearest' });
  wrong.focus();
}

/** A form with a foot that stays in view. After a press that finds something wrong the first wrong field has the focus. */
export function DetailForm({ children, submitLabel, onSubmit, busy = false, disabled = false, submitTestId, secondary, problem, testId, className, onInput, onFocus, ref, ...rest }: DetailFormProps) {
  const body = useRef<HTMLDivElement>(null);
  /** From a press to its answer, unless the user goes on elsewhere before that: a later error must not take the focus. */
  const isChecking = useRef(false);
  // A press that changes nothing outside (the same error again) must be looked at too.
  const [, look] = useReducer((presses: number) => presses + 1, 0);
  useLayoutEffect(() => {
    if (!isChecking.current || busy) return;
    isChecking.current = false;
    focusFirstWrong(body.current);
  });
  const goOn = () => { isChecking.current = false; };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    // A form inside a panel can sit in the React tree of another one.
    e.stopPropagation();
    if (busy || disabled) return;
    isChecking.current = true;
    look();
    onSubmit();
  };
  return (
    <form {...rest} ref={ref} noValidate className={cx('ui-detail-form', className)} data-testid={testId} onSubmit={submit} onInput={(e) => { goOn(); onInput?.(e); }} onFocus={(e) => { goOn(); onFocus?.(e); }}>
      <div ref={body} className="ui-detail-form__body" onPointerDown={goOn}>{children}</div>
      <div className="ui-detail-form__foot" data-keeps-clear="">
        {problem != null && problem !== false ? <div className="ui-detail-form__problem">{problem}</div> : null}
        <div className="ui-detail-form__buttons">
          {secondary}
          <Button variant="primary" type="submit" className="ui-detail-form__submit" loading={busy} keepsFocus disabled={disabled} testId={submitTestId}>{submitLabel}</Button>
        </div>
      </div>
    </form>
  );
}

/** Fields that belong together: a space, and a small title when one helps. */
export function FormGroup({ title, children, testId, className }: CommonProps & { title?: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role={title ? 'group' : undefined} aria-labelledby={title ? id : undefined} className={cx('ui-form-group', className)} data-testid={testId}>
      {title ? <h3 id={id} className="ui-form-group__title">{title}</h3> : null}
      {children}
    </div>
  );
}

/** Two short fields side by side (user and password); `narrowLast` for a host and its port. They stack where there is no room. */
export function FormRow({ narrowLast = false, children, testId, className }: CommonProps & { narrowLast?: boolean; children: ReactNode }) {
  return <div className={cx('ui-form-row', narrowLast && 'ui-form-row--narrow-last', className)} data-testid={testId}>{children}</div>;
}

/** The button "Więcej" alone, for a form that places what it opens itself. `body` is the id of that. */
export function MoreToggle({ isOpen, body, disabled, onToggle, testId, className }: CommonProps & { isOpen: boolean; body: string; disabled?: boolean; onToggle: () => void }) {
  const tr = useUiText();
  return (
    <button type="button" className={cx('ui-form-more__toggle', className)} aria-expanded={isOpen} aria-controls={isOpen ? body : undefined} disabled={disabled} data-testid={testId} onClick={onToggle}>
      <Icon name="chevron-right" size={12} className={isOpen ? 'is-open' : undefined} />{tr('Więcej')}
    </button>
  );
}

export type FormMoreProps = CommonProps & {
  /** A value inside differs from the default: what works differently must not be out of sight. */
  changed?: boolean;
  /** A field inside is wrong: it stays open until that is put right, and a press on the title leads to that field. */
  invalid?: boolean;
  children: ReactNode;
};

/** "Więcej": the fields that are seldom needed. It opens by itself when a value inside differs or is wrong. */
export function FormMore({ changed = false, invalid = false, children, testId, className }: FormMoreProps) {
  const id = useId();
  const inside = useRef<HTMLDivElement>(null);
  const [wanted, setWanted] = useState(changed || invalid);
  useEffect(() => { if (changed || invalid) setWanted(true); }, [changed, invalid]);
  // Not folded over an error, nor by itself when the last wrong character goes.
  const isOpen = wanted || invalid;
  return (
    <div className={cx('ui-form-more', className)}>
      <MoreToggle isOpen={isOpen} body={id} testId={testId} onToggle={() => { if (invalid) focusFirstWrong(inside.current); else setWanted(!wanted); }} />
      {isOpen ? <div ref={inside} id={id} className="ui-form-more__body">{children}</div> : null}
    </div>
  );
}
