// Files dropped to be seen, not typed (1.2.8): on the tab strip they open as tabs, on the zone at the grid's edge the last one
// shows beside the grid. Drops on a cell stay in pathDrop.ts. The decisions are in shared/fileDrop.ts.
import { fileDragSource, planFileOpen, type FileOpenPlan } from '../../shared/fileDrop';
import { capItems, MAX_DROP_ITEMS, PATH_MIME, type PathItem } from '../../shared/pathDrop';
import { openFile, openLocalFile } from './files';
import { tr } from './i18n';
import { readDroppedPaths } from './pathDrop';
import { openBesideGrid } from './splitView';
import { getS, toast, update } from './store';

/** What a drop carried, read while the event lasts (the DataTransfer is empty once the handler returns). */
export type FileDrop = { source: 'tree'; raw: string } | { source: 'os'; files: File[]; isPaste?: true };

/** True for a drag of files (Files tree or system file manager); usable during dragover. */
export const isFileDrag = (dataTransfer: DataTransfer): boolean => fileDragSource(dataTransfer.types) !== null;

export function readFileDrop(dataTransfer: DataTransfer): FileDrop | null {
  const source = fileDragSource(dataTransfer.types);
  if (source === 'tree') return { source, raw: dataTransfer.getData(PATH_MIME) };
  if (source === 'os' && dataTransfer.files.length) return { source, files: [...dataTransfer.files] };
  return null;
}

function report(plan: FileOpenPlan<unknown>, rejected: number): void {
  if (plan.cut) toast(tr('Otwarto pierwsze {count} plików', { count: MAX_DROP_ITEMS }));
  if (plan.folders > 0) toast(tr('Foldery nie otwierają się w edytorze - pominięto: {count}', { count: plan.folders }), 'error');
  const skipped = plan.missing + rejected;
  if (skipped > 0) toast(tr('Pominięto elementy, których nie można otworzyć: {count}', { count: skipped }), 'error');
}

/** A tree file opens as its project's file; the project comes to the front first (the tab beside the grid belongs to it). */
function openTreeFile(item: PathItem): Promise<void> {
  if (getS().activeProjectId !== item.projectId) update((s) => ({ ...s, activeProjectId: item.projectId }));
  return openFile(item.projectId, item.relPath, 'keep');
}

/**
 * Opens the dropped files as tabs in the order they were dragged, the last in front; `beside`: that one shows beside the grid.
 * Every tab is placed synchronously (the reads follow in parallel), so the split turns on with the right tab already in front.
 * `addFolder` takes the folders, which the editor cannot open.
 */
export async function openFileDrop(drop: FileDrop, beside: boolean, addFolder?: (path: string) => void): Promise<void> {
  let opens: Array<() => Promise<void>>;
  if (drop.source === 'tree') {
    const parsed = readDroppedPaths(drop.raw);
    if (!parsed) return void toast(tr('Nie udało się otworzyć upuszczonych plików.'), 'error');
    const projects = new Set(getS().projects.map((p) => p.id));
    const plan = planFileOpen(parsed.items.map((item) => ({ kind: projects.has(item.projectId) ? item.kind : null, item })), { cut: parsed.cut });
    report(plan, parsed.rejected);
    opens = plan.files.map((item) => () => openTreeFile(item));
  } else {
    const all = (await window.mc.pathsForFiles(drop.files).catch(() => [] as string[])).filter(Boolean);
    if (!all.length) return void toast(tr('Nie udało się otworzyć upuszczonych plików.'), 'error');
    // Capped before the kinds are asked for: a drop of thousands of files is not looked up one by one.
    const capped = capItems(all);
    const kinds = await window.mc.pathKinds(capped.items).catch(() => capped.items.map(() => null));
    const plan = planFileOpen(capped.items.map((path, i) => ({ kind: kinds[i] ?? null, item: path })), { cut: capped.cut, key: (path) => path });
    if (addFolder) capped.items.filter((_, i) => kinds[i] === 'dir').forEach((path) => addFolder(path));
    report(addFolder ? { ...plan, folders: 0 } : plan, 0);
    opens = plan.files.map((path) => () => openLocalFile(path));
  }
  if (!opens.length) return;
  const reads = opens.map((open) => open().catch(() => undefined));
  if (beside) openBesideGrid();
  await Promise.all(reads);
}
