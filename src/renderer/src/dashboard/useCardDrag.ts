// Resizing and moving the cards of the Dashboard by hand. The dragged card follows the pointer in pixels while its slot snaps to
// whole columns and rows; the others glide out of the way. Nothing is stored before the card has settled in its slot. The DOM
// keeps its order during a drag (the slots move by the CSS `order`): moving the node would lose the pointer capture.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { CARD_SPAN_MAX, cardSpan, type Card, type CardSpan, type UserChange } from '../../../shared/dashboard';
import { cardAt, fitSpan, gridSteps, heldSize, keptCols, placedAt, shownCols, snapSpan, type Box, type GridSteps, type Point } from './cardGrid';
import { userChange } from './dashboardStore';

/** How long the cards glide; no other card changes its place meanwhile. */
export const GLIDE_MS = 160;
const EASING = 'cubic-bezier(.2,.8,.2,1)';
/** Pointer travel before a press on the head becomes a drag. */
const THRESHOLD_PX = 4;
/** This close to the edge of the page a drag scrolls it, by up to so much a frame. */
const EDGE_PX = 48;
const SCROLL_PX = 14;

/** What the grid shows instead of the stored cards while the user changes them. */
export type Preview = { order?: readonly string[]; span?: CardSpan & { id: string } };

type Gesture = {
  kind: 'size' | 'move';
  id: string;
  slot: HTMLElement;
  card: HTMLElement;
  pointerId: number;
  /** The place of the card when it was grabbed, and the point of the grid it was grabbed at. */
  box: Box;
  grab: Point;
  pressedY: number;
  /** The pointer now, in the window. */
  at: Point;
  isDragging: boolean;
  span: CardSpan;
  order: readonly string[];
  /** The card the dragged one took the place of: only again after the pointer has left it. */
  taken: string | null;
  frame: number;
  stop: () => void;
};

const reducedMotion = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
const slotsOf = (grid: HTMLElement): HTMLElement[] => [...grid.querySelectorAll<HTMLElement>(':scope > [data-card]')];
/** The place of a slot without the glide it may be in. */
const boxOf = (slot: HTMLElement): Box => ({ left: slot.offsetLeft, top: slot.offsetTop, width: slot.offsetWidth, height: slot.offsetHeight });

function stepsOf(grid: HTMLElement): GridSteps {
  const tracks = getComputedStyle(grid).gridTemplateColumns.split(' ').filter((track) => track.endsWith('px')).length;
  return gridSteps(grid.clientWidth, tracks || CARD_SPAN_MAX);
}

function pointIn(grid: HTMLElement, at: Point): Point {
  const box = grid.getBoundingClientRect();
  return { x: at.x - box.left, y: at.y - box.top };
}

/**
 * Scrolls the page while the pointer is near its upper or lower edge; whether it moved. `from`: where the pointer was pressed. The
 * corner of the last card is near the edge already, and pulling it sideways must not make it higher.
 */
function scrollNearEdge(grid: HTMLElement, at: Point, from: number): boolean {
  let page = grid.parentElement;
  while (page && !(page.scrollHeight > page.clientHeight && /auto|scroll/.test(getComputedStyle(page).overflowY))) page = page.parentElement;
  if (!page) return false;
  const box = page.getBoundingClientRect();
  const past = Math.min(0, at.y - Math.min(box.top + EDGE_PX, from)) + Math.max(0, at.y - Math.max(box.bottom - EDGE_PX, from));
  if (!past) return false;
  const before = page.scrollTop;
  page.scrollTop += Math.sign(past) * Math.ceil(Math.min(1, Math.abs(past) / EDGE_PX) * SCROLL_PX);
  return page.scrollTop !== before;
}

export interface CardDrag {
  grid: RefObject<HTMLUListElement | null>;
  preview: Preview | null;
  /** The card under the hand of the user, until it has settled. */
  held: { id: string; kind: 'size' | 'move' } | null;
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
}

