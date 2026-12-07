// 1.2.8 MCP app tools, group `projects` (Task 4): projects and the Projects panel folders through src/shared/state.ts
// (addProject ...), src/shared/projectFolders.ts and actions.ts removeProject (its cells are stopped, its AI records dropped).
// `remove` takes a project out of unimux only (never off the disk) and refuses the caller's own project; `open` shows it.
import { normalizeProjectPath } from '../../../shared/platform';
import { hasControlChars } from '../../../shared/pathDrop';
import { addFolder, folderOf, moveTreeItem, projectTree, removeFolder, updateFolder, type TreeTarget } from '../../../shared/projectFolders';
import { PROJECT_COLORS, addProject, findCell, updateProject } from '../../../shared/state';
import type { AppState, Project, ProjectIcon } from '../../../shared/types';
import { dropProject, switchProject } from '../actions';
import { getS, getUi, setUi, update } from '../store';
import type { GroupHandlers, McpAppContext } from './types';

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** A project ID argument; "current" is the caller's own project (as in the notes group). */
export function projectArg(args: Record<string, unknown>, ctx: McpAppContext, key = 'projectId'): string | undefined {
  const id = str(args[key]);
  return id === 'current' ? (ctx.projectId ?? undefined) : id;
}

export function projectOf(s: AppState, id: string | undefined): Project {
  const p = id ? s.projects.find((x) => x.id === id) : undefined;
  if (!p) throw new Error('Project not found. Use projects list for the IDs.');
  return p;
}

/** The emoji icon only: an uploaded image stays in the app (a data URL is no use to an agent). */
const iconText = (icon: ProjectIcon | undefined): string | undefined => (icon?.kind === 'emoji' ? icon.value : undefined);

const folderTarget = (s: AppState, id: string) => {
  const item = projectTree(s).find((i) => i.kind === 'folder' && i.folder.id === id);
  if (!item || item.kind !== 'folder') throw new Error('Folder not found. projects list shows the folders and their IDs.');
  return item;
};

// ── paths ──

const isWindows = () => window.mc.platform === 'win32';
const isAbsolute = (p: string) => (isWindows() ? /^[a-zA-Z]:[\\/]/.test(p) || /^[\\/]{2}[^\\/]/.test(p) : p.startsWith('/'));

/** One clean absolute path: native separators, no "." or ".." parts, no trailing separator (a drive root keeps its). */
export function cleanPath(abs: string): string {
  const win = isWindows();
  const sep = win ? '\\' : '/';
  const unc = win && /^[\\/]{2}[^\\/]/.test(abs);
  const drive = win && !unc ? /^[a-zA-Z]:/.exec(abs)?.[0] : undefined;
  const parts: string[] = [];
  // A UNC path keeps its server and share.
  const keep = unc ? 2 : 0;
  for (const part of (drive ? abs.slice(2) : abs).split(/[\\/]+/)) {
    if (!part || part === '.') continue;
    if (part === '..') { if (parts.length > keep) parts.pop(); continue; }
    parts.push(part);
  }
  return (unc ? sep + sep : drive ? drive.toUpperCase() + sep : '/') + parts.join(sep);
}

/** An absolute path, or one relative to `root` (the project root the field's doc names). */
export function resolvePath(raw: string, root: string | undefined): string {
  const path = raw.trim();
  if (!path || hasControlChars(path)) throw new Error('The path is empty or has control characters.');
  if (isAbsolute(path)) return cleanPath(path);
  if (!root) throw new Error('Give an absolute path (there is no project to resolve a relative one against).');
  return cleanPath(`${root}/${path}`);
}

const kindOf = async (path: string): Promise<'dir' | 'file' | null> => (await window.mc.pathKinds([path]))[0] ?? null;

/** Creates a folder with its missing parents (window.mc.localFs.mkdir, one level at a time as the Files pane does). */
async function ensureFolder(path: string): Promise<void> {
  const missing: string[] = [];
  let at = path;
  for (let depth = 0; ; depth++) {
    const kind = await kindOf(at);
    if (kind === 'dir') break;
    if (kind === 'file') throw new Error(`${at} is a file, not a folder.`);
    const parent = cleanPath(`${at}/..`);
    if (parent === at || depth >= 32) throw new Error(`Could not create ${path}: no existing parent folder.`);
    missing.unshift(at);
    at = parent;
  }
  for (const dir of missing) {
    const made = await window.mc.localFs.mkdir(dir);
    if (!made.ok) throw new Error(`Could not create the folder ${dir} (${made.error}).`);
  }
}

