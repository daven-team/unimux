import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLayer, usePortalHost } from './layers';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Popover.css';

/** Where a popover opens against its anchor; `top-end` is what `bottom-end` flips to. */
export type Placement = 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end' | 'right-start' | 'left-start';

/** The gap between the anchor and the popover (--space-2). */
export const POPOVER_GAP = 4;
const GAP = POPOVER_GAP;
/** The popover never comes closer to the window edge than this (--space-4). */
const MARGIN = 8;

const FLIP: Record<Placement, Placement> = {
  'bottom-start': 'top-start', 'bottom-end': 'top-end', 'top-start': 'bottom-start', 'top-end': 'bottom-end',
  'right-start': 'left-start', 'left-start': 'right-start',
};

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

/** Top-left corner of a popover of `size` at `placement`, before clamping. */
function corner(anchor: DOMRect, size: { width: number; height: number }, placement: Placement): { x: number; y: number } {
  switch (placement) {
    case 'bottom-start': return { x: anchor.left, y: anchor.bottom + GAP };
    case 'bottom-end': return { x: anchor.right - size.width, y: anchor.bottom + GAP };
    case 'top-start': return { x: anchor.left, y: anchor.top - GAP - size.height };
    case 'top-end': return { x: anchor.right - size.width, y: anchor.top - GAP - size.height };
    case 'right-start': return { x: anchor.right + GAP, y: anchor.top };
    case 'left-start': return { x: anchor.left - GAP - size.width, y: anchor.top };
  }
}

/** `top`: what lies above it is not free, as the title bar. */
interface Viewport { width: number; height: number; top?: number }

/** The room on the side a placement opens towards. */
function room(anchor: DOMRect, viewport: Viewport, placement: Placement): number {
  if (placement.startsWith('bottom')) return viewport.height - MARGIN - (anchor.bottom + GAP);
  if (placement.startsWith('top')) return anchor.top - GAP - MARGIN - (viewport.top ?? 0);
  if (placement === 'right-start') return viewport.width - MARGIN - (anchor.right + GAP);
  return anchor.left - GAP - MARGIN;
}

/**
 * Where a popover of `size` goes next to `anchor`: at `placement` when it fits, else on the other side (or whichever side
 * has more room when neither fits), then moved to stay 8 px inside the viewport.
 */
export function placePopover(anchor: DOMRect, size: { width: number; height: number }, viewport: Viewport, placement: Placement): { x: number; y: number; placement: Placement } {
  const need = placement.startsWith('bottom') || placement.startsWith('top') ? size.height : size.width;
  const here = room(anchor, viewport, placement);
  const side = here >= need || here >= room(anchor, viewport, FLIP[placement]) ? placement : FLIP[placement];
  const at = corner(anchor, size, side);
  // clamp puts the lower bound last, so a popover wider or taller than the viewport starts at the margin.
  return { x: clamp(at.x, MARGIN, viewport.width - MARGIN - size.width), y: clamp(at.y, (viewport.top ?? 0) + MARGIN, viewport.height - MARGIN - size.height), placement: side };
}

export type PopoverProps = CommonProps & {
  open: boolean;
  /** The element (or rectangle) the popover opens against; a press on an anchor element does not count as outside. */
  anchor: HTMLElement | DOMRect | null;
  onClose: () => void;
  placement?: Placement;
  /** Names the popover for screen readers; it is then a non-modal `role="dialog"`. */
  ariaLabel?: string;
  /** It came up on its own: Esc closes it only with the focus in it or nowhere, else the key is for what the user types in. */
  passive?: boolean;
  /** Gallery only: drawn in place, without the portal, positioning, outside press or Esc layer. */
  inline?: boolean;
  /** The panel's id (a hover card's trigger points at it with aria-describedby). */
  id?: string;
  /** The pointer entering and leaving the panel (a hover card stays open while the pointer is over it). */
  onPointerEnter?: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerLeave?: (e: ReactPointerEvent<HTMLDivElement>) => void;
  children?: ReactNode;
};

type Position = { x: number; y: number; placement: Placement };

/**
 * A floating panel next to an anchor, on the popover surface. It flips and stays inside the window, follows the anchor on
 * resize and scroll, and a press outside it (when nothing is open above it) or Esc calls `onClose`. Focus is not moved.
 */
export function Popover({ open, anchor, onClose, placement = 'bottom-start', ariaLabel, passive = false, inline = false, id, onPointerEnter, onPointerLeave, children, testId, className }: PopoverProps) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const live = open && !inline;
  const layer = useLayer(live, onClose, passive ? (target) => target === document.body || (target instanceof Node && !!panel.current?.contains(target)) : undefined);
  // Inside a dialog the popover renders into the dialog panel (see usePortalHost), else into the body.
  const host = usePortalHost();
  const [position, setPosition] = useState<Position | null>(null);

  useLayoutEffect(() => {
    if (!live || !host) { setPosition(null); return; }
    const place = () => {
      const el = panel.current;
      if (!el || !anchor) return;
      const rect = anchor instanceof Element ? anchor.getBoundingClientRect() : anchor;
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      // For a panel of any length: one that is no higher than this never lies over its anchor, nor moves when it gets shorter.
      if (/^(top|bottom)/.test(placement)) el.style.setProperty('--popover-room', `${Math.max(room(rect, viewport, placement), room(rect, viewport, FLIP[placement]))}px`);
      const next = placePopover(rect, { width: el.offsetWidth, height: el.offsetHeight }, viewport, placement);
      setPosition((prev) => prev && prev.x === next.x && prev.y === next.y && prev.placement === next.placement ? prev : next);
    };
    place();
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    if (panel.current) observer?.observe(panel.current);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
      observer?.disconnect();
    };
  }, [live, host, anchor, placement]);

  useEffect(() => {
    if (!live) return;
    const outside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target || panel.current?.contains(target)) return;
      if (anchor instanceof Element && anchor.contains(target)) return;
      // A layer above this one (a menu or select opened from inside it) handles its own outside press. Checked against the
      // top layer when the press started, so the order of the window listeners does not matter.
      if (!layer.wasTopAtPress(e.target)) return;
      close.current();
    };
    window.addEventListener('pointerdown', outside, true);
    return () => window.removeEventListener('pointerdown', outside, true);
  }, [live, anchor, layer]);

  if (!open) return null;
  const shown = position?.placement ?? placement;
  const box = (
    <div
      ref={panel}
      id={id}
      className={cx('ui-popover', inline ? 'is-inline' : !position && 'is-measuring', className)}
      data-placement={shown}
      role={ariaLabel ? 'dialog' : undefined}
      aria-label={ariaLabel}
      data-testid={testId}
      style={!inline && position ? { left: position.x, top: position.y } : undefined}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      {children}
    </div>
  );
  // Inside a dialog whose panel is not in the DOM yet (both opened in one commit), it waits one render.
  return inline ? box : host ? createPortal(box, host) : null;
}
