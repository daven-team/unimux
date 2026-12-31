// Overlay layers of the design system: dialogs, confirms, popovers and menus. One shared stack and one capture-phase
// `keydown` listener on window decide who gets Esc: only the top layer, and the key then stops there, so it reaches
// neither the layers below, nor document listeners, nor the terminal (xterm) under them. A control that uses Esc itself
// while it has something to undo (a search field with text) carries `data-ui-own-escape` and keeps the key.
// A capture-phase `pointerdown` listener on window, installed before any layer's own outside-press listener, notes which
// layer was on top when a press started: closing a popover on that press must not make the dialog under it the top layer
// for the `mousedown` of the same press (React commits the popover's close in a microtask between the two events).
// Popovers and select lists opened inside a dialog render into its panel (`usePortalHost`), so they paint above it and
// stay inside the aria-modal element.
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type RefObject } from 'react';

interface Layer {
  /** Open order: a layer opened later (or rendered inside another in the same commit) sits above. */
  order: number;
  onEscape(): void;
  /** Whether Esc pressed in this element may close the layer (every one when absent). */
  takesEscape?(target: EventTarget | null): boolean;
  /** A dialog: the window behind it takes no input. */
  modal?: boolean;
}

const layers = new Set<Layer>();
const watchers = new Set<() => void>();
const changed = (): void => { for (const watcher of [...watchers]) watcher(); };
let nextOrder = 0;
let installed = false;
/** The press in progress: where the last `pointerdown` landed and which layer was on top at that moment. */
let press: { target: EventTarget | null; top: Layer | null } | null = null;

/** Whether a dialog is open: the shortcuts of the app and the focus of the terminals stay out of its way. */
export function hasModalLayer(): boolean {
  for (const layer of layers) if (layer.modal) return true;
  return false;
}

const watch = (watcher: () => void): (() => void) => { watchers.add(watcher); return () => { watchers.delete(watcher); }; };
/** Whether anything floats over the window: a small one makes room for it. */
export const useHasLayer = (): boolean => useSyncExternalStore(watch, () => layers.size > 0);

/** Closes the popovers, menus and lists that are open: a page comes over the window they belong to. Those of an open dialog stay with it. */
export function closeFloating(): void {
  if (!hasModalLayer()) for (const layer of [...layers]) layer.onEscape();
}

/**
 * Whether an editor that appears may take the keyboard: not from a dialog it is not part of. An agent can open a file or a
 * query while the user types in a form, and the rest of the typing would go there.
 */
export function mayTakeFocus(el: Element | null): boolean {
  return !hasModalLayer() || !!el?.closest('[aria-modal="true"]');
}

/** The layer opened last (of those `among` takes). */
function topLayer(among: (layer: Layer) => boolean = () => true): Layer | null {
  let top: Layer | null = null;
  for (const layer of layers) if (among(layer) && (!top || layer.order > top.order)) top = layer;
  return top;
}

function onKeyDown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || e.isComposing || layers.size === 0) return;
  if (e.target instanceof Element && e.target.closest('[data-ui-own-escape]')) return;
  const top = topLayer((layer) => layer.takesEscape?.(e.target) !== false);
  if (!top) return;
  e.preventDefault();
  e.stopPropagation();
  // Also the other window listeners added after this one (the 1.2.8 overlays register their own capture listener).
  e.stopImmediatePropagation();
  top.onEscape();
}

function onPointerDown(e: PointerEvent): void {
  press = { target: e.target, top: topLayer() };
}

function install(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('keydown', onKeyDown, true);
  // Added before the first layer's own outside-press listener (those are added in effects after this layout effect).
  window.addEventListener('pointerdown', onPointerDown, true);
}

export interface LayerHandle {
  /** Whether this layer is the top one right now. */
  isTop(): boolean;
  /**
   * Whether this layer was the top one when the press that `target` belongs to started (its `pointerdown`), so a press that
   * closed a popover above it on `pointerdown` does not close this layer too on `mousedown`. Without a recorded press on
   * `target`, the same as `isTop()`.
   */
  wasTopAtPress(target: EventTarget | null): boolean;
}