async function needFolder(path: string, create: boolean): Promise<void> {
  const kind = await kindOf(path);
  if (kind === 'dir') return;
  if (kind === 'file') throw new Error(`${path} is a file, not a folder.`);
  if (!create) throw new Error(`The folder ${path} does not exist. Pass createFolder: true to create it.`);
  await ensureFolder(path);
}

const callerRoot = (s: AppState, ctx: McpAppContext) => s.projects.find((p) => p.id === ctx.projectId)?.path;

// ── results ──

function brief(p: Project, s: AppState, ctx: McpAppContext) {
  const icon = iconText(p.icon);
  return {
    projectId: p.id, name: p.name, path: p.path, color: p.color, ...(icon ? { icon } : {}),
    grids: p.tabs.length, cells: p.tabs.reduce((n, t) => n + t.cells.length, 0),
    ...(s.activeProjectId === p.id ? { active: true } : {}),
    ...(ctx.projectId === p.id ? { yours: true } : {}),
    ...(getUi().missingPaths[p.id] ? { pathMissing: true } : {}),
  };
}

/** The caller lives in the project (its own project, or a cell of it): removing it would stop the caller. */
const ownProject = (projectId: string, ctx: McpAppContext) =>
  ctx.projectId === projectId || findCell(getS(), ctx.cellId)?.project.id === projectId;

