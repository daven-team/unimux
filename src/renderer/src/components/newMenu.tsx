/** The one menu of everything new: the plus after the tabs and the plus of a grid in its own window. */
import { profileAvailable } from '../../../shared/cliStatus';
import { MAX_CELLS } from '../../../shared/layout';
import { activeProject, activeTab } from '../../../shared/state';
import type { Profile, Project } from '../../../shared/types';
import { addAgent, offerInstall } from '../actions';
import { cellAgents, startAgentInCell, type CellAgent } from '../catalog/agentCells';
import { featureOn } from '../features';
import { tr } from '../i18n';
import { shortcutText } from '../shortcuts';
import { sshHostMenuItems } from '../ssh';
import { getS, getUi, setUi } from '../store';
import { newGridFromTemplateItems } from '../templates';
import { openMenuAt } from '../ui/ContextMenu';
import type { MenuItem } from '../ui/types';
import { detachedId } from '../windowRole';
import { agentFace, cliProfiles, profileLabel, profileMark } from './starters';

/** The own agents the menu names itself; the rest is behind one row. */
const OWN_SHOWN = 4;
const FACE_PX = 20;
/** The menu does not wait longer to learn whether the project is a Git repository. */
const REPO_WAIT_MS = 400;

const LINE: MenuItem = { separator: true };

export interface NewMenuSources {
  project: Project;
  /** The user's agents that run in a cell. */
  agents: readonly CellAgent[];
  /** Undefined while nobody knows. */
  isRepo: boolean | undefined;
}

/** One whose program is missing offers to install it; it starts nothing. */
function profileItem(profile: Profile, isFull: boolean, inWorktree = false): MenuItem {
  const isInstalled = profileAvailable(profile, getUi().cliStatus);
  const { name, hint } = profileLabel(profile, tr);
  const isLast = profile.id === getS().settings.lastProfileId && !inWorktree;
  return {
    id: `${inWorktree ? 'worktree' : 'profile'}-${profile.id}`,
    label: name,
    media: profileMark(profile),
    shortcut: isInstalled ? (isLast && shortcutText('agent.add')) || hint : tr('Zainstaluj'),
    disabled: isFull && isInstalled,
    onSelect: () => {
      if (isInstalled) void addAgent(profile.id, inWorktree);
      else if (profile.cli !== 'shell') offerInstall(profile.cli);
    },
  };
}

export function newMenuItems({ project, agents, isRepo }: NewMenuSources): MenuItem[] {
  const isFull = (activeTab(project)?.cells.length ?? 0) >= MAX_CELLS;
  const clis = cliProfiles();
  const installed = clis.filter((p) => profileAvailable(p, getUi().cliStatus));
  const shells = getS().profiles.filter((p) => p.cli === 'shell');
  const own = agents.map(({ agentRef, name, place }): MenuItem => ({
    id: agentRef, label: name, shortcut: place, media: agentFace(agentRef, FACE_PX), disabled: isFull, testId: 'new-menu-agent',
    onSelect: () => void startAgentInCell(agentRef, project.id),
  }));
  // Without a host the row makes one. The hosts have their page in the main window only.
  const hosts = sshHostMenuItems().filter((item) => detachedId === null || !('id' in item) || item.id.startsWith('ssh-host-'));
  const hasHosts = getS().sshHosts.length > 0;
  const templates = newGridFromTemplateItems(project.id);

  return [
    ...(isFull ? [{ header: tr('Siatka jest pełna ({count})', { count: MAX_CELLS }) }] : []),
    ...clis.map((p) => profileItem(p, isFull)),
    ...own.slice(0, OWN_SHOWN),
    ...(own.length > OWN_SHOWN ? [{ id: 'more-agents', label: tr('Więcej agentów'), icon: 'agent' as const, disabled: isFull, testId: 'new-menu-more-agents', submenu: own.slice(OWN_SHOWN) }] : []),
    ...shells.map((p) => profileItem(p, isFull)),
    ...(hasHosts ? [{ id: 'ssh', label: tr('Serwer SSH'), icon: 'server' as const, disabled: isFull, testId: 'new-menu-ssh', submenu: hosts }] : hosts),
    // A copy that cannot be made says so itself.
    ...(isRepo !== false && installed.length > 0 ? [LINE, {
      id: 'worktree', label: tr('W osobnej kopii projektu'), icon: 'branch' as const, disabled: isFull, testId: 'new-menu-worktree',
      submenu: installed.map((p) => profileItem(p, isFull, true)),
    }] : []),
    // A window of one grid opens no others.
    ...(detachedId === null ? [
      LINE,
      { id: 'new-grid', label: `${tr('Nowa siatka')}…`, icon: 'grid' as const, shortcut: shortcutText('grid.new') || undefined, testId: 'new-menu-grid', onSelect: () => setUi({ modal: { kind: 'grid', projectId: project.id } }) },
      ...(templates.length > 0 ? [{ id: 'templates', label: tr('Z szablonu'), icon: 'copy' as const, testId: 'new-menu-templates', submenu: templates }] : []),
    ] : []),
  ];
}

/** By the path of the project. */
const lastRepo = new Map<string, boolean>();

/** Whether it is a repository, now; a slow answer is for the next menu. */
async function readRepo(path: string): Promise<boolean | undefined> {
  const read = window.mc.isGitRepo(path).then((isRepo) => { lastRepo.set(path, isRepo); }, () => undefined);
  await Promise.race([read, new Promise((resolve) => { setTimeout(resolve, REPO_WAIT_MS); })]);
  return lastRepo.get(path);
}

/** Opens it under the plus. */
export async function openNewMenu(button: HTMLElement): Promise<void> {
  const project = activeProject(getS());
  if (!project) return;
  const [agents, isRepo] = await Promise.all([featureOn('agentMode') ? cellAgents(project.id) : [], readRepo(project.path)]);
  openMenuAt(button, newMenuItems({ project, agents, isRepo }));
}