/**
 * Registers an overlay layer while `open`: Esc anywhere in the window then calls `onEscape` of the top layer only (a layer
 * that should not close on Esc passes a no-op, and still keeps Esc from the layers under it). `isTop()` tells whether this
 * layer is the top one right now. `takesEscape`: which keys count, for a layer that shows up on its own while the user
 * types elsewhere; the others go on to the layer under it, or to the element with the focus. `modal`: see hasModalLayer.
 */
export function useLayer(open: boolean, onEscape: () => void, takesEscape?: (target: EventTarget | null) => boolean, modal = false): LayerHandle {
  const callback = useRef(onEscape);
  callback.current = onEscape;
  const takes = useRef(takesEscape);
  takes.current = takesEscape;
  // The order is taken while rendering, which runs parents before children: a layer rendered inside another one that opens
  // in the same commit still sits above it, although its effects run first.
  const order = useRef(0);
  if (!open) order.current = 0;
  else if (order.current === 0) order.current = ++nextOrder;
  const layer = useRef<Layer | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    install();
    const entry: Layer = { order: order.current || ++nextOrder, onEscape: () => callback.current(), takesEscape: (target) => takes.current?.(target) !== false, modal };
    layers.add(entry);
    changed();
    layer.current = entry;
    return () => {
      layers.delete(entry);
      changed();
      if (layer.current === entry) layer.current = null;
    };
  }, [open, modal]);
  return useMemo(() => {
    const isTop = () => layer.current !== null && topLayer() === layer.current;
    return {
      isTop,
      wasTopAtPress: (target: EventTarget | null) => press && press.target === target ? layer.current !== null && press.top === layer.current : isTop(),
    };
  }, []);
}

/**
 * Where a portalled overlay renders. `undefined` outside a dialog (the overlay goes to `document.body`); inside a dialog the
 * provider gives its panel, or `null` for the one render before the panel is in the DOM (the overlay then waits).
 */
export const PortalHost = createContext<HTMLElement | null | undefined>(undefined);

/** The element a popover, select list or menu portals into: the enclosing dialog's panel, else `document.body`. */
export function usePortalHost(): HTMLElement | null {
  const host = useContext(PortalHost);
  return host === undefined ? (typeof document === 'undefined' ? null : document.body) : host;
}

const FOCUSABLE = [
  'a[href]', 'area[href]', 'button:not(:disabled)', 'input:not(:disabled):not([type="hidden"])', 'select:not(:disabled)',
  'textarea:not(:disabled)', 'iframe', '[contenteditable=""]', '[contenteditable="true"]', '[tabindex]:not([tabindex="-1"])',
].join(', ');

/** The elements Tab stops at inside `root`, in document order. */
export function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.getAttribute('tabindex') !== '-1' && !el.closest('[hidden], [inert], [aria-hidden="true"]'));
}

/**
 * Keeps keyboard focus inside `ref` while `active`: on open it moves in (to `initialFocus`, else the first focusable that is
 * not marked `data-ui-focus-skip`, else the first focusable, else the container; focus an `autoFocus` child already took
 * stays), Tab and Shift+Tab wrap at the ends, and on close focus goes back to the element that had it before.
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean, initialFocus?: RefObject<HTMLElement | null>): void {
  // The opener is read while rendering the open, before the commit: an `autoFocus` child takes focus during the commit,
  // before this effect runs, so `document.activeElement` in the effect would already be inside the layer.
  const openedFrom = useRef<HTMLElement | null | undefined>(undefined);
  if (!active) openedFrom.current = undefined;
  else if (openedFrom.current === undefined) openedFrom.current = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null;
  useEffect(() => {
    const root = ref.current;
    if (!active || !root) return;
    const opener = openedFrom.current ?? null;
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
