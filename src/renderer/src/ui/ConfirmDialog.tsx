import { useId, useRef, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { useUiText } from './text';
import type { CommonProps } from './types';

export type ConfirmOptions = {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  /** Default `Anuluj` in the shown language. */
  cancelLabel?: string;
  /** 'danger' makes the confirm button the danger button (removing, discarding). */
  tone?: 'default' | 'danger';
  /** Opens on Cancel, and only the confirm button itself confirms: an Enter typed as the dialog appears says no. */
  cautious?: boolean;
};

export type ConfirmDialogProps = CommonProps & ConfirmOptions & {
  open: boolean;
  /** The work after confirming runs: both buttons are disabled, the confirm button shows it is busy, Esc does nothing. */
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Gallery only: drawn in place (see Dialog). */
  inline?: boolean;
};

/** Keys Enter must keep: a focused button or link activates itself, a text area takes a new line, a list picks its row. */
function keepsEnter(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('button, a[href], textarea, select, [role="listbox"], [role="menu"], [contenteditable="true"]');
}

/**
 * A small yes/no dialog: the message, Cancel and the confirm button (focused, so Enter confirms; Enter anywhere else in the
 * dialog confirms too, unless it is `cautious`; a held Enter does nothing). Test ids: the dialog `dialog-confirm`, the buttons `confirm-ok` and `confirm-cancel`.
 */
export function ConfirmDialog({ open, title, message, confirmLabel, cancelLabel, tone = 'default', cautious = false, busy = false, onConfirm, onCancel, inline, testId = 'dialog-confirm', className }: ConfirmDialogProps) {
  const tr = useUiText();
  const messageId = useId();
  const confirmButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Still held from what opened the dialog: it answers nothing, and closes nothing that would open the dialog again.
    if (e.key === 'Enter' && e.repeat) return e.preventDefault();
    if (cautious || e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.nativeEvent.isComposing || keepsEnter(e.target)) return;
    e.preventDefault();
    if (!busy) onConfirm();
  };
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title={title}
      size="sm"
      dismissable={!busy}
      initialFocus={cautious ? cancelButton : confirmButton}
      describedBy={messageId}
      onKeyDown={onKeyDown}
      inline={inline}
      testId={testId}
      className={className}
      footer={<>
        <Button ref={cancelButton} testId="confirm-cancel" disabled={busy} onClick={onCancel}>{cancelLabel ?? tr('Anuluj')}</Button>
        <Button ref={confirmButton} testId="confirm-ok" variant={tone === 'danger' ? 'danger' : 'primary'} loading={busy} onClick={onConfirm}>{confirmLabel}</Button>
      </>}
    >
      <div id={messageId} className="ui-confirm__message">{message}</div>
    </Dialog>
  );
}

// The confirms useConfirm asks for, shown one at a time by the window's ConfirmHost.
type ConfirmRequest = ConfirmOptions & { id: number; resolve(confirmed: boolean): void };

let requests: readonly ConfirmRequest[] = [];
let nextId = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const snapshot = () => requests;

function emit(): void {
  for (const listener of listeners) listener();
}

/** useConfirm for code outside the components (menus). */
export function requestConfirm(options: ConfirmOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    requests = [...requests, { ...options, id: ++nextId, resolve }];
    emit();
  });
}

function settle(id: number, confirmed: boolean): void {
  const request = requests.find((r) => r.id === id);
  if (!request) return;
  requests = requests.filter((r) => r !== request);
  emit();
  request.resolve(confirmed);
}

/** Asks for a confirmation: resolves true when the person confirms, false on Cancel, Esc or the scrim. Needs a ConfirmHost. */
export function useConfirm(): (options: ConfirmOptions) => Promise<boolean> {
  return requestConfirm;
}

/** Shows the confirms useConfirm asks for, one at a time in the order asked. Mounted once per window (main.tsx). */
export function ConfirmHost() {
  const pending = useSyncExternalStore(subscribe, snapshot, snapshot);
  const current = pending[0];
  if (!current) return null;
  // The answer is shown at once (flushSync), so a confirm asked right after never meets this one's buttons still on screen.
  const answer = (confirmed: boolean) => flushSync(() => settle(current.id, confirmed));
  return (
    <ConfirmDialog
      key={current.id}
      open
      title={current.title}
      message={current.message}
      confirmLabel={current.confirmLabel}
      cancelLabel={current.cancelLabel}
      tone={current.tone}
      cautious={current.cautious}
      onConfirm={() => answer(true)}
      onCancel={() => answer(false)}
    />
  );
}
