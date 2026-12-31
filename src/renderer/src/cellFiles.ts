// The files that the terminal of a cell names (1.3.1): found by the backend, which answers only with files of the cell's folder
// and project, and opened in the editor at their line.
import { openLocalFile } from './files';
import { terminals, type CellFile } from './terminals/TerminalManager';
import { detachedId } from './windowRole';

/** An answer holds this long: the pointer goes over the same rows again and again, and a new file is there soon after. */
const FRESH_MS = 5000;
const MOST_ANSWERS = 50;
const answers = new Map<string, { at: number; files: Promise<Array<CellFile | null>> }>();

function findFiles(cellId: string, texts: string[], from?: string): Promise<Array<CellFile | null>> {
  const key = JSON.stringify([cellId, from, texts]);
  const known = answers.get(key);
  if (known && performance.now() - known.at < FRESH_MS) return known.files;
  if (answers.size >= MOST_ANSWERS) answers.clear();
  const files = window.mc.cellFiles(cellId, texts, from);
  answers.set(key, { at: performance.now(), files });
  return files;
}

/** Opens a file in the editor of the main window, at its line. */
export async function openCellFile(cellId: string, { path, line }: CellFile): Promise<void> {
  if (detachedId !== null) {
    window.mc.detach.openInMain({ kind: 'cellFile', cellId, text: line ? `${path}:${line}` : path });
    return;
  }
  await openLocalFile(path, line ?? undefined);
}

/** A detached window asks for a file of its cell: only the text comes over, and it is looked up again here. */
export async function openNamedFile(cellId: string, text: string): Promise<void> {
  const [file] = await window.mc.cellFiles(cellId, [text]).catch(() => []);
  if (file) await openCellFile(cellId, file);
}

terminals.files = { find: findFiles, open: (cellId, file) => void openCellFile(cellId, file) };
