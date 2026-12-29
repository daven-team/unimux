// The appearance setting (1.3.0, plan 02 CL-2): the gap between grid cells, the control density and the theme. `settings.appearance` is
// additive: absent means the defaults and it is never written in defaultState. Its Rust twin is unimux-state
// `normalize::appearance::normalize_appearance` (the normalize goldens keep both byte-equal). Pure, no I/O.

export type Density = 'comfortable' | 'compact';

/** The colours the user chose: those of the system, or always one of the two. */
export type ThemeChoice = 'system' | 'light' | 'dark';
/** The colours on the screen. */
export type ThemeName = 'light' | 'dark';

export interface Appearance {
  /** The gap between grid cells in px: an even number from 6 to 16. */
  cellGap?: number;
  density?: Density;
  theme?: ThemeChoice;
  /** The user turned off the picture that opens the app. Only `false` is kept. */
  startAnimation?: false;
  /** The user turned off the faces that move. Only `false` is kept. */
  movingFaces?: false;
}

/** The appearance in effect, with every switch as a boolean. */
export interface ResolvedAppearance extends Required<Omit<Appearance, 'startAnimation' | 'movingFaces'>> {
  startAnimation: boolean;
  movingFaces: boolean;
}

export const APPEARANCE_DEFAULTS: ResolvedAppearance = { cellGap: 10, density: 'comfortable', theme: 'system', startAnimation: true, movingFaces: true };

const DENSITIES: readonly Density[] = ['comfortable', 'compact'];
const THEMES: readonly ThemeChoice[] = ['system', 'light', 'dark'];
/** The range of the cell gap, in px. */
export const MIN_CELL_GAP = 6;
export const MAX_CELL_GAP = 16;

/** A saved `settings.appearance`: `cellGap` only when a finite number, rounded to the nearest even integer (halves up) and
 *  clamped to 6..16; `density` and `theme` only when one of their values; the two switches only when false; other keys dropped. Not an object, or nothing valid, is
 *  undefined (the key stays absent). */
export function normalizeAppearance(v: unknown): Appearance | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const out: Appearance = {};
  if (typeof r.cellGap === 'number' && Number.isFinite(r.cellGap)) out.cellGap = Math.min(MAX_CELL_GAP, Math.max(MIN_CELL_GAP, Math.round(r.cellGap / 2) * 2));
  if (DENSITIES.includes(r.density as Density)) out.density = r.density as Density;
  if (THEMES.includes(r.theme as ThemeChoice)) out.theme = r.theme as ThemeChoice;
  if (r.startAnimation === false) out.startAnimation = false;
  if (r.movingFaces === false) out.movingFaces = false;
  return Object.keys(out).length ? out : undefined;
}

/** The gap of a density as long as the user saved none of their own. */
export const defaultCellGap = (density: Density | undefined): number => (density === 'compact' ? 6 : APPEARANCE_DEFAULTS.cellGap);

/** The appearance in effect: the saved values over the defaults. */
export function resolveAppearance(a: Appearance | undefined): ResolvedAppearance {
  const d = APPEARANCE_DEFAULTS;
  return {
    cellGap: a?.cellGap ?? defaultCellGap(a?.density), density: a?.density ?? d.density, theme: a?.theme ?? d.theme,
    startAnimation: a?.startAnimation ?? d.startAnimation, movingFaces: a?.movingFaces ?? d.movingFaces,
  };
}
