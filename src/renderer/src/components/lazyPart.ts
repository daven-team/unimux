// The parts of the app whose code loads on demand. A part that was loaded ahead (`warm`: in an idle moment, or under the pointer)
// renders like any other component. Without that the first look at it shows its place holder, and React then holds the part
// itself back until 300 ms after the place holder came up, however fast the code is there.
import { createElement, lazy, type ComponentType, type FunctionComponent } from 'react';

export type Loader = () => Promise<{ default: ComponentType }>;

/** One component per loader, the same as long as the page lives: a part opened again renders at once. */
const parts = new Map<Loader, ComponentType>();

/** The component of `load`, a stable function (a module constant). `isAgain`: import it again, a failed one stays failed. */
export function partOf(load: Loader, isAgain = false): ComponentType {
  let part = isAgain ? undefined : parts.get(load);
  if (!part) { part = lazy(load); parts.set(load, part); }
  return part;
}

/** Loads the code of a part nobody opened yet. One that fails is loaded when it is opened. */
export async function warm(load: Loader): Promise<void> {
  if (parts.has(load)) return;
  const loaded = await load().catch(() => null);
  if (loaded && !parts.has(load)) parts.set(load, loaded.default);
}

/** A component whose code loads on demand, for a list that names components; its place holder is the Suspense around it. */
export type LazyPart = FunctionComponent & { warm: () => Promise<void> };
export function lazyPart(load: Loader): LazyPart {
  const Part = () => createElement(partOf(load));
  return Object.assign(Part, { warm: () => warm(load) });
}
