// The app's styled tooltips: one host, mounted once, turns every `title` into a bubble instead of the plain system
// tooltip. Event delegation, so no call site changes: while an element with a title is hovered its title waits in
// `data-mc-title` (no system tooltip), and comes back when the pointer leaves. A title React or a mouseenter handler sets
// while hovered is picked up by a MutationObserver, so the bubble always shows the current text.
// <Tooltip> is the explicit form: string content becomes the child's title; rich content is registered under an id the
// child carries in `data-ui-tooltip`, and the host renders that node into the bubble instead of a title.
import { cloneElement, useEffect, useId, useState, type ReactElement, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { placeTooltip } from '../../../shared/tooltipPosition';
import './Tooltip.css';

const SHOW_DELAY = 400;
/** Moving to another element this soon after a bubble was shown opens the next one at once. */
const WARM_MS = 600;
const HIDDEN = 'data-mc-title';
const RICH = 'data-ui-tooltip';

/** Rich tooltip contents by id (registered by <Tooltip> while it is mounted). */
const richTips = new Map<string, ReactNode>();

/** The registered rich content of an element, or undefined when it has none. */
function richOf(el: Element | null): ReactNode | undefined {
  const id = el?.getAttribute(RICH);
  return id && richTips.has(id) ? richTips.get(id) : undefined;
}
const hasRich = (el: Element | null) => {
  const id = el?.getAttribute(RICH);
  return !!id && richTips.has(id);
};

export type TooltipProps = {
  /** A string becomes the child's title; any other node shows as the bubble's content. */
  content: ReactNode;
  children: ReactElement;
};

/** Gives its one child a tooltip: plain text through the child's title, rich content through the tooltip host. */
export function Tooltip({ content, children }: TooltipProps) {
  const id = useId();
  const plain = typeof content === 'string' || typeof content === 'number';
  useEffect(() => {
    if (plain) return;
    richTips.set(id, content);
    return () => { richTips.delete(id); };
  }, [id, content, plain]);
  const child = children as ReactElement<Record<string, unknown>>;
  return plain ? cloneElement(child, { title: String(content) }) : cloneElement(child, { [RICH]: id });
}

/** The element whose tooltip the hovered element shows: the closest one with a title (an empty title means none) or rich content. */
function anchorOf(target: Element | null): HTMLElement | SVGElement | null {
  if (!target || target.closest('.xterm')) return null;
  const el = target.closest<HTMLElement | SVGElement>(`[title], [${HIDDEN}], [${RICH}]`);
  if (!el) return null;
  if (hasRich(el)) return el;
  return (el.getAttribute('title') ?? el.getAttribute(HIDDEN) ?? '').trim() ? el : null;
}

/** Renders rich content into the bubble (or clears it with undefined); synchronous, so the bubble can be measured at once. */
type RenderRich = (node: ReactNode | undefined, into: HTMLElement) => void;

/** The one tooltip element of the window: data-testid="tooltip", with data-state="open" while it shows. */
function installTooltips(renderRich: RenderRich): () => void {
  const tip = document.createElement('div');
  tip.className = 'ui-tooltip';
  tip.setAttribute('data-testid', 'tooltip');
  tip.setAttribute('aria-hidden', 'true');
  const textEl = document.createElement('span');
  const richEl = document.createElement('div');
  richEl.className = 'ui-tooltip__rich';
  tip.append(textEl, richEl);
  document.body.appendChild(tip);

  let target: Element | null = null;
  let anchor: HTMLElement | SVGElement | null = null;
  let text = '';
  let timer = 0;
  let watch = 0;
  let visible = false;
  let suppressed = false;
  let warmUntil = 0;
  let richShown = false;

  /** Ancestors of the anchor whose title is set aside too: with the anchor's own title gone, the system would show theirs. */
  let muted: Element[] = [];
  const mute = (el: Element) => {
    const title = el.getAttribute('title');
    if (title === null) return;
    el.setAttribute(HIDDEN, title);
    el.removeAttribute('title');
  };
  /** Moves the anchor's title aside (no system tooltip) and remembers its text; the titles above it go aside as well. */
  const capture = (el: HTMLElement | SVGElement) => {
    const title = el.getAttribute('title');
    if (title !== null) {
      text = title;
      mute(el);
    } else text = el.getAttribute(HIDDEN) ?? '';
    for (let up = el.parentElement; up; up = up.parentElement) {
      if (up.hasAttribute('title') || up.hasAttribute(HIDDEN)) { mute(up); if (!muted.includes(up)) muted.push(up); }
    }
  };
  /** Gives the title back; a title set meanwhile (React re-rendered) wins over the saved one. */
  const restore = (el: Element) => {
    const saved = el.getAttribute(HIDDEN);
    el.removeAttribute(HIDDEN);
    if (saved !== null && el.getAttribute('title') === null) el.setAttribute('title', saved);
  };
  /** Gives the anchor's title back, and those of the ancestors set aside with it. */
  const release = (el: HTMLElement | SVGElement) => {
    restore(el);
    const up = muted;
    muted = [];
    for (const m of up) restore(m);
  };

  const hide = () => {
    window.clearTimeout(timer);
    window.clearInterval(watch);
    if (visible) warmUntil = performance.now() + WARM_MS;
    visible = false;
    tip.classList.remove('ui-tooltip--on');
    delete tip.dataset.state;
  };
  /** Fills the bubble with the anchor's rich content or its text. */
  const fill = (rich: ReactNode | undefined) => {
    if (rich !== undefined) {
      textEl.textContent = '';
      renderRich(rich, richEl);
      richShown = true;
      tip.classList.add('ui-tooltip--rich');
      return;
    }
    if (richShown) { renderRich(undefined, richEl); richShown = false; }
    tip.classList.remove('ui-tooltip--rich');
    textEl.textContent = text;
  };
  const show = () => {
    const rich = anchor && hasRich(anchor) ? richOf(anchor) : undefined;
    if (!anchor || !anchor.isConnected || (rich === undefined && !text.trim())) return hide();
    fill(rich);
    tip.style.left = '0px';
    tip.style.top = '0px';
    const box = tip.getBoundingClientRect();
    const place = placeTooltip(anchor.getBoundingClientRect(), { width: box.width, height: box.height }, { width: window.innerWidth, height: window.innerHeight });
    tip.style.left = `${place.left}px`;
    tip.style.top = `${place.top}px`;
    tip.classList.add('ui-tooltip--on');
    tip.dataset.state = 'open';
    visible = true;
    window.clearInterval(watch);
    // A removed element sends no pointer event: the bubble checks for it while it shows.
    watch = window.setInterval(() => { if (!anchor?.isConnected) { hide(); if (anchor) release(anchor); anchor = null; } }, 250);
  };
  const schedule = () => {
    window.clearTimeout(timer);
    if (suppressed || !anchor) return;
    if (visible || performance.now() < warmUntil) show();
    else timer = window.setTimeout(show, SHOW_DELAY);
  };

  /** Follows the hovered element: a new anchor releases the old one and starts its own bubble. */
  const update = () => {
    const next = anchorOf(target);
    if (next === anchor) return;
    if (anchor) release(anchor);
    hide();
    anchor = next;
    suppressed = false;
    if (anchor) {
      capture(anchor);
      schedule();
    }
  };

  const onOver = (e: PointerEvent) => {
    target = e.target instanceof Element ? e.target : null;
    update();
  };
  const onOut = (e: PointerEvent) => {
    if (e.relatedTarget) return;
    target = null;
    update();
  };
  /** A click, a key, a scroll: the bubble goes and stays away until the pointer moves to another element. */
  const dismiss = () => {
    hide();
    suppressed = true;
  };
  // Only a scroll that moves the hovered element: a terminal printing elsewhere scrolls all the time.
  const onScroll = (e: Event) => {
    if (anchor && (e.target === document || (e.target instanceof Node && e.target.contains(anchor)))) dismiss();
  };
  const onBlur = () => {
    target = null;
    update();
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const el = record.target as HTMLElement | SVGElement;
      const title = el.getAttribute('title');
      if (title === null || !target || !el.contains(target)) continue;
      // A title above the hovered element came back (React re-rendered it): it stays aside, else the system shows it.
      if (muted.includes(el)) { mute(el); continue; }
      if (el === anchor) {
        // The hovered element's title changed: hide the new one too and show the current text.
        capture(el);
        if (visible) show();
      } else update();
    }
  });
  observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['title'] });

  document.addEventListener('pointerover', onOver, true);
  document.addEventListener('pointerout', onOut, true);
  window.addEventListener('pointerdown', dismiss, true);
  window.addEventListener('keydown', dismiss, true);
  window.addEventListener('wheel', dismiss, { capture: true, passive: true });
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('blur', onBlur);
  return () => {
    observer.disconnect();
    document.removeEventListener('pointerover', onOver, true);
    document.removeEventListener('pointerout', onOut, true);
    window.removeEventListener('pointerdown', dismiss, true);
    window.removeEventListener('keydown', dismiss, true);
    window.removeEventListener('wheel', dismiss, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('blur', onBlur);
    hide();
    if (anchor) release(anchor);
    tip.remove();
  };
}

/** Mounted once per window, beside the app: owns the bubble and renders rich tooltip content into it. */
export function TooltipHost() {
  const [rich, setRich] = useState<{ node: ReactNode; into: HTMLElement } | null>(null);
  useEffect(() => installTooltips((node, into) => flushSync(() => setRich(node === undefined ? null : { node, into }))), []);
  return rich ? createPortal(rich.node, rich.into) : null;
}
