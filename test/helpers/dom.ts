// The jsdom harness of the design system tests (1.3.0): mount a React tree in a real DOM, fire the events React listens to,
// and run axe-core over the result. Only for files with `// @vitest-environment jsdom`.
import { act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no layout: like every element, a text there is 0 px wide.
if (typeof Range !== 'undefined') Range.prototype.getBoundingClientRect ??= () => document.createElement('i').getBoundingClientRect();
// Nor does it load pictures.
if (typeof HTMLImageElement !== 'undefined') HTMLImageElement.prototype.decode ??= () => Promise.resolve();

export interface Mounted {
  container: HTMLElement;
  rerender(node: ReactElement): Promise<void>;
  unmount(): Promise<void>;
}

/** Renders `node` into a fresh container attached to the document (React 19 `createRoot` inside `act`). */
export async function mount(node: ReactElement): Promise<Mounted> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(node); });
  return {
    container,
    async rerender(next) { await act(async () => { root.render(next); }); },
    async unmount() {
      await act(async () => { root.unmount(); });
      container.remove();
    },
  };
}

/**
 * The axe-core violations under `el` as `"<rule>: <target>"` strings. `color-contrast` (jsdom has no layout or computed
 * colours; contrast is checked on the token pairs instead) and `region` (a component alone is never inside a landmark) are off.
 */
export async function axeViolations(el: Element): Promise<string[]> {
  const axe = (await import('axe-core')).default;
  const result = await axe.run(el, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } }, resultTypes: ['violations'] });
  return result.violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.map(String).join(' ')}`));
}

async function fire(el: Element, event: Event): Promise<void> {
  await act(async () => { el.dispatchEvent(event); });
}

/** A bubbling, cancelable `keydown` of `key` on `el`. */
export async function press(el: Element, key: string, init: KeyboardEventInit = {}): Promise<void> {
  await fire(el, new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
}

/** Sets the value through the native setter (React tracks the old one) and fires a bubbling `input`, so `onChange` runs. */
export async function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  await act(async () => {
    if (setter) setter.call(input, value); else input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** A bubbling `focusout` (React's `onBlur`). */
export async function blur(el: Element): Promise<void> {
  await fire(el, new FocusEvent('focusout', { bubbles: true }));
}

/** Pointer and mouse over `el` from outside it (React's `onPointerEnter` and `onMouseEnter`). */
export async function hover(el: Element): Promise<void> {
  const relatedTarget = el.ownerDocument.body;
  await act(async () => {
    el.dispatchEvent(new (globalThis.PointerEvent ?? MouseEvent)('pointerover', { bubbles: true, relatedTarget }));
    el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget }));
  });
}

/** Pointer and mouse out of `el` to outside it (React's `onPointerLeave` and `onMouseLeave`). */
export async function leave(el: Element): Promise<void> {
  const relatedTarget = el.ownerDocument.body;
  await act(async () => {
    el.dispatchEvent(new (globalThis.PointerEvent ?? MouseEvent)('pointerout', { bubbles: true, relatedTarget }));
    el.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget }));
  });
}
