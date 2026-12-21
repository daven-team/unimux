// HoverCard: a card of details next to its trigger (a usage ring's limits, a chip's full text). It opens `openDelay` ms after
// the pointer enters the trigger, or at once when the trigger gets keyboard focus, stays open while the pointer is over the
// trigger or the card, and closes `closeDelay` ms after the pointer has left both (or the focus has left the trigger). Esc
// closes it as the top layer, a press outside closes it too (both through Popover).
import { cloneElement, useCallback, useEffect, useId, useRef, useState, type FocusEvent, type PointerEvent, type ReactElement, type ReactNode, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { Popover, type Placement } from './Popover';
import type { CommonProps } from './types';
import { cx } from './cx';
import './HoverCard.css';

export type HoverCardProps = CommonProps & {
  /** The element the card belongs to; its own pointer, focus handlers and ref are kept. */
  trigger: ReactElement;
  /** The card; a function is only called while the card is open. */
  content: ReactNode | (() => ReactNode);
  placement?: Placement;
  /** Milliseconds from the pointer entering the trigger to the card (250). */
  openDelay?: number;
  /** Milliseconds from the pointer leaving the trigger and the card to closing (80). */
  closeDelay?: number;
};

type TriggerProps = {
  ref?: Ref<HTMLElement>;
  onPointerEnter?: (e: PointerEvent<HTMLElement>) => void;
  onPointerLeave?: (e: PointerEvent<HTMLElement>) => void;
  onFocus?: (e: FocusEvent<HTMLElement>) => void;
  onBlur?: (e: FocusEvent<HTMLElement>) => void;
  'aria-describedby'?: string;
};

/** Whether the focus came from the keyboard (`:focus-visible`); true where the selector is unknown. */
function keyboardFocus(el: Element): boolean {
  try {
    return el.matches(':focus-visible');
  } catch {
    return true;
  }
}

function setRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') ref(value);
  else if (ref) (ref as { current: T | null }).current = value;
}

export function HoverCard({ trigger, content, placement = 'bottom-start', openDelay = 250, closeDelay = 80, testId, className }: HoverCardProps) {
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancel = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const later = (next: boolean, ms: number) => {
    cancel();
    // Rendered at once when the delay is over (not left to the scheduler), so the card shows exactly after the delay.
    timer.current = setTimeout(() => { timer.current = null; flushSync(() => setOpen(next)); }, ms);
  };
  useEffect(() => cancel, [cancel]);

  const props = trigger.props as TriggerProps;
  const ownRef = props.ref;
  const triggerRef = useCallback((el: HTMLElement | null) => { setAnchor(el); setRef(ownRef, el); }, [ownRef]);

  const merged: TriggerProps = {
    ref: triggerRef,
    onPointerEnter: (e) => { props.onPointerEnter?.(e); if (open) cancel(); else later(true, openDelay); },
    onPointerLeave: (e) => { props.onPointerLeave?.(e); if (open) later(false, closeDelay); else cancel(); },
    onFocus: (e) => { props.onFocus?.(e); if (keyboardFocus(e.currentTarget)) { cancel(); setOpen(true); } },
    onBlur: (e) => {
      props.onBlur?.(e);
      // Focus moving into the card keeps it open.
      if (e.relatedTarget instanceof Node && document.getElementById(id)?.contains(e.relatedTarget)) return;
      if (open) later(false, closeDelay);
    },
    'aria-describedby': open ? cx(props['aria-describedby'], id) : props['aria-describedby'],
  };

  return (
    <>
      {cloneElement(trigger as ReactElement<TriggerProps>, merged)}
      <Popover
        open={open}
        anchor={anchor}
        placement={placement}
        onClose={() => { cancel(); setOpen(false); }}
        id={id}
        testId={testId}
        className={cx('ui-hovercard', className)}
        onPointerEnter={cancel}
        onPointerLeave={() => later(false, closeDelay)}
      >
        {open ? (typeof content === 'function' ? content() : content) : null}
      </Popover>
    </>
  );
}
