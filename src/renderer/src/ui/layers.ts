// Overlay layers of the design system: dialogs, confirms, popovers and menus. One shared stack and one capture-phase
// `keydown` listener on window decide who gets Esc: only the top layer, and the key then stops there, so it reaches
// neither the layers below, nor document listeners, nor the terminal (xterm) under them. A control that uses Esc itself
// while it has something to undo (a search field with text) carries `data-ui-own-escape` and keeps the key.
import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';

interface Layer {
  /** Open order: a layer opened later (or rendered inside another in the same commit) sits above. */
  order: number;
  onEscape(): void;
}

const layers = new Set<Layer>();
let nextOrder = 0;
let installed = false;

/** The layer Esc goes to: the one opened last. */
function topLayer(): Layer | null {
  let top: Layer | null = null;
  for (const layer of layers) if (!top || layer.order > top.order) top = layer;
  return top;
}

function onKeyDown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || e.isComposing || layers.size === 0) return;
  if (e.target instanceof Element && e.target.closest('[data-ui-own-escape]')) return;
  const top = topLayer();
  if (!top) return;
  e.preventDefault();
  e.stopPropagation();
  // Also the other window listeners added after this one (the 1.2.8 overlays register their own capture listener).
  e.stopImmediatePropagation();
  top.onEscape();
}

function install(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('keydown', onKeyDown, true);
}

/**
 * Registers an overlay layer while `open`: Esc anywhere in the window then calls `onEscape` of the top layer only (a layer
 * that should not close on Esc passes a no-op, and still keeps Esc from the layers under it). `isTop()` tells whether this
 * layer is the top one right now.
 */
export function useLayer(open: boolean, onEscape: () => void): { isTop(): boolean } {
  const callback = useRef(onEscape);
  callback.current = onEscape;
  // The order is taken while rendering, which runs parents before children: a layer rendered inside another one that opens
  // in the same commit still sits above it, although its effects run first.
  const order = useRef(0);
  if (!open) order.current = 0;
  else if (order.current === 0) order.current = ++nextOrder;
  const layer = useRef<Layer | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    install();
    const entry: Layer = { order: order.current || ++nextOrder, onEscape: () => callback.current() };
    layers.add(entry);
    layer.current = entry;
    return () => {
      layers.delete(entry);
      if (layer.current === entry) layer.current = null;
    };
  }, [open]);
  return useMemo(() => ({ isTop: () => layer.current !== null && topLayer() === layer.current }), []);
}

const FOCUSABLE = [
  'a[href]', 'area[href]', 'button:not(:disabled)', 'input:not(:disabled):not([type="hidden"])', 'select:not(:disabled)',
  'textarea:not(:disabled)', 'iframe', '[contenteditable=""]', '[contenteditable="true"]', '[tabindex]:not([tabindex="-1"])',
].join(', ');

/** The elements Tab stops at inside `root`, in document order. */
export function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.closest('[hidden], [inert], [aria-hidden="true"]'));
}

/**
 * Keeps keyboard focus inside `ref` while `active`: on open it moves in (to `initialFocus`, else the first focusable that is
 * not marked `data-ui-focus-skip`, else the first focusable, else the container; focus an `autoFocus` child already took
 * stays), Tab and Shift+Tab wrap at the ends, and on close focus goes back to the element that had it before.
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean, initialFocus?: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const root = ref.current;
    if (!active || !root) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!root.contains(document.activeElement)) {
      const items = focusableIn(root);
      const target = initialFocus?.current ?? items.find((el) => !el.hasAttribute('data-ui-focus-skip')) ?? items[0] ?? root;
      target.focus({ preventScroll: true });
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
      const items = focusableIn(root);
      if (items.length === 0) { e.preventDefault(); root.focus({ preventScroll: true }); return; }
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement;
      if (e.shiftKey && (current === first || current === root)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && current === last) { e.preventDefault(); first.focus(); }
    };
    root.addEventListener('keydown', onKey);
    return () => {
      root.removeEventListener('keydown', onKey);
      // Back to the opener unless the person already moved on to something else outside the layer.
      const now = document.activeElement;
      const lost = !now || now === document.body || root.contains(now) || !now.isConnected;
      if (lost && opener && opener.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
    };
    // `initialFocus` is read once, when the trap starts.
  }, [active, ref]);
}