export const projectsActions: GroupHandlers = {
  list: async (_args, ctx) => {
    const s = getS();
    const tree = projectTree(s);
    // Panel order; each project names its folder.
    const projects = tree.flatMap((i) => (i.kind === 'project'
      ? [brief(i.project, s, ctx)]
      : i.projects.map((p) => ({ ...brief(p, s, ctx), folderId: i.folder.id }))));
    const folders = tree.flatMap((i) => (i.kind === 'folder' ? [{ folderId: i.folder.id, name: i.folder.name, projectIds: i.folder.projectIds }] : []));
    return { projects, folders };
  },

  get: async (args, ctx) => {
    const s = getS();
    const p = projectOf(s, projectArg(args, ctx));
    const folder = folderOf(projectTree(s), p.id);
    return {
      ...brief(p, s, ctx),
      ...(folder ? { folderId: folder.id, folderName: folder.name } : {}),
      activeGridId: p.activeTabId,
      gridList: p.tabs.map((t) => ({ gridId: t.id, name: t.name, cells: t.cells.length })),
      archived: p.archive.map((t) => ({ archivedId: t.id, name: t.name, closedAt: new Date(t.closedAt).toISOString() })),
    };
  },

  create: async (args, ctx) => {
    const s = getS();
    const path = resolvePath(str(args.path) ?? '', callerRoot(s, ctx));
    // Like the UI (actions.ts addProjectFolder): a folder that already is a project is that project.
    const existing = s.projects.find((p) => normalizeProjectPath(p.path) === normalizeProjectPath(path));
    if (existing) return { projectId: existing.id, name: existing.name, path: existing.path, existing: true };
    await needFolder(path, args.createFolder === true);
    const name = (str(args.name) ?? '').trim();
    if (!name) throw new Error('The project needs a name.');
    let projectId = '';
    update((st) => {
      const before = st.activeProjectId;
      const added = addProject(st, { name, path });
      projectId = added.activeProjectId ?? '';
      // The user's view stays where it is (projects open shows the new one); only a first project becomes the active one.
      let next: AppState = before ? { ...added, activeProjectId: before } : added;
      const color = str(args.color);
      const icon = str(args.icon)?.trim();
      if (color) next = updateProject(next, projectId, { color });
      if (icon) next = updateProject(next, projectId, { icon: { kind: 'emoji', value: icon } });
      return next;
    });
    return { projectId, name, path };
  },

  update: async (args, ctx) => {
    const s = getS();
    const p = projectOf(s, projectArg(args, ctx));
    const patch: Parameters<typeof updateProject>[2] = {};
    const name = str(args.name)?.trim();
    if (name !== undefined) {
      if (!name) throw new Error('The project name cannot be empty.');
      patch.name = name;
    }
    const color = str(args.color);
    // "" gives back the colour a new project at its place would get.
    if (color !== undefined) patch.color = color || PROJECT_COLORS[s.projects.indexOf(p) % PROJECT_COLORS.length];
    const icon = str(args.icon)?.trim();
    if (icon !== undefined) patch.icon = icon ? { kind: 'emoji', value: icon } : undefined;
    const rawPath = str(args.path);
    if (rawPath !== undefined) {
      const path = resolvePath(rawPath, p.path);
      if ((await kindOf(path)) !== 'dir') throw new Error(`The folder ${path} does not exist.`);
      patch.path = path;
    }
    if (!Object.keys(patch).length) throw new Error('Nothing to change: give name, color, icon or path.');
    update((st) => updateProject(st, p.id, patch));
    // As the project editor does: a new folder clears the "folder is missing" mark.
    if (patch.path !== undefined) setUi((ui) => {
      const { [p.id]: _, ...missingPaths } = ui.missingPaths;
      return { missingPaths };
    });
    const after = projectOf(getS(), p.id);
    return brief(after, getS(), ctx);
  },

  remove: async (args, ctx) => {
    const p = projectOf(getS(), projectArg(args, ctx));
    if (ownProject(p.id, ctx)) throw new Error('An agent cannot remove its own project.');
    // The user allowed it in the app's dialog already: what actions.ts removeProject does after its own question.
    const cells = p.tabs.flatMap((t) => t.cells.map((c) => c.id));
    dropProject(p.id);
    return { removed: true, projectId: p.id, name: p.name, closedCells: cells.length, note: 'The folder on disk was not touched.' };
  },

  open: async (args, ctx) => {
    const p = projectOf(getS(), projectArg(args, ctx));
    switchProject(p.id);
    return { projectId: p.id, shown: true };
  },

  folderCreate: async (args) => {
    const name = (str(args.name) ?? '').trim();
    if (!name) throw new Error('The folder needs a name.');
    let folderId = '';
    update((st) => { const r = addFolder(st, name); folderId = r.folderId; return r.state; });
    return { folderId, name };
  },

  folderRename: async (args) => {
    const id = str(args.folderId) ?? '';
    folderTarget(getS(), id);
    const name = (str(args.name) ?? '').trim();
    if (!name) throw new Error('The folder name cannot be empty.');
    update((st) => updateFolder(st, id, { name }));
    return { folderId: id, name };
  },

  folderRemove: async (args) => {
    const id = str(args.folderId) ?? '';
    const folder = folderTarget(getS(), id);
    update((st) => removeFolder(st, id));
    return { removed: true, folderId: id, projectsKept: folder.folder.projectIds };
  },

  move: async (args, ctx) => {
    const s = getS();
    const p = projectOf(s, projectArg(args, ctx));
    const tree = projectTree(s);
    const raw = str(args.folderId);
    // No folderId: within its current place; "" the top level.
    const folderId = raw === undefined ? (folderOf(tree, p.id)?.id ?? '') : raw;
    const siblings = folderId
      ? folderTarget(s, folderId).projects.map((x) => x.id)
      : tree.map((i) => (i.kind === 'project' ? i.project.id : i.folder.id));
    const others = siblings.filter((id) => id !== p.id);
    const index = typeof args.index === 'number' ? Math.max(0, Math.min(others.length, Math.trunc(args.index))) : others.length;
    // The same moves as the panel's drag and menu: before a sibling, or at the end of the folder / list.
    const target: TreeTarget = index < others.length
      ? { kind: 'before', id: others[index] }
      : folderId ? { kind: 'into', folderId } : { kind: 'end' };
    update((st) => moveTreeItem(st, p.id, target));
    const after = projectTree(getS());
    const holder = folderOf(after, p.id);
    const at = holder ? holder.projectIds.indexOf(p.id) : after.findIndex((i) => i.kind === 'project' && i.project.id === p.id);
    return { projectId: p.id, folderId: holder?.id ?? null, index: at };
  },
};
