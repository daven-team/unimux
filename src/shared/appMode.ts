// The app mode (1.3.0, plan 03 SH-0): which workspace the main area shows, the CLI grid ('cli') or the Agent chat ('agent').
// `settings.appMode` is written in defaultState ('cli') and kept by normalizeState; its Rust twin is unimux-state
// `normalize::shell::normalize_app_mode` (the normalize goldens keep both byte-equal). While the `agentMode` feature is off
// the effective mode is always 'cli', whatever is saved. Pure, no I/O.

export type AppMode = 'cli' | 'agent';

export const APP_MODES: readonly AppMode[] = ['cli', 'agent'];

export const DEFAULT_APP_MODE: AppMode = 'cli';

/** A saved `settings.appMode`: exactly 'agent' stays 'agent', anything else (absent, other case, padded, not a string) is 'cli'. */
export function normalizeAppMode(v: unknown): AppMode {
  return v === 'agent' ? 'agent' : DEFAULT_APP_MODE;
}

/** The mode the app shows: a saved 'agent' counts only while Agent mode is switched on. */
export function effectiveAppMode(mode: AppMode, agentModeOn: boolean): AppMode {
  return mode === 'agent' && agentModeOn ? 'agent' : 'cli';
}

/** A grid of servers only: a terminal opened from the SSH tool, which Agent mode shows too. */
export const isServerGrid = (grid: { cells: readonly { ssh?: unknown }[] }): boolean => grid.cells.length > 0 && grid.cells.every((cell) => cell.ssh !== undefined);

/** The strip keys a mode shows: of the grids Agent mode has only those with servers (`serverGrids`: their ids; the others keep running in CLI mode), Settings and files stay. */
export function stripKeysForMode(keys: readonly string[], mode: AppMode, serverGrids: ReadonlySet<string>): string[] {
  return mode === 'agent' ? keys.filter((key) => !key.startsWith('grid:') || serverGrids.has(key.slice(5))) : [...keys];
}
