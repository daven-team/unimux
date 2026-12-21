// The appearance setting on the page (1.3.0, plan 02 CL-2.2): the cell gap as --cell-gap (and the same --grid-padding), the
// density as html[data-density] (components/grid.css and ui/*.css tighten controls and rows under 'compact'). The saved
// value is shared/appearance.ts; absent means the defaults, which equal the tokens.css values. No store import here (the
// store needs window.mc at load, and this module is unit tested in node): the hooks live in appearanceHooks.ts.
import { resolveAppearance, type Appearance } from '../../shared/appearance';
import type { AppState } from '../../shared/types';

/** What applyAppearance writes to: the document element, or a stand-in in tests. */
export interface AppearanceRoot {
  style: { setProperty(n: string, v: string): void };
  dataset: Record<string, string | undefined>;
}

/** Writes the appearance in effect onto `root`: --cell-gap and --grid-padding (`<gap>px`) and data-density. */
export function applyAppearance(root: AppearanceRoot, a: Appearance | undefined): void {
  const { cellGap, density } = resolveAppearance(a);
  root.style.setProperty('--cell-gap', `${cellGap}px`);
  root.style.setProperty('--grid-padding', `${cellGap}px`);
  root.dataset.density = density;
}

/** The cell gap in effect for a state, in px. */
export const cellGapOf = (s: AppState): number => resolveAppearance(s.settings.appearance).cellGap;
