// The theme on the screen. The app tells every window which one is wanted (`set_theme` on the Rust side, from
// `settings.appearance.theme`), so `prefers-color-scheme` is the choice of the user in every page: the styles and this file ask the
// same question and cannot disagree. Dark is the theme without an answer.
// In the windows of the app a new theme flows out from where it was chosen (theme/flow.ts). The old one is held on the screen until
// its picture is taken, and so it is here: `currentTheme` and those who listen hear of the change at the same moment, all together.
import { useSyncExternalStore } from 'react';
import type { ThemeName } from '../../../shared/appearance';

const LIGHT = '(prefers-color-scheme: light)';

/** How a change comes to the screen; `change` tells everybody and has to be called once, sooner or later. */
type Carry = (next: ThemeName, change: () => void) => void;
let carry: Carry = (_next, change) => change();
/** For the start of a window: from now on `by` brings a new theme to the screen. */
export const carryThemes = (by: Carry): void => { carry = by; };

const listeners = new Set<() => void>();
/** The old theme, while a change of the browser is on its way to the screen. */
let held: ThemeName | null = null;
let unwatch: (() => void) | null = null;

const wanted = (): ThemeName => (typeof window.matchMedia === 'function' && window.matchMedia(LIGHT).matches ? 'light' : 'dark');

/** The theme on the screen now. */
export function currentTheme(): ThemeName {
  return held ?? wanted();
}

function change(): void {
  const before = held;
  held = null;
  // There and back before anybody heard of it.
  if (before === wanted()) return;
  for (const listener of [...listeners]) listener();
}

function hear(): void {
  if (held) return;
  const next = wanted();
  held = next === 'light' ? 'dark' : 'light';
  carry(next, change);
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
