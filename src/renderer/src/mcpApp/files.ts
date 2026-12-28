// 1.2.8 MCP app tools, group `files` (Task 5): `open {path, beside?}` opens a project or local file in the editor as a tab, or
// beside the grid (the 1.2.8 file-drop paths: openLocalFile / openBesideGrid).
import { resolveLocalInput } from '../../../shared/sftpPathInput';
import { localRelativePath } from '../../../shared/editorSource';
import { openExternalFile, useFileStore } from '../files';
import { openForAgent } from '../shell/rightPanelStore';
import { openBesideGrid } from '../splitView';
import { getS } from '../store';
import type { GroupHandlers } from './types';

export const filesActions: GroupHandlers = {
  // A relative path is the caller's project's; the file opens like File > Open file (a project file as its project's tab,
  // any other as a local tab) and `beside` shows it beside the grid like a drop on the grid's edge.
  open: async (args, ctx) => {
    const raw = typeof args.path === 'string' ? args.path : '';
    const root = getS().projects.find((p) => p.id === ctx.projectId)?.path ?? null;
    const win = window.mc.platform === 'win32';
    const path = resolveLocalInput(raw, root, null, win ? 'win32' : 'posix');
    if (!path) {
      throw new Error(root ? `Not a valid path: ${raw}.` : `Not a valid absolute path: ${raw}. Your cell has no project, so give an absolute path.`);
    }
    const [kind] = await window.mc.pathKinds([path]).catch(() => [null]);
    if (kind === 'dir') throw new Error(`${path} is a folder; files open opens files.`);
    if (kind !== 'file') throw new Error(`File not found: ${path}.`);
    await openForAgent(() => openExternalFile(path));
    const beside = args.beside === true;
    if (beside) openBesideGrid();
    const caseInsensitive = win || window.mc.platform === 'darwin';
    const project = getS().projects.find((p) => localRelativePath(p.path, path, caseInsensitive));
    const { activeFileId, documents } = useFileStore.getState();
    const doc = documents.find((d) => d.id === activeFileId);
    return {
      opened: true,
      path,
      ...(project ? { projectId: project.id } : {}),
      beside,
      ...(doc ? { status: doc.status } : {}),
    };
  },
};
