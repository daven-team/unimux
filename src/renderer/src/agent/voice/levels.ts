/** How loud the microphone is, or an answer that is read aloud. Not in a store: it changes ten times a second, and React must not draw anything for it. */

/** The microphone tells it so often (`micWorklet.js`). */
export const STEP_MS = 100;
/** More than any meter shows. */
const KEPT = 40;

/** From 0 to 1, the newest last. */
const levels: number[] = Array<number>(KEPT).fill(0);
/** When the newest came. */
let at = 0;
const watchers = new Set<() => void>();

/** Loudness as the ear has it: a whisper is a low bar, a loud word a full one. */
export const levelOf = (rms: number): number => (rms > 0 ? Math.min(1, Math.max(0, (20 * Math.log10(rms) + 55) / 40)) : 0);

export function noteLevel(rms: number): void {
  levels.shift();
  levels.push(levelOf(rms));
  at = performance.now();
  for (const watcher of watchers) watcher();
}

export function quietLevels(): void {
  levels.fill(0);
  for (const watcher of watchers) watcher();
}

export const levelsNow = (): { levels: readonly number[]; at: number } => ({ levels, at });

export function onLevels(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => { watchers.delete(watcher); };
}
