// What of this window lies over a part of it: menus, tooltips, toasts, dialogs, a screen over everything. A page of another
// program (browser/PagePlace.tsx) is painted over the whole window by the system, so it has to be told where it must not be.
// Nothing registers itself here: whatever is a child of the body or of the app, and not of its frame, floats.

export interface Box { x: number; y: number; width: number; height: number }

const FRAME = '[data-under-settings], script, style, link, template';
/** How deep a wrapper that paints nothing is looked into for what it holds. */
const DEEP = 6;

/** The elements that float over `target`, or could. */
export function floatingRoots(target: Element): HTMLElement[] {
  const app = target.closest('.app');
  return [...document.body.children, ...(app?.children ?? [])]
    .filter((el): el is HTMLElement => el instanceof HTMLElement && !el.contains(target) && !el.matches(FRAME));
}

/** A box that only holds others: the column of the toasts, a layer. */
function isBare(style: CSSStyleDeclaration): boolean {
  return /^(?:transparent|rgba\(\d+, \d+, \d+, 0\)|)$/.test(style.backgroundColor) && /^(?:none|)$/.test(style.backgroundImage)
    && /^(?:none|)$/.test(style.boxShadow) && !(parseFloat(style.borderTopWidth) > 0);
}

const isSeen = (el: HTMLElement): boolean => el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true;
const meets = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const covers = (a: Box, b: Box): boolean => a.x <= b.x && a.y <= b.y && a.x + a.width >= b.x + b.width && a.y + a.height >= b.y + b.height;

export interface Over {
  /** In the coordinates of the window. */
  boxes: Box[];
  /** Something lies over all of it: a dialog with the veil behind it, a screen. `boxes` has what stands on that. */
  isCovered: boolean;
}

export function floatingOver(area: Box, roots: readonly HTMLElement[]): Over {
  const over: Over = { boxes: [], isCovered: false };
  const look = (el: HTMLElement, depth: number): void => {
    const box = el.getBoundingClientRect();
    const isEmpty = box.width === 0 || box.height === 0;
    if (!isEmpty && !meets(box, area)) return;
    const children = [...el.children].filter((child): child is HTMLElement => child instanceof HTMLElement);
    if (isEmpty && children.length === 0) return;
    const style = getComputedStyle(el);
    if (style.display === 'none') return;
    if (style.display === 'contents' || isEmpty || (isBare(style) && children.length > 0 && depth < DEEP)) {
      if (depth < DEEP) for (const child of children) look(child, depth + 1);
      return;
    }
    if (!isSeen(el)) return;
    if (!covers(box, area)) { over.boxes.push({ x: box.x, y: box.y, width: box.width, height: box.height }); return; }
    over.isCovered = true;
    for (const child of children) {
      const { x, y, width, height } = child.getBoundingClientRect();
      if (width > 0 && height > 0 && meets({ x, y, width, height }, area)) over.boxes.push({ x, y, width, height });
    }
  };
  for (const root of roots) look(root, 0);
  return over;
}

/** Tells of whatever may change what floats over `target`; the listener looks for itself. */
export function watchFloating(target: Element, listener: () => void): () => void {
  let roots: HTMLElement[] = [];
  const inside = new MutationObserver(listener);
  const follow = (): void => {
    const now = floatingRoots(target);
    if (now.length === roots.length && now.every((el, i) => el === roots[i])) return;
    roots = now;
    inside.disconnect();
    for (const el of roots) inside.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
  };
  const around = new MutationObserver(() => { follow(); listener(); });
  around.observe(document.body, { childList: true });
  const app = target.closest('.app');
  if (app) around.observe(app, { childList: true });
  follow();
  return () => { around.disconnect(); inside.disconnect(); };
}
