/** Files dropped on the composer, from the Files tree or the system file manager, with the paths the agent of the chat sees. */
import { capItems, dropAbsPath } from '../../../shared/pathDrop';
import { readDroppedPaths, type FileDrop } from '../droppedFiles';
import type { ChatPlace } from '../snippetSend';
import { getS } from '../store';
import { chatHost } from './chatHost';
import type { DroppedFile } from './composerLogic';

export interface DroppedFiles {
  files: DroppedFile[];
  /** Entries that are gone or not usable. */
  rejected: number;
  /** Only the first ones were taken. */
  cut: boolean;
}

/** `null`: the drop held no usable path at all. */
export function readDrop(drop: FileDrop, place: ChatPlace): Promise<DroppedFiles | null> {
  return drop.source === 'tree' ? readTreeDrop(drop.raw, place) : readOsDrop(drop.files, drop.isPaste);
}

async function readTreeDrop(raw: string, { projectId, worktree }: ChatPlace): Promise<DroppedFiles | null> {
  const parsed = readDroppedPaths(raw);
  if (!parsed) return null;
  const { platform } = window.mc;
  const files = await Promise.all(parsed.items.map(async ({ kind, relPath, projectId: from }): Promise<DroppedFile | null> => {
    const project = getS().projects.find((p) => p.id === from);
    if (!project) return null;
    const sameProject = from === projectId;
    const inWorktree = worktree && sameProject ? dropAbsPath({ projectPath: worktree.path, relPath, sameProject, platform }) : null;
    const existsInWorktree = inWorktree !== null && await window.mc.pathExists(inWorktree).catch(() => false);
    const stat = kind === 'file' ? await window.mc.statProjectFile(from, relPath).catch(() => null) : null;
    return {
      kind,
      abs: dropAbsPath({ projectPath: project.path, relPath, sameProject, worktreePath: worktree?.path, existsInWorktree, platform }),
      size: stat && stat !== 'gone' ? stat.size : null,
    };
  }));
  const known = files.filter((f) => f !== null);
  return { files: known, rejected: parsed.rejected + files.length - known.length, cut: parsed.cut };
}

async function readOsDrop(dropped: File[], isPaste?: true): Promise<DroppedFiles | null> {
  // `pathsForFiles` must be asked in the drop event itself, before anything is awaited.
  const paths = await window.mc.pathsForFiles(dropped, isPaste).catch(() => [] as string[]);
  const { items, cut } = capItems(dropped.flatMap(({ size }, i) => (paths[i] ? [{ abs: paths[i], size }] : [])));
  if (items.length === 0) return null;
  // The small chat may not look at the disk; what the system hands over is there.
  const kinds = chatHost().isSmall ? items.map(() => 'file' as const) : await window.mc.pathKinds(items.map(({ abs }) => abs)).catch(() => []);
  const files = items.flatMap((file, i): DroppedFile[] => {
    const kind = kinds[i];
    return kind ? [{ ...file, kind }] : [];
  });
  return { files, rejected: items.length - files.length, cut };
}
