// Who still works in the folder of a worktree. The one rule for every path that offers to remove one: closing a cell and
// tidying up after a chat thread.
import type { ChatThread } from './chat';
import { relativeInside } from './pathDrop';
import type { AppPlatform } from './platform';
import type { AppState } from './types';

/**
 * What works in the worktree `path` or in a folder of it: a cell (open, or of a closed grid, which can be opened again), else
 * a thread that is not archived (a branch shares the folder of its thread). `exceptCell` is the cell that is being closed.
 */
export function worktreeUser(
  s: AppState, threads: readonly Pick<ChatThread, 'archived' | 'cwd' | 'worktree'>[], path: string, platform: AppPlatform, exceptCell?: string,
): 'cell' | 'thread' | null {
  const holds = (folder: string | undefined) => folder !== undefined && relativeInside(path, folder, platform) !== null;
  const cells = s.projects.flatMap((p) => [...p.tabs, ...p.archive]).flatMap((t) => t.cells);
  if (cells.some((c) => c.id !== exceptCell && (holds(c.worktree?.path) || holds(c.dir)))) return 'cell';
  return threads.some((t) => !t.archived && (holds(t.worktree?.path) || holds(t.cwd))) ? 'thread' : null;
}
