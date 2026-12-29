// The theme on the screen. The app tells every window which one is wanted (`set_theme` on the Rust side, from
// `settings.appearance.theme`), so `prefers-color-scheme` is the choice of the user in every page: the styles and this file ask the
// same question and cannot disagree. Dark is the theme without an answer.
import { useSyncExternalStore } from 'react';
import type { ThemeName } from '../../../shared/appearance';

const LIGHT = '(prefers-color-scheme: light)';

/** The theme on the screen now. */
export function currentTheme(): ThemeName {
  return typeof window.matchMedia === 'function' && window.matchMedia(LIGHT).matches ? 'light' : 'dark';
}

/** Calls `listener` after every change of the theme on the screen; returns the way to stop it. */
export function onThemeChange(listener: () => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => undefined;
  const query = window.matchMedia(LIGHT);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}

/** The theme on the screen, for components that draw with values from code. */
export function useTheme(): ThemeName {
  return useSyncExternalStore(onThemeChange, currentTheme);
}
