/** Paths in the cards: providers send them absolute or relative to the folder of the thread, with either slash. */
import { relativeInside } from '../../../../shared/pathDrop';
import { pathIn } from '../markdownClick';

const ABSOLUTE = /^(?:[a-z]:)?[\\/]/i;

/** The path under `cwd`, "." for the folder itself; a path outside it as it is. */
export function shownPath(path: string, cwd: string): string {
  return (cwd && relativeInside(cwd, path, window.mc.platform)) || path;
}

export function absolutePath(path: string, cwd: string): string {
  return ABSOLUTE.test(path) || !cwd ? path : pathIn(cwd, path);
}
