/**
 * The canvas of a flow: its nodes with their lines on a dotted ground. What moves (the camera, a dragged node, nodes that make
 * room) moves past React: a frame writes the transform of one element, or of the few that go somewhere.
 */
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type Ref } from 'react';
import type { StepPath } from '../../../../shared/workflows';
import { useI18n } from '../../i18n';
import { useReducedMotion } from '../../reducedMotion';
import { Button, IconButton } from '../../ui';
import { nextPlace, pathOf } from '../workflowForm';
import { dotStep, firstLook, fit, keepMiddle, keepNear, nextZoom, panBy, reveal, toWorld, wheelPixels, wheelUse, wheelZoom, within, zoomAt, type Camera, type View, type WheelUse } from './camera';
import { CameraDriver } from './cameraDriver';
import { edgeNear, neighbour, placeAt, type Arrow, type Tree } from './flowEdit';
import { between, drawingOf, edgeLine, flowLayout, HEAD_H, sameDrawing, type Drawing, type FlowEdge, type FlowLayout, type FlowNodePlace, type Point } from './flowLayout';
import { FlowTools } from './FlowTools';
import { hasPassed, type StepState } from './runOnFlow';
import './flow.css';

/** What stands over the lower edge, and a little air at the others. */
const ROOM = { top: 56, right: 32, bottom: 80, left: 32 };
/** A form is never opened smaller than this. */
const READABLE = 0.9;
/** The hand has to move so far before a press is a drag. */
const SLOP = 4;
/** Near an edge of the canvas a drag moves the view, at most so many pixels in a frame. */
const EDGE = 48;
const EDGE_SPEED = 14;
/** How long nodes take to their new places. */
const MOVE_MS = 200;
/** The ground reaches so far over the edges, so that it can move by one step of its dots. */
const GROUND = 48;
/** Turns of a wheel that follow each other so closely are one movement of the hand. */
const GESTURE_MS = 180;

export interface CanvasHandle {
  /** The keyboard goes to a node, or into its open form. */
  focus: (id: string) => void;
  /** `isRead`: near enough to read its form. */
  show: (id: string, isRead: boolean) => void;
}

interface Props {
  tree: Tree;
  layout: FlowLayout;
  states: ReadonlyMap<string, StepState>;
  /** The node that arrows and Tab start from. */
  currentId: string;
  openId: string | null;
  renderNode: (node: FlowNodePlace, isCurrent: boolean) => ReactNode;
  onCurrent: (id: string) => void;
  onClose: () => void;
  onMove: (from: StepPath, to: StepPath) => void;
  onPlace: (tree: Tree) => void;
  onRemove: (id: string) => void;
  onAdd: (button: HTMLElement, path: StepPath | null) => void;
  onTidy?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  /** Something over the tools: the ready flows. */
  children?: ReactNode;
  ref?: Ref<CanvasHandle>;
}

type Gesture =
  | { kind: 'pan'; pointer: number; at: Point; isMoved: boolean }
  | { kind: 'node'; pointer: number; at: Point; isMoved: boolean; id: string; path: StepPath | null; from: Point; /** From the corner of the node to the hand, in the world. */ grab: Point; edge: FlowEdge | null };

/** What the hand uses itself, so that it starts no drag. */
const CONTROL = 'button:not(.flow-node__main), input, textarea, select, label, a, .flow-node__form';

const samePoint = (a: Point | undefined, b: Point): boolean => a !== undefined && a.x === b.x && a.y === b.y;

/** The elements that a frame moves, by what they show. */
function partsOf(world: HTMLElement): { nodes: Map<string, HTMLElement>; lines: Map<string, SVGPathElement>; pluses: Map<string, HTMLElement> } {
  const all = <T extends Element>(selector: string, name: string) => new Map([...world.querySelectorAll<T>(selector)].map((el) => [el.getAttribute(name) ?? '', el]));
  return { nodes: all<HTMLElement>('[data-flow-node]', 'data-flow-node'), lines: all<SVGPathElement>('[data-line]', 'data-line'), pluses: all<HTMLElement>('[data-plus]', 'data-plus') };
}

