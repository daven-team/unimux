// What the right panel can hold (shared/rightPanel.ts): its tabs and the details over them. `load` brings the content; an entry
// without it is drawn by the view it belongs to (`DetailSlot`, `HistorySlot`), or has nothing to show yet.
// What a detail is asked before it goes (`isDirty`) comes with `showDetail`.
import type { ComponentType } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import type { RightDetailKind, RightTab } from '../../../shared/rightPanel';
import { projectReason, type PanelContext } from '../../../shared/sidebarPanels';
import { DbPanelActions } from '../components/db/DbPanelActions';
import { FilesPanelActions, FilesPanelTitle } from '../components/ExplorerHead';
import { FilesPanel } from '../components/FilesPanel';
import { MonitorPanelActions } from '../components/MonitorPanelActions';
import { SshPanelActions } from '../components/ssh/SshPanelActions';
import { LibraryPanelActions } from '../library/LibraryActions';
import { LibraryPanel } from '../library/LibraryPanel';
import type { IconName } from '../ui/icons/registry';
import { BrowserBadge } from '../browser/BrowserMark';
import { TeamBadge } from './TeamBadge';
// The files use its change letters (.git-letter), so it does not wait for the Git panel.
import '../components/gitPanel.css';

type Loader = () => Promise<{ default: ComponentType }>;

export interface RightTabEntry {
  title: MessageKey;
  icon: IconName;
  component?: ComponentType;
  load?: Loader;
  /** What the head says in the place of the title. */
  head?: ComponentType;
  /** The buttons in the head. */
  actions?: ComponentType;
  /** A count on its icon (it follows the store itself, so the strip does not re-render for it). */
  badge?: ComponentType;
  /** Why it cannot be opened now; null: it can. */
  unavailableReason?: (ctx: PanelContext) => MessageKey | null;
}

export const RIGHT_TABS: Record<RightTab, RightTabEntry> = {
  // Agent mode code is reached only through import(), so CLI-only users never load it.
  agent: { title: 'Ustawienia agenta', icon: 'sliders', load: () => import('../agent/AgentTab') },
  browser: { title: 'Przeglądarka', icon: 'globe', badge: BrowserBadge, load: () => import('../browser/BrowserPanel') },
  files: { title: 'Pliki', icon: 'folder', component: FilesPanel, head: FilesPanelTitle, actions: FilesPanelActions, unavailableReason: projectReason },
  git: { title: 'Git', icon: 'branch', load: () => import('../components/GitPanel').then((m) => ({ default: m.GitPanel })), unavailableReason: projectReason },
  db: { title: 'Bazy danych', icon: 'database', load: () => import('../components/db/DbPanel').then((m) => ({ default: m.DbPanel })), actions: DbPanelActions },
  ssh: { title: 'SSH', icon: 'terminal', load: () => import('../components/ssh/SshPanel').then((m) => ({ default: m.SshPanel })), actions: SshPanelActions },
  monitor: { title: 'Monitor', icon: 'monitor', load: () => import('../components/MonitorPanel').then((m) => ({ default: m.MonitorPanel })), actions: MonitorPanelActions },
  history: { title: 'Historia', icon: 'history' },
  library: { title: 'Biblioteka', icon: 'library', component: LibraryPanel, actions: LibraryPanelActions },
  team: { title: 'Zadania', icon: 'checklist', badge: TeamBadge, load: () => import('../components/AutomationPanel').then((m) => ({ default: m.AutomationPanel })) },
};

/** What a tab is called now, wherever its name stands. */
export const tabTitle = (tab: RightTab, isGroupChat: boolean): MessageKey => (tab === 'agent' && isGroupChat ? 'Ustawienia grupy' : RIGHT_TABS[tab].title);

export interface RightDetailEntry {
  load?: Loader;
  /** It may take the place of the work ("Większy"). */
  canGrow?: true;
}

export const RIGHT_DETAILS: Record<RightDetailKind, RightDetailEntry> = {
  dbValue: { load: () => import('../components/db/ValueDetail'), canGrow: true },
  dbConnection: { load: () => import('../components/db/DbConnectionDetail') },
  redisKey: { canGrow: true },
  sshHost: { load: () => import('../components/ssh/HostForms').then((m) => ({ default: m.HostDetail })) },
  sshKey: { load: () => import('../components/ssh/KeyDetail').then((m) => ({ default: m.KeyDetail })) },
  sshIdentity: { load: () => import('../components/ssh/IdentityForms').then((m) => ({ default: m.IdentityDetail })) },
  sshKnownHosts: { load: () => import('../components/ssh/KnownHostsDetail').then((m) => ({ default: m.KnownHostsDetail })) },
  // A side question: `owner` is the work of the chat, `id` its thread.
  aside: { load: () => import('../agent/aside/AsidePanel') },
  // The form of an automation, drawn by its page (routines/RoutineEditor.tsx).
  routine: {},
};
