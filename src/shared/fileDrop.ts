// Dropping files to open them (1.2.8): on the tab strip as tabs, or on the zone at the grid's edge beside the grid. A drop on a
// cell still puts the paths into the agent's input (pathDrop.ts). Everything here is pure; the renderer reads the DOM event.
import { capItems, PATH_MIME, type DropKind } from './pathDrop';

/** Where the dragged files come from: the Files tree (project-relative payload) or the system file manager. */
export type FileDragSource = 'tree' | 'os';

/**
 * The kind of a drag from its `dataTransfer.types` (available during dragover, unlike the data). A tree drag also carries
 * text/plain, and its own payload wins over anything else; null for every other drag (tabs, snippets, detached windows).
 */
export function fileDragSource(types: ArrayLike<string> | null | undefined): FileDragSource | null {
  const list = types ? Array.from(types) : [];
  if (list.includes(PATH_MIME)) return 'tree';
  return list.includes('Files') ? 'os' : null;
}

export interface FileOpenPlan<T> {
  /** The files to open, in the order they were dragged; the last one ends up in front. */
  files: T[];
  /** The file shown beside the grid (the last one), or null when nothing can be opened. */
  beside: T | null;
  /** Folders left out (the editor opens files only). */
  folders: number;
  /** Entries that are gone or could not be identified. */
  missing: number;
  /** More than MAX_DROP_ITEMS were dropped: only the first ones are opened. */
  cut: boolean;
}

/**
 * Which of the dropped entries open as tabs: the first MAX_DROP_ITEMS (a `cut` already noticed upstream is kept), folders and
 * unknown entries (kind null) left out and counted. Duplicates (by `key`) open once.
 */
export function planFileOpen<T>(entries: ReadonlyArray<{ kind: DropKind | null; item: T }>, opts: { cut?: boolean; key?: (item: T) => string } = {}): FileOpenPlan<T> {
  const capped = capItems(entries);
  const files: T[] = [];
  const seen = new Set<string>();
  let folders = 0;
  let missing = 0;
  for (const entry of capped.items) {
    if (entry.kind === 'dir') { folders++; continue; }
    if (entry.kind !== 'file') { missing++; continue; }
    const key = opts.key?.(entry.item);
    if (key !== undefined) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    files.push(entry.item);
  }
  return { files, beside: files.at(-1) ?? null, folders, missing, cut: capped.cut || opts.cut === true };
}

/** The grid edge that the drop zone sits on: the side where the tab beside the grid shows (left when the sides are swapped). */
export const fileDropZoneSide = (swapped: boolean): 'left' | 'right' => (swapped ? 'left' : 'right');