export function FlowCanvas({ tree, layout, states, currentId, openId, renderNode, onCurrent, onClose, onMove, onPlace, onRemove, onAdd, onTidy, onUndo, onRedo, children, ref }: Props) {
  const { tr } = useI18n();
  const isCalm = useReducedMotion();
  const view = useRef<HTMLDivElement>(null);
  const ground = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  /** Lies over everything while something is held: its cursor changes no style of the nodes. */
  const hand = useRef<HTMLDivElement>(null);
  const zoomText = useRef<HTMLSpanElement>(null);
  const dots = useRef(0);
  const parts = useRef<ReturnType<typeof partsOf> | null>(null);
  const gesture = useRef<Gesture | null>(null);
  /** What the frames read. */
  const now = useRef({ tree, layout, openId, isCalm });
  now.current = { tree, layout, openId, isCalm };

  // ---- the camera ----

  /** Nobody has moved the view yet: with another size of the canvas the first look is made anew. */
  const isUntouched = useRef(true);
  const driver = useMemo(() => new CameraDriver(({ x, y, zoom }, isMoving) => {
    if (!world.current || !ground.current) return;
    world.current.style.willChange = isMoving ? 'transform' : '';
    world.current.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
    const step = dotStep(zoom);
    if (step !== dots.current) {
      dots.current = step;
      ground.current.style.backgroundSize = `${step}px ${step}px`;
    }
    ground.current.style.transform = `translate(${within(x + GROUND, step)}px, ${within(y + GROUND, step)}px)`;
    const percent = `${Math.round(zoom * 100)}%`;
    if (zoomText.current && zoomText.current.textContent !== percent) zoomText.current.textContent = percent;
  }), []);
  useEffect(() => () => driver.stop(), [driver]);

  /** Without a size (not laid out yet) as large as a usual window. */
  const sizeOf = (): View => ({ w: view.current?.clientWidth || 1000, h: view.current?.clientHeight || 600 });
  const goTo = useCallback((camera: Camera, isSoft = true): void => {
    isUntouched.current = false;
    const near = keepNear(camera, now.current.layout.bounds, sizeOf());
    if (isSoft && !now.current.isCalm) driver.glideTo(near);
    else driver.jump(near);
  }, [driver]);
  const middle = (): Point => { const { w, h } = sizeOf(); return { x: w / 2, y: h / 2 }; };
  const zoomTo = (zoom: number): void => goTo(zoomAt(driver.goal, middle(), zoom));

  const showNode = useCallback((id: string, isOpen = false): void => {
    const node = now.current.layout.nodes.find((one) => one.id === id);
    if (!node) return;
    // An open one is as high as its form.
    const card = parts.current?.nodes.get(id)?.querySelector<HTMLElement>('.flow-node__card')?.offsetHeight;
    goTo(reveal(driver.goal, { x: node.x, y: node.y - HEAD_H, w: node.w, h: HEAD_H + (card || node.h) }, sizeOf(), ROOM, isOpen ? READABLE : 0));
  }, [driver, goTo]);

  // The first look, also when the canvas gets its size later.
  useLayoutEffect(() => {
    const el = view.current;
    if (!el) return undefined;
    let size: View | null = null;
    const look = (): void => {
      const { layout: all } = now.current;
      const before = size;
      size = el.clientWidth > 0 ? sizeOf() : null;
      const isKept = before !== null && size !== null && !isUntouched.current;
      if (isKept) goTo(keepMiddle(driver.goal, before, size!), false);
      else driver.jump(firstLook(all.bounds, all.nodes[0], sizeOf(), ROOM));
      // The one the user works in stays in sight.
      if (size && now.current.openId !== null) { showNode(now.current.openId, true); driver.jump(driver.goal); }
      isUntouched.current = !isKept;
    };
    look();
    const resized = new ResizeObserver(() => { if (el.clientWidth > 0) look(); });
    resized.observe(el);
    return () => resized.disconnect();
  }, [driver, goTo, showNode]);

  // Not passive, or the page would zoom and scroll with it.
  useEffect(() => {
    const el = view.current;
    if (!el) return undefined;
    let use: WheelUse = 'pan';
    let last = -Infinity;
    const onWheel = (e: WheelEvent): void => {
      const text = (e.target as Element).closest('textarea');
      if (text && !e.ctrlKey && !e.metaKey && text.scrollHeight > text.clientHeight + 1) return;
      e.preventDefault();
      const turn = { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, wheelDeltaY: (e as { wheelDeltaY?: number }).wheelDeltaY };
      // What a movement of the hand began as, it stays: a slow end of a swipe is no turn of a mouse.
      if (e.ctrlKey || e.metaKey || e.timeStamp - last > GESTURE_MS) use = wheelUse(turn);
      last = e.timeStamp;
      const box = el.getBoundingClientRect();
      if (use === 'pan') {
        const { x, y } = wheelPixels(turn);
        goTo(panBy(driver.goal, -x, -y), false);
        return;
      }
      const by = wheelZoom(turn);
      // The fingers are on a pad: it follows them. A wheel goes in steps, so the way between two is drawn.
      goTo(zoomAt(driver.goal, { x: e.clientX - box.left, y: e.clientY - box.top }, driver.goal.zoom * by), Math.abs(turn.deltaY) >= 40);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [driver, goTo]);

  // ---- where everything lies ----

  const drawn = useRef<Drawing | null>(null);
  const moving = useRef(0);
  const paint = useCallback((next: Drawing): void => {
    const before = drawn.current;
    drawn.current = next;
    if (!parts.current) return;
    const { nodes, lines, pluses } = parts.current;
    for (const [id, at] of next.nodes) {
      const el = nodes.get(id);
      if (el && (!el.style.transform || !samePoint(before?.nodes.get(id), at))) el.style.transform = `translate(${at.x}px, ${at.y}px)`;
    }
    for (const [id, edge] of next.edges) {
      const line = lines.get(id);
      if (line && (before?.edges.get(id) !== edge || !line.hasAttribute('d'))) line.setAttribute('d', edgeLine(edge));
      const plus = pluses.get(id);
      if (plus && (!plus.style.transform || !samePoint(before?.edges.get(id)?.at, edge.at))) plus.style.transform = `translate(${edge.at.x}px, ${edge.at.y}px)`;
    }
  }, []);
  // After every drawing of React, before the screen shows it: what is new gets its place, and what goes elsewhere its way there.
  const target = useRef<FlowLayout | null>(null);
  useLayoutEffect(() => {
    if (world.current) parts.current = partsOf(world.current);
    if (gesture.current?.kind === 'node' && gesture.current.isMoved) return;
    if (target.current === layout) { if (drawn.current) paint(drawn.current); return; }
    const from = drawn.current;
    target.current = layout;
    cancelAnimationFrame(moving.current);
    const to = drawingOf(layout);
    if (!from || isCalm) { paint(to); return; }
    if (sameDrawing(from, to)) { paint(from); return; }
    let start = -1;
    const step = (at: number): void => {
      if (start < 0) start = at;
      const part = Math.min(1, (at - start) / MOVE_MS);
      paint(part === 1 ? to : between(from, to, 1 - (1 - part) ** 3));
      if (part < 1) moving.current = requestAnimationFrame(step);
    };
    // What is new has to stand in its place at once.
    paint(between(from, to, 0));
    moving.current = requestAnimationFrame(step);
  });
  useEffect(() => () => cancelAnimationFrame(moving.current), []);

  // ---- the hand ----

  const pointer = useRef<Point>({ x: 0, y: 0 });
  const dragging = useRef(0);
  /** A press that became a drag opens nothing. */
  const isDragged = useRef(false);

  /** The node under the hand, with its lines, and the line it would go to. */
  const dragNode = (held: Extract<Gesture, { kind: 'node' }>): void => {
    const place = toWorld(driver.now, pointer.current);
    const to = { x: place.x - held.grab.x, y: place.y - held.grab.y };
    const { tree: whole } = now.current;
    const lying = flowLayout(whole.steps, placeAt(whole, held.id, held.from, to, 1).layout);
    cancelAnimationFrame(moving.current);
    paint(drawingOf(lying));
    const edge = held.path ? edgeNear(now.current.layout.edges, held.path, place, Math.max(56, 32 / driver.now.zoom)) : null;
    if (edge?.id === held.edge?.id) return;
    if (held.edge) parts.current?.pluses.get(held.edge.id)?.removeAttribute('data-drop');
    if (edge) parts.current?.pluses.get(edge.id)?.setAttribute('data-drop', '');
    held.edge = edge;
  };

  /** While a node is held near the edge of the canvas, the view goes on under it. */
  const goAlong = (): void => {
    const held = gesture.current;
    if (held?.kind !== 'node' || !held.isMoved) return;
    const { w, h } = sizeOf();
    const pull = (at: number, size: number): number => {
      const over = at < EDGE ? EDGE - at : at > size - EDGE ? size - EDGE - at : 0;
      return Math.max(-1, Math.min(1, over / EDGE)) * EDGE_SPEED;
    };
    const [x, y] = [pull(pointer.current.x, w), pull(pointer.current.y, h)];
    if (x !== 0 || y !== 0) {
      driver.jump(panBy(driver.now, x, y));
      dragNode(held);
    }
    dragging.current = requestAnimationFrame(goAlong);
  };

  const at = (e: ReactPointerEvent): Point => {
    const box = view.current!.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const el = e.target as HTMLElement;
    // What a node opens (a list, a menu) lies in another place of the page.
    if (gesture.current || !view.current?.contains(el)) return;
    isDragged.current = false;
    pointer.current = at(e);
    const press = { pointer: e.pointerId, at: pointer.current, isMoved: false };
    if (e.button === 1) {
      e.preventDefault();
      gesture.current = { kind: 'pan', ...press };
      return;
    }
    if (e.button !== 0 || el.closest(CONTROL)) return;
    const id = el.closest<HTMLElement>('[data-flow-node]')?.dataset.flowNode;
    const node = id === undefined ? undefined : now.current.layout.nodes.find((one) => one.id === id);
    const place = toWorld(driver.now, pointer.current);
    gesture.current = node
      ? { kind: 'node', ...press, id: node.id, path: node.path, from: { x: node.x, y: node.y }, grab: { x: place.x - node.x, y: place.y - node.y }, edge: null }
      : { kind: 'pan', ...press };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const held = gesture.current;
    if (!held || e.pointerId !== held.pointer) return;
    const before = pointer.current;
    pointer.current = at(e);
    if (!held.isMoved) {
      if (Math.hypot(pointer.current.x - held.at.x, pointer.current.y - held.at.y) < SLOP) return;
      held.isMoved = true;
      isDragged.current = true;
      hand.current?.setAttribute('data-drag', held.kind);
      hand.current?.setPointerCapture?.(e.pointerId);
      if (held.kind === 'node') {
        parts.current?.nodes.get(held.id)?.setAttribute('data-dragged', '');
        dragging.current = requestAnimationFrame(goAlong);
      }
    }
    if (held.kind === 'pan') goTo(panBy(driver.goal, pointer.current.x - before.x, pointer.current.y - before.y), false);
    else dragNode(held);
  };
  /** `isKept`: the node stays where the hand let it go. */
  const letGo = (isKept: boolean): void => {
    const held = gesture.current;
    gesture.current = null;
    cancelAnimationFrame(dragging.current);
    hand.current?.removeAttribute('data-drag');
    if (!held) return;
    if (held.kind === 'pan') {
      // A press on the ground, not a pull.
      if (!held.isMoved && isKept) onClose();
      return;
    }
    parts.current?.nodes.get(held.id)?.removeAttribute('data-dragged');
    if (held.edge) parts.current?.pluses.get(held.edge.id)?.removeAttribute('data-drop');
    if (!held.isMoved) return;
    // The next drawing leads from here to where it goes.
    target.current = null;
    if (!isKept) { paint(drawingOf(now.current.layout)); return; }
    onCurrent(held.id);
    if (held.edge && held.path) { onMove(held.path, held.edge.path); return; }
    const place = toWorld(driver.now, pointer.current);
    onPlace(placeAt(now.current.tree, held.id, held.from, { x: place.x - held.grab.x, y: place.y - held.grab.y }));
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>): void => { if (e.pointerId === gesture.current?.pointer) letGo(true); };

  // ---- the keyboard ----

  const focusNode = useCallback((id: string): void => {
    const node = parts.current?.nodes.get(id);
    const form = node?.querySelector<HTMLElement>('.flow-node__form');
    const field = form && (form.querySelector<HTMLElement>('[aria-invalid="true"]') ?? form.querySelector<HTMLElement>('textarea, input:not([type="checkbox"])') ?? form.querySelector<HTMLElement>('button'));
    (field ?? node?.querySelector<HTMLElement>('.flow-node__main'))?.focus({ preventScroll: true });
  }, []);
  useImperativeHandle(ref, () => ({
    focus: (id) => { focusNode(id); showNode(id, now.current.openId === id); },
    show: showNode,
  }), [focusNode, showNode]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const el = e.target as HTMLElement;
    if (!view.current?.contains(el) || e.defaultPrevented) return;
    if (e.key === 'Escape') {
      if (gesture.current?.isMoved) letGo(false);
      else if (openId !== null && el.closest('.flow-node__form')) onClose();
      else return;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (el.closest('input, textarea, select, .flow-node__form') || e.ctrlKey || e.metaKey) return;
    const done = (): void => { e.preventDefault(); e.stopPropagation(); };
    if (!e.altKey && (e.key === '+' || e.key === '=')) { done(); zoomTo(nextZoom(driver.goal.zoom, 1)); return; }
    if (!e.altKey && e.key === '-') { done(); zoomTo(nextZoom(driver.goal.zoom, -1)); return; }
    if (!e.altKey && e.key === '0') { done(); goTo(fit(layout.bounds, sizeOf(), ROOM)); return; }
    const isOnNode = el.classList.contains('flow-node__main');
    if (!isOnNode && el !== view.current) return;
    const path = pathOf(tree.steps, currentId);
    if (e.key.startsWith('Arrow')) {
      done();
      if (!e.altKey) {
        const next = isOnNode ? neighbour(layout, currentId, e.key as Arrow) : currentId;
        if (next !== null) { onCurrent(next); focusNode(next); showNode(next); }
        return;
      }
      const to = path && nextPlace(tree.steps, path, e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? 'up' : 'down');
      if (path && to) onMove(path, to);
      return;
    }
    if (isOnNode && path && (e.key === 'Delete' || e.key === 'Backspace')) { done(); onRemove(currentId); }
  };

  return (
    <div className="flow-stage">
      {/* The keys work on its nodes; the frame itself takes the focus of a press on the ground. */}
      <div
        ref={view}
        className="flow-canvas"
        role="group"
        aria-label={tr('Kanwa')}
        tabIndex={-1}
        data-testid="flow-canvas"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => letGo(false)}
        onClickCapture={(e) => { if (isDragged.current) { isDragged.current = false; e.preventDefault(); e.stopPropagation(); } }}
        onKeyDown={onKeyDown}
        onFocus={(e) => {
          const id = (e.target as HTMLElement).closest<HTMLElement>('[data-flow-node]')?.dataset.flowNode;
          if (id === undefined) return;
          if (id !== currentId) onCurrent(id);
          // Reached with Tab: into sight. A press is there already.
          if (gesture.current === null && (e.target as HTMLElement).matches('.flow-node__main:focus-visible')) showNode(id);
        }}
      >
        <div ref={ground} className="flow-canvas__ground" aria-hidden="true" />
        <div ref={world} className="flow-canvas__world">
          <svg className="flow-lines" width="1" height="1" aria-hidden="true">
            {layout.edges.map((edge) => <path key={edge.id} data-line={edge.id} data-passed={hasPassed(states, edge.from, edge.to) || undefined} />)}
          </svg>
          {layout.items.map((item) => {
            if ('node' in item) return renderNode(item.node, item.node.id === currentId);
            const { id, path, from, block, isEnd } = item.edge;
            const tabIndex = from === currentId ? 0 : -1;
            return (
              <div key={`plus ${id}`} className="flow-plus" data-plus={id} data-end={isEnd}>
                {block && <span className="flow-plus__words">{tr(block === 'thenSteps' ? 'Jeśli' : 'W przeciwnym razie')}</span>}
                {isEnd
                  ? <Button size="sm" icon="plus" aria-haspopup="menu" tabIndex={tabIndex} testId="flow-add-end" onClick={(e) => onAdd(e.currentTarget, path)}>{tr('Dodaj krok')}</Button>
                  : <IconButton icon="plus" size="xs" variant="secondary" label={tr('Dodaj krok tutaj')} aria-haspopup="menu" tabIndex={tabIndex} testId={`flow-add-${id}`} onClick={(e) => onAdd(e.currentTarget, path)} />}
              </div>
            );
          })}
        </div>
        <div ref={hand} className="flow-canvas__hand" aria-hidden="true" />
      </div>
      {children}
      <FlowTools
        zoomRef={zoomText}
        onZoom={(direction) => zoomTo(nextZoom(driver.goal.zoom, direction))}
        onFull={() => zoomTo(1)}
        onFit={() => goTo(fit(layout.bounds, sizeOf(), ROOM))}
        onTidy={onTidy}
        onUndo={onUndo}
        onRedo={onRedo}
        onAdd={(button) => onAdd(button, null)}
      />
    </div>
  );
}
