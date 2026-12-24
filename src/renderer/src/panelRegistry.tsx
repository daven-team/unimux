// The panels the left rail can switch between. To add one (SSH terminal, Git ...): write its component and add one entry here;
// the rail, the keyboard handling and the resolving of a stored or unknown id come from shared/sidebarPanels.ts.
// 1.3.0: every entry is a page of `RAIL_PAGES` (same id, `kind: 'view'` exactly for the entries with `opensView` or `view`);
// which tiles the rail shows comes from the user's pins (`settings.railPins`), the rest sit in the "..." menu. A page id
// without an entry here is not shown at all, so each plan appends its page's entry when the page exists.
//   id               stable identifier, the rail page id (also what `ui.sidebarView` holds)
//   label            Polish translation key, shown as tile tooltip, accessible name and panel title
//   icon             tile icon (20px, a name of ui/icons/registry.ts)
//   component        the panel content; it fills the column to the right of the rail (absent for a tile that opens a view)
//   opensView        optional: the tile opens a view in the main area instead of a panel; onActivate is what it does
//   view             optional: a view page's main-area content (RailViewHost renders it; opened with openRailView)
//   available        optional: false hides the tile altogether (platform)
//   unavailableReason optional: the tile is shown but disabled, with this reason as its tooltip
//   toggle           optional (1.3.0): the page lives outside the side panel (the Library in the right column); the tile runs
//                    `onActivate` and looks pressed while `active` says so, the side panel stays as it is
import type { ComponentType, ReactNode } from 'react';
import type { MessageKey } from '../../shared/i18n';
import { gitPanelReason, type PanelContext, type PanelDef } from '../../shared/sidebarPanels';
import { FilesPanel } from './components/FilesPanel';
import { WaitingBadge, WaitingPanel } from './components/WaitingPanel';
import type { PanelResizeProps } from './components/PanelResizeHandle';
import { LazyScreen } from './components/LazyScreen';
import { ProjectsPanel, ProjectsPanelActions } from './components/ProjectsPanel';
import { BoardBadge } from './agent/BoardBadge';
import { ApprovalsBadge } from './routines/ApprovalsBadge';
import { openSshView } from './ssh';
import { Icon } from './ui/Icon';
import { showLibrary } from './library/libraryUi';
import './components/gitPanel.css';

export interface PanelProps { resize: PanelResizeProps }

// The Git panel (history, graph, changes) loads when it is first opened: it is not needed at startup. Its styles stay in
// the main bundle (imported above): the Files tree uses the same change letters (.git-letter).
const loadGitPanel = () => import('./components/GitPanel').then((m) => ({ default: m.GitPanel }));
function GitPanelLazy() { return <LazyScreen load={loadGitPanel} panel />; }
// The database panel (1.0.0) loads when it is first opened.
const loadDbPanel = () => import('./components/db/DbPanel').then((m) => ({ default: m.DbPanel }));
function DbPanelLazy() { return <LazyScreen load={loadDbPanel} panel />; }
// The Monitor panel (1.0.6) loads when it is first opened.
const loadMonitorPanel = () => import('./components/MonitorPanel').then((m) => ({ default: m.MonitorPanel }));
function MonitorPanelLazy() { return <LazyScreen load={loadMonitorPanel} panel />; }
// 1.3.0: the home panel of Agent mode. Agent mode code is reached only through import(), so CLI-only users never load it.
const loadAgentList = () => import('./agent/AgentList').then((m) => ({ default: m.AgentList }));
function AgentListLazy() { return <LazyScreen load={loadAgentList} panel />; }
// The threads board: chat threads and CLI cells by what they need from the user, a view in both modes.
const loadThreadsBoard = () => import('./agent/ThreadsBoard').then((m) => ({ default: m.ThreadsBoard }));
function ThreadsBoardLazy() { return <LazyScreen load={loadThreadsBoard} />; }
// 1.3.0 (behind the `usageLedger` switch): the Usage page, a view in the main area (spec 5.6.5).
const loadUsagePage = () => import('./usage/UsagePage');
function UsagePageLazy() { return <LazyScreen load={loadUsagePage} />; }
// 1.3.0 (behind the `dashboard` switch): the Dashboard, a view in the main area with the cards agents add.
const loadDashboard = () => import('./dashboard/DashboardView');
function DashboardLazy() { return <LazyScreen load={loadDashboard} />; }
// 1.3.0 (Agent mode): the skills, a view in the main area.
const loadSkillsPage = () => import('./catalog/SkillsPage');
function SkillsPageLazy() { return <LazyScreen load={loadSkillsPage} />; }
// 1.3.0 (Agent mode): ready agents, skills, prompts and workflows, a view in the main area.
const loadGallery = () => import('./starterGallery/GalleryPage');
function GalleryLazy() { return <LazyScreen load={loadGallery} />; }
// 1.3.0: the user's own MCP servers, a view in the main area.
const loadMcpServers = () => import('./catalog/McpServersPage');
function McpServersLazy() { return <LazyScreen load={loadMcpServers} />; }
// 1.3.0 (Agent mode): the routines, a view in the main area.
const loadSchedule = () => import('./routines/SchedulePage');
function ScheduleLazy() { return <LazyScreen load={loadSchedule} />; }
// 1.3.0 (Agent mode): the workflows, a view in the main area.
const loadWorkflows = () => import('./routines/WorkflowsPage');
function WorkflowsLazy() { return <LazyScreen load={loadWorkflows} />; }
const TUsage = () => <Icon name="usage" size={20} />;
const TDashboard = () => <Icon name="dashboard" size={20} />;
const TSkills = () => <Icon name="skills" size={20} />;
const TGallery = () => <Icon name="layout" size={20} />;
const TAgents = () => <Icon name="agent" size={20} />;
const TThreads = () => <Icon name="threads" size={20} />;
const TMcpServers = () => <Icon name="server" size={20} />;
const TSchedule = () => <Icon name="schedule" size={20} />;
const TWorkflows = () => <Icon name="workflows" size={20} />;

