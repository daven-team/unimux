import { useCallback, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { IconButton } from './IconButton';
import { PortalHost, useFocusTrap, useLayer } from './layers';
import { useUiText } from './text';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Dialog.css';

export type DialogSize = 'sm' | 'md' | 'lg' | 'xl';

export type DialogProps = CommonProps & {
  open: boolean;
  onClose: () => void;
  title: string;
  /** The title only names the dialog for screen readers (aria-label); no header is shown (command palette, tab switcher). */
  hideTitle?: boolean;
  /** Width: sm 400, md 520 (default), lg 720, xl 900 px, never wider than the window. */
  size?: DialogSize;
  /**
   * A column at the left, on the ground of what frames, under the title: the list whose chosen entry the body shows. The body has no
   * padding then and does not scroll by itself: it begins with a head of its own, which leaves the corner to the close button. In a dialog
   * under 680 px the column is gone; the body offers the list in another way there (`@container ui-dialog (max-width: 680px)`).
   */
  side?: ReactNode;
  /** Buttons under the body, right-aligned. */
  footer?: ReactNode;
  /** Esc, the close button and a press on the scrim close it (default true). */
  dismissable?: boolean;
  /** What the close button does instead of `onClose` (a question first); with it the button stays when not `dismissable`. */
  onCloseButton?: () => void;
  /** The name of the close button, when closing the dialog decides something (default "Zamknij"). */
  closeLabel?: string;
  /**
   * Where focus goes on open; default the first focusable of the body. 'dialog': the dialog itself, so a key still held from
   * the control that opened it presses nothing.
   */
  initialFocus?: RefObject<HTMLElement | null> | 'dialog';
  /** The id of the element that describes the dialog (aria-describedby). */
  describedBy?: string;
  /** Keys pressed inside the dialog (Esc never arrives here: the layer stack handles it). */
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  /** Gallery only: drawn in place, without the portal, scrim, focus trap or Esc layer. */
  inline?: boolean;
  children?: ReactNode;
};

/**
 * A modal dialog: portal to the body, a scrim over the window, focus kept inside and given back on close, and Esc for the
 * top layer only. `role="dialog"`, `aria-modal="true"`, named by its title. With a `testId` its parts have ids too: `<testId>-title`,
 * `<testId>-close`, `<testId>-side`, `<testId>-body` and `<testId>-foot`.
 */
export function Dialog({ open, onClose, title, hideTitle = false, size = 'md', side, footer, dismissable = true, onCloseButton, closeLabel, initialFocus, describedBy, onKeyDown, inline = false, children, testId, className }: DialogProps) {
  const tr = useUiText();
  const part = (name: 'title' | 'close' | 'side' | 'body' | 'foot') => testId ? `${testId}-${name}` : undefined;
  const titleId = useId();
  const panel = useRef<HTMLDivElement | null>(null);
  const live = open && !inline;
  const layer = useLayer(live, () => { if (dismissable) onClose(); }, undefined, true);
  useFocusTrap(panel, live, initialFocus === 'dialog' ? panel : initialFocus);
  // Popovers, select lists and menus opened inside render into the panel: they paint above it (their z-index counts in the
  // scrim's stacking context, the panel makes none) and stay inside the aria-modal element.
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const panelRef = useCallback((el: HTMLDivElement | null) => { panel.current = el; setHost(el); }, []);
  if (!open) return null;
  const heading = hideTitle ? null : <h2 id={titleId} className="ui-dialog__title" data-testid={part('title')}>{title}</h2>;
  const close = dismissable || onCloseButton
    ? <IconButton icon="close" label={closeLabel ?? tr('Zamknij')} size="sm" testId={part('close')} className="ui-dialog__close" data-ui-focus-skip="" onClick={onCloseButton ?? onClose} />
    : null;
  const content = <div className="ui-dialog__body" data-testid={part('body')}>{children}</div>;
  const foot = footer ? <div className="ui-dialog__footer" data-keeps-clear="" data-testid={part('foot')}>{footer}</div> : null;
  const dialog = (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal={inline ? undefined : true}
      aria-labelledby={hideTitle ? undefined : titleId}
      aria-label={hideTitle ? title : undefined}
      aria-describedby={describedBy}
      tabIndex={-1}
      className={cx('ui-dialog', `ui-dialog--${size}`, side != null && 'ui-dialog--side', inline && 'is-inline', className)}
      data-testid={testId}
      onKeyDown={onKeyDown}
    >
      {side != null ? (
        <div className="ui-dialog__columns">
          <div className="ui-dialog__side" data-testid={part('side')}>{heading}{side}</div>
          <div className="ui-dialog__main">{content}{foot}{close}</div>
        </div>
      ) : <>{heading ? <div className="ui-dialog__header">{heading}{close}</div> : null}{content}{foot}</>}
    </div>
  );
  if (inline) return dialog;
  return createPortal(
    <div
      className="ui-dialog-scrim"
      // A press on the scrim while a popover or menu is open above only closes that layer (it handles the press itself on
      // pointerdown). The check is against the top layer when the press started: by this mousedown the popover is gone.
      onMouseDown={(e) => { if (e.target === e.currentTarget && dismissable && layer.wasTopAtPress(e.target)) onClose(); }}
    >
      <PortalHost.Provider value={host}>{dialog}</PortalHost.Provider>
    </div>,
    document.body,
  );
}