/** `say` hears every new size, for screen readers. */
export function useCardDrag(cards: readonly Card[], readOnly: boolean, say: (span: CardSpan) => void): CardDrag {
  const grid = useRef<HTMLUListElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [held, setHeld] = useState<CardDrag['held']>(null);
  const latest = useRef({ cards, readOnly, say, preview });
  latest.current = { cards, readOnly, say, preview };
  const gesture = useRef<Gesture | null>(null);
  /** The change of a card on its way to its slot. */
  const settling = useRef<{ timer: number; store: () => void } | null>(null);
  /** The changes that are being stored: one after another, and the preview stays until the last one is in. */
  const stored = useRef({ waiting: 0, last: Promise.resolve() });
  /** Where every slot was after the last render, and until when the slots glide. */
  const places = useRef<{ width: number; at: Map<string, Box> } | null>(null);
  const glidesUntil = useRef(0);

  const show = (next: Preview | null) => {
    latest.current.preview = next;
    setPreview(next);
  };

  const store = (change: UserChange) => {
    const queue = stored.current;
    queue.waiting += 1;
    queue.last = queue.last.then(() => userChange(change)).then(() => {
      queue.waiting -= 1;
      if (queue.waiting === 0 && !gesture.current && !settling.current) show(null);
    });
  };

  /** Puts the dragged card under the pointer, whatever its slot does. */
  const follow = () => {
    const g = gesture.current;
    if (!g?.isDragging || !grid.current) return;
    const at = pointIn(grid.current, g.at);
    const moved = { x: at.x - g.grab.x, y: at.y - g.grab.y };
    let left = g.box.left - g.slot.offsetLeft;
    let top = g.box.top - g.slot.offsetTop;
    let { width, height } = g.box;
    if (g.kind === 'move') {
      left += moved.x;
      top += moved.y;
    } else {
      const steps = stepsOf(grid.current);
      const span = { cols: shownCols(g.span.cols, steps.columns), rows: g.span.rows };
      ({ width, height } = heldSize(width + moved.x, height + moved.y, span, roomOf(g, steps), steps));
    }
    Object.assign(g.card.style, { width: `${width}px`, height: `${height}px`, transform: `translate(${left}px, ${top}px)` });
  };

  /** Lets the slot take the size or the place the card is at now; whether it changed. */
  const snap = (): boolean => {
    const g = gesture.current;
    if (!g || !grid.current) return false;
    const at = pointIn(grid.current, g.at);
    if (g.kind === 'size') {
      const card = latest.current.cards.find(({ id }) => id === g.id);
      if (!card) return false;
      const steps = stepsOf(grid.current);
      const asked = snapSpan(g.box.width + at.x - g.grab.x, g.box.height + at.y - g.grab.y, roomOf(g, steps), steps);
      const next = fitSpan(card.body, { cols: keptCols(asked.cols, cardSpan(card).cols, steps.columns), rows: asked.rows }, g.span);
      if (next.cols === g.span.cols && next.rows === g.span.rows) return false;
      g.span = next;
      show({ span: { id: g.id, ...next } });
      return true;
    }
    const over = cardAt(g.order, new Map(slotsOf(grid.current).map((slot) => [slot.dataset.card!, boxOf(slot)])), at);
    if (over !== g.taken) g.taken = null;
    if (!over || over === g.id || over === g.taken) return false;
    const next = placedAt(g.order, g.id, over);
    if (next.every((id, i) => id === g.order[i])) return false;
    g.order = next;
    g.taken = over;
    show({ order: next });
    return true;
  };

  const frame = () => {
    const g = gesture.current;
    if (!g || !grid.current) return;
    g.frame = 0;
    const scrolled = scrollNearEdge(grid.current, g.at, g.pressedY);
    follow();
    const glides = performance.now() < glidesUntil.current;
    // Once more after a change: the pointer may be over another card now.
    const again = glides || snap();
    if (scrolled || again) g.frame = requestAnimationFrame(frame);
  };

  /** Ends a drag: the card glides from where it is into its slot, and then its change is stored. */
  const finish = (keep: boolean) => {
    const g = gesture.current;
    if (!g) return;
    g.stop();
    if (!g.isDragging) {
      gesture.current = null;
      return;
    }
    // The size or place under the pointer right now, also when the others still glide.
    flushSync(() => { if (keep) snap(); else show(null); });
    follow();
    const { width, height, transform } = g.card.style;
    Object.assign(g.card.style, { width: '', height: '', transform: '' });
    gesture.current = null;
    let glide = 0;
    if (g.card.animate && !reducedMotion()) {
      glide = GLIDE_MS;
      const slot = boxOf(g.slot);
      g.card.animate([{ width, height, transform }, { width: `${slot.width}px`, height: `${slot.height}px`, transform: 'translate(0px, 0px)' }], { duration: glide, easing: EASING });
    }
    const change = keep ? changeOf(g, latest.current.cards) : null;
    const settle = () => {
      settling.current = null;
      setHeld(null);
      if (change) store(change);
      else if (stored.current.waiting === 0) show(null);
    };
    settling.current = { timer: window.setTimeout(settle, glide), store: () => { if (change) void userChange(change); } };
  };

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    const target = e.target as Element;
    const slot = target.closest<HTMLElement>('[data-card]');
    const card = slot?.querySelector<HTMLElement>('.dash-card');
    if (e.button !== 0 || e.isPrimary === false || !slot || !card || !grid.current || latest.current.readOnly) return;
    if (gesture.current || settling.current || stored.current.waiting > 0) return;
    const grip = target.closest<HTMLElement>('.dash-grip');
    const head = target.closest('button, a, input') ? null : target.closest<HTMLElement>('.dash-card > .ui-card__header');
    const handle = grip ?? head;
    const id = slot.dataset.card!;
    const stands = latest.current.cards.find((one) => one.id === id);
    if (!handle || !stands) return;

    const pointerId = e.pointerId;
    const at = { x: e.clientX, y: e.clientY };
    const onMove = (ev: PointerEvent) => {
      const g = gesture.current;
      if (!g || ev.pointerId !== pointerId) return;
      // A release that never came must not leave the card at the pointer.
      if (ev.buttons === 0) return finish(false);
      g.at = { x: ev.clientX, y: ev.clientY };
      if (!g.isDragging) {
        if (Math.hypot(ev.clientX - at.x, ev.clientY - at.y) < THRESHOLD_PX) return;
        g.isDragging = true;
        try { handle.setPointerCapture(pointerId); } catch { /* the pointer is gone already */ }
        setHeld({ id, kind: g.kind });
      }
      if (!g.frame) g.frame = requestAnimationFrame(frame);
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (gesture.current) gesture.current.at = { x: ev.clientX, y: ev.clientY };
      finish(true);
    };
    const onCancel = () => finish(false);
    /** The wheel moves the page under a pointer that stands still. */
    const onScroll = () => {
      const g = gesture.current;
      if (g?.isDragging && !g.frame) g.frame = requestAnimationFrame(frame);
    };
    const onEscape = (ev: globalThis.KeyboardEvent) => {
      if (ev.key !== 'Escape' || !gesture.current?.isDragging) return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };
    const stop = () => {
      if (gesture.current?.frame) cancelAnimationFrame(gesture.current.frame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onCancel);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('keydown', onEscape, true);
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onCancel);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('keydown', onEscape, true);
    gesture.current = {
      kind: grip ? 'size' : 'move', id, slot, card, pointerId, box: boxOf(slot), grab: pointIn(grid.current, at), pressedY: at.y, at, isDragging: false,
      span: cardSpan(stands), order: latest.current.cards.map((one) => one.id), taken: null, frame: 0, stop,
    };
  }, []);

  const onKeyDown = useCallback((e: KeyboardEvent<HTMLElement>) => {
    const slot = (e.target as Element).closest('.dash-grip')?.closest<HTMLElement>('[data-card]');
    const step = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key];
    const { cards: known, readOnly: locked, preview: seen } = latest.current;
    const card = known.find(({ id }) => id === slot?.dataset.card);
    if (!slot || !step || !card || !grid.current || locked || e.ctrlKey || e.metaKey || e.altKey) return;
    // Also at the smallest and the largest size: the page must not scroll instead.
    e.preventDefault();
    e.stopPropagation();
    if (gesture.current || settling.current) return;
    const now = seen?.span?.id === card.id ? { cols: seen.span.cols, rows: seen.span.rows } : cardSpan(card);
    const { columns } = stepsOf(grid.current);
    const cols = Math.max(1, Math.min(columns, shownCols(now.cols, columns) + step[0]));
    const rows = Math.max(1, Math.min(CARD_SPAN_MAX, now.rows + step[1]));
    const next = fitSpan(card.body, { cols: keptCols(cols, now.cols, columns), rows }, now);
    if (next.cols === now.cols && next.rows === now.rows) return;
    flushSync(() => show({ span: { id: card.id, ...next } }));
    // A wider card may have gone to the next row.
    slot.scrollIntoView?.({ block: 'nearest' });
    latest.current.say(next);
    store({ kind: 'resize', id: card.id, ...next });
  }, []);

  // Whatever changed the grid (the hand of the user, a menu, an agent): the slots glide from where they were.
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const before = places.current;
    const now = { width: el.clientWidth, at: new Map(slotsOf(el).map((slot) => [slot.dataset.card!, boxOf(slot)])) };
    places.current = now;
    // Of another width everything is elsewhere, and nobody moved it.
    if (before && before.width === now.width && !reducedMotion()) {
      const origin = el.getBoundingClientRect();
      for (const slot of slotsOf(el)) {
        const id = slot.dataset.card!;
        const [from, to] = [before.at.get(id), now.at.get(id)!];
        if (!from || id === gesture.current?.id || !slot.animate || (from.left === to.left && from.top === to.top)) continue;
        // A slot that still glides goes on from where it is seen.
        const seen = slot.getBoundingClientRect();
        const x = from.left - to.left + (seen.left - origin.left - to.left);
        const y = from.top - to.top + (seen.top - origin.top - to.top);
        slot.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }], { duration: GLIDE_MS, easing: EASING });
        glidesUntil.current = performance.now() + GLIDE_MS;
      }
    }
    follow();
  });

  // The card was removed under the hand, or nothing can be changed any more.
  useEffect(() => {
    const g = gesture.current;
    if (!g || (!readOnly && cards.some(({ id }) => id === g.id))) return;
    g.stop();
    gesture.current = null;
    Object.assign(g.card.style, { width: '', height: '', transform: '' });
    setHeld(null);
    show(null);
  }, [cards, readOnly]);

  useEffect(() => () => {
    gesture.current?.stop();
    gesture.current = null;
    if (settling.current) {
      window.clearTimeout(settling.current.timer);
      settling.current.store();
      settling.current = null;
    }
  }, []);

  return { grid, preview, held, onPointerDown, onKeyDown };
}

/** How many columns there are from the left edge of the card. */
function roomOf(g: Gesture, steps: GridSteps): number {
  return Math.max(1, steps.columns - Math.round(g.box.left / steps.x));
}

/** What a finished drag changed; null when the card is as it was. */
function changeOf(g: Gesture, cards: readonly Card[]): UserChange | null {
  const from = cards.findIndex(({ id }) => id === g.id);
  if (from < 0) return null;
  if (g.kind === 'size') {
    const { cols, rows } = cardSpan(cards[from]);
    return g.span.cols === cols && g.span.rows === rows ? null : { kind: 'resize', id: g.id, ...g.span };
  }
  // Agents may have added or removed cards meanwhile.
  const position = g.order.filter((id) => cards.some((card) => card.id === id)).indexOf(g.id);
  return position === from ? null : { kind: 'move', id: g.id, position };
}
