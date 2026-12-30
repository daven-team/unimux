// The theme on the screen. The app tells every window which one is wanted (`set_theme` on the Rust side, from
// `settings.appearance.theme`), so `prefers-color-scheme` is the choice of the user in every page: the styles and this file ask the
// same question and cannot disagree. Dark is the theme without an answer.
// In the windows of the app a new theme flows out from where it was chosen (theme/flow.ts). There the page does not follow the browser
// by itself: it wears the theme it was given, and `currentTheme`, the styles and those who listen get the next one all together.
import { useSyncExternalStore } from 'react';
import type { ThemeName } from '../../../shared/appearance';

const LIGHT = '(prefers-color-scheme: light)';

/** How a change comes to the screen; `change` makes it and has to be called once, sooner or later. */
type Carry = (change: () => void) => void;
/** Puts the colours of a theme on the page, whatever the browser says. */
type Dress = (theme: ThemeName) => void;
let carrier: { carry: Carry; dress: Dress } | null = null;

const listeners = new Set<() => void>();
/** What the page wears, when it has a carrier. */
let worn: ThemeName | null = null;
/** A change is on its way to the screen: it asks for the wanted theme only when it is made. */
let isUnderWay = false;
let unwatch: (() => void) | null = null;

const wanted = (): ThemeName => (typeof window.matchMedia === 'function' && window.matchMedia(LIGHT).matches ? 'light' : 'dark');

/** The theme on the screen now. */
export function currentTheme(): ThemeName {
  return worn ?? wanted();
}

function tell(): void {
  for (const listener of [...listeners]) listener();
}

function change(): void {
  isUnderWay = false;
  const next = wanted();
  // There and back before anybody heard of it.
  if (next === worn) return;
  worn = next;
  carrier!.dress(next);
  tell();
}

function hear(): void {
  if (!carrier) { tell(); return; }
  if (isUnderWay || worn === wanted()) return;
  isUnderWay = true;
  carrier.carry(change);
}

/** For the start of a window: from now on the page wears what `dress` puts on, and `carry` brings a new theme to the screen. */
export function carryThemes(carry: Carry, dress: Dress): void {
  carrier = { carry, dress };
  worn = wanted();
  dress(worn);
  // For as long as the page lives, also when nobody else listens: without this it would keep the theme it began with.
  onThemeChange(() => undefined);
}

/** Calls `listener` after every change of the theme on the screen; returns the way to stop it. */
export function onThemeChange(listener: () => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => undefined;
  // Every call is a listener of its own, also with the same function.
  const own = (): void => listener();
  listeners.add(own);
  if (!unwatch) {
    const query = window.matchMedia(LIGHT);
    query.addEventListener('change', hear);
    unwatch = () => query.removeEventListener('change', hear);
  }
  return () => {
    listeners.delete(own);
    if (listeners.size === 0) { unwatch?.(); unwatch = null; }
  };
}

/** The theme on the screen, for components that draw with values from code. */
export function useTheme(): ThemeName {
  return useSyncExternalStore(onThemeChange, currentTheme);
}
