// The "?" next to a panel title: a small help card that says what the panel is for and what clicks and keys do.
// It opens on hover, on a click (then it stays until a click elsewhere, Esc or another click) and on keyboard focus.
// The card is a Popover: it stays inside the window, and Esc or a press elsewhere closes it.
import { Fragment, useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '../ui/Button';
import { Kbd } from '../ui/Kbd';
import { Popover } from '../ui/Popover';
import './helpPopover.css';

/** One line of the card: what to do (a key, a click) and what it does. */
export type HelpRow = readonly [key: string, text: ReactNode];

/** Leaving the "?" this long before reaching the card still keeps it open. */
const CLOSE_DELAY = 160;

export function HelpPopover({ label, intro, rows, footer }: { label: string; intro?: ReactNode; rows?: readonly HelpRow[]; footer?: ReactNode }) {
  const id = useId();
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const closeTimer = useRef(0);

  const close = useCallback(() => {
    window.clearTimeout(closeTimer.current);
    setOpen(false);
    setPinned(false);
  }, []);
  const show = () => {
    window.clearTimeout(closeTimer.current);
    setOpen(true);
  };
  const leave = () => {
    window.clearTimeout(closeTimer.current);
    // Pinned by a click, or opened from the keyboard: the pointer passing by does not close it.
    if (pinned || pop.current?.contains(document.activeElement) || (document.activeElement === button && button?.matches(':focus-visible'))) return;
    closeTimer.current = window.setTimeout(close, CLOSE_DELAY);
  };

  useEffect(() => {
    if (!open) return;
    window.addEventListener('blur', close);
    return () => window.removeEventListener('blur', close);
  }, [open, close]);
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  return (
    <>
      <Button
        ref={setButton}
        variant="ghost"
        size="sm"
        className="help-button"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onPointerEnter={show}
        onPointerLeave={leave}
        onFocus={show}
        onBlur={(e) => { if (!pinned && !pop.current?.contains(e.relatedTarget as Node | null)) close(); }}
        onClick={() => {
          if (pinned) return close();
          show();
          setPinned(true);
        }}
      >?</Button>
      <Popover open={open} anchor={button} onClose={close} id={id} testId="help-popover" className="help-popover" onPointerEnter={show} onPointerLeave={leave}>
        {/* React events bubble through the portal to the panel: its own background menu is not for the card. */}
        <div ref={pop} className="help-card" onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}>
          {intro && <p>{intro}</p>}
          {rows && rows.length > 0 && (
            <div className="help-rows">
              {rows.map(([key, text], i) => <Fragment key={i}><Kbd combo={key} className="help-key" /><span>{text}</span></Fragment>)}
            </div>
          )}
          {footer && <div className="help-foot">{footer}</div>}
        </div>
      </Popover>
    </>
  );
}