export interface SidebarPanel extends Omit<PanelDef, 'unavailableReason'> {
  label: MessageKey;
  icon: () => ReactNode;
  /** The panel content next to the rail; absent for a tile that opens a view (`opensView`). */
  component?: ComponentType<PanelProps>;
  /** What a view tile does when clicked (absent: it brings `view` to the front with openRailView). */
  onActivate?: () => void;
  /** 1.3.0: a view page's content in the main area, rendered by RailViewHost while `ui.railView` names the page. */
  view?: ComponentType;
  unavailableReason?: (ctx: PanelContext) => MessageKey | null;
  /** 1.0.9: a count on the tile and in the row of the "..." menu (it follows the store itself, so the rail does not re-render for it). */
  badge?: ComponentType;
  /** 1.2.5: icon buttons at the right of the panel title (shown while the pointer is over the panel, like Cursor's Explorer). */
  actions?: ComponentType;
}

/** The Library tile (rail page `library`, contract 13): it opens and closes the right column, it never fills the side panel. */
function TLibrary() { return <Icon name="library" size={20} />; }
const TProjects = () => <Icon name="projects" size={20} />;
const TFiles = () => <Icon name="folder" size={20} />;
const TGit = () => <Icon name="branch" size={20} />;
const TDatabase = () => <Icon name="database" size={20} />;
const TTerminal = () => <Icon name="terminal" size={20} />;
const TMonitor = () => <Icon name="monitor" size={20} />;
const TWaiting = () => <Icon name="bell" size={20} />;

export const SIDEBAR_PANELS: readonly SidebarPanel[] = [
  { id: 'projects', label: 'Projekty', icon: TProjects, component: ProjectsPanel, actions: ProjectsPanelActions },
  { id: 'files', label: 'Pliki', icon: TFiles, component: FilesPanel, unavailableReason: (ctx) => (ctx.hasProject ? null : 'Najpierw dodaj projekt') },
  // Git needs a project that is a repository (the tile is disabled, with the reason as its tooltip, otherwise). SSH: opens the SSH view in the main area (W3).
  { id: 'git', label: 'Git', icon: TGit, component: GitPanelLazy, unavailableReason: gitPanelReason },
  { id: 'db', label: 'Bazy danych', icon: TDatabase, component: DbPanelLazy },
  { id: 'ssh', label: 'SSH', icon: TTerminal, opensView: true, onActivate: () => openSshView() },
  // What loads the computer: samples only while it is open (1.0.6).
  { id: 'monitor', label: 'Monitor', icon: TMonitor, component: MonitorPanelLazy },
  // Monitor and "Czeka na Ciebie" are unpinned by default (1.0.9); the "..." menu or Settings > Ogólne pins them.
  // 1.0.9: every cell that needs you (a question, a permission, an error, a turn you have not seen), across grids and windows.
  { id: 'waiting', label: 'Czeka na Ciebie', icon: TWaiting, component: WaitingPanel, badge: WaitingBadge },
  { id: 'agents', label: 'Agenci', icon: TAgents, component: AgentListLazy },
  // 1.3.0 (behind the `library` switch): notes and prompts in the right column, next to the terminals (spec 5.7).
  { id: 'library', label: 'Biblioteka', icon: TLibrary, available: (ctx) => ctx.features?.library === true, toggle: { onActivate: () => showLibrary(null), active: (s) => s.libraryOpen } },
  { id: 'usage', label: 'Użycie', icon: TUsage, view: UsagePageLazy, available: (ctx) => ctx.features?.usageLedger === true },
  { id: 'dashboard', label: 'Pulpit', icon: TDashboard, view: DashboardLazy, available: (ctx) => ctx.features?.dashboard === true },
  { id: 'threads', label: 'Wątki', icon: TThreads, view: ThreadsBoardLazy, badge: BoardBadge, available: (ctx) => ctx.features?.agentMode === true },
  { id: 'skills', label: 'Umiejętności', icon: TSkills, view: SkillsPageLazy, available: (ctx) => ctx.features?.agentMode === true },
  { id: 'gallery', label: 'Galeria', icon: TGallery, view: GalleryLazy, available: (ctx) => ctx.features?.agentMode === true },
  { id: 'mcpServers', label: 'Serwery MCP', icon: TMcpServers, view: McpServersLazy },
  { id: 'schedule', label: 'Harmonogram', icon: TSchedule, view: ScheduleLazy, available: (ctx) => ctx.features?.agentMode === true },
  { id: 'workflows', label: 'Przepływy pracy', icon: TWorkflows, view: WorkflowsLazy, badge: ApprovalsBadge, available: (ctx) => ctx.features?.agentMode === true },
];
