// 1.2.8 MCP app tools, group `grids` (Task 4): `list` (every project's grids with their cells: ids, names, profiles, roles,
// SSH host labels; no secrets), `open` (shows the grid), `restore` (an archived grid from History).
import { getProfile } from '../../../shared/state';
import type { AppState, Cell, Project, Tab } from '../../../shared/types';
import { restoreArchived, selectTab } from '../actions';
import { getS } from '../store';
import { projectArg, projectOf } from './projects';
import type { GroupHandlers } from './types';

/** The newest History entries listed per project (History keeps up to 50; projects get lists them all). */
const ARCHIVED_SHOWN = 10;

/** A cell as an agent needs it: an SSH cell names its host by label and ID only (address, user and keys stay out). */
function cellOf(s: AppState, c: Cell) {
  const host = c.ssh ? s.sshHosts.find((h) => h.id === c.ssh?.hostId) : undefined;
  return {
    cellId: c.id,
    name: c.name?.trim() || getProfile(s, c.profileId).name,
    profileId: c.profileId,
    ...(c.role ? { role: c.role } : {}),
    ...(c.ssh ? { sshHostId: c.ssh.hostId, ...(host ? { hostLabel: host.label } : {}) } : {}),
  };
}

const gridOf = (s: AppState, p: Project, t: Tab) => ({
  gridId: t.id,
  projectId: p.id,
  name: t.name,
  ...(p.activeTabId === t.id ? { active: true } : {}),
  cells: t.cells.map((c) => cellOf(s, c)),
});

function findGrid(s: AppState, gridId: string): { project: Project; tab: Tab } {
  for (const project of s.projects) {
    const tab = project.tabs.find((t) => t.id === gridId);
    if (tab) return { project, tab };
  }
  if (s.projects.some((p) => p.archive.some((t) => t.id === gridId))) {
    throw new Error(`That grid is closed (in History). Restore it with grids restore, archivedId "${gridId}".`);
  }
  throw new Error('Grid not found. Use grids list for the IDs.');
}

export const gridsActions: GroupHandlers = {
  list: async (args, ctx) => {
    const s = getS();
    const only = projectArg(args, ctx);
    const projects = only ? [projectOf(s, only)] : s.projects;
    return {
      grids: projects.flatMap((p) => p.tabs.map((t) => gridOf(s, p, t))),
      archived: projects.flatMap((p) => p.archive.slice(0, ARCHIVED_SHOWN).map((t) => ({
        archivedId: t.id, projectId: p.id, name: t.name, cells: t.cells.length, closedAt: new Date(t.closedAt).toISOString(),
      }))),
    };
  },

  open: async (args) => {
    const { project, tab } = findGrid(getS(), typeof args.gridId === 'string' ? args.gridId : '');
    // The strip's click: the grid's project becomes the active one, a grid in its own window brings that window up.
    selectTab(project.id, tab);
    return { gridId: tab.id, projectId: project.id, shown: true };
  },

  restore: async (args) => {
    const id = typeof args.archivedId === 'string' ? args.archivedId : '';
    const s = getS();
    const project = s.projects.find((p) => p.archive.some((t) => t.id === id));
    if (!project) {
      if (s.projects.some((p) => p.tabs.some((t) => t.id === id))) throw new Error('That grid is already open. Show it with grids open.');
      throw new Error('Archived grid not found. grids list shows the newest ones per project, projects get all of a project.');
    }
    // History's "Przywróć": the grid comes back as it was closed (same ID) and is shown.
    restoreArchived(project.id, id);
    const after = getS().projects.find((p) => p.id === project.id);
    const tab = after?.tabs.find((t) => t.id === id);
    if (!after || !tab) throw new Error('The grid could not be restored.');
    return gridOf(getS(), after, tab);
  },
};
