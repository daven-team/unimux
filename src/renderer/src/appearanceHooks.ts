// The appearance setting for components (1.3.0, plan 02 CL-2.2); the pure part is appearance.ts.
import { useLayoutEffect } from 'react';
import { applyAppearance, cellGapOf } from './appearance';
import { useStore } from './store';

/** The cell gap in effect, in px (the share math of the grid and its dividers). */
export function useCellGap(): number {
  return useStore((st) => cellGapOf(st.s));
}

/** Keeps the document element on the saved appearance: applied before the first paint of the grid and on every change. */
export function useAppliedAppearance(): void {
  const appearance = useStore((st) => st.s.settings.appearance);
  useLayoutEffect(() => { applyAppearance(document.documentElement, appearance); }, [appearance]);
}
