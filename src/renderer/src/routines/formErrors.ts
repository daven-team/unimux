/** Brings the error of a form into view: the field that has it gets the keyboard, else the message above the form is shown. */
export function showError(form: HTMLElement | null): void {
  const wrong = form?.querySelector<HTMLElement>('[aria-invalid="true"]');
  const target = wrong ?? form?.querySelector<HTMLElement>('[role="alert"]');
  target?.scrollIntoView({ block: 'nearest' });
  wrong?.focus({ preventScroll: true });
}
