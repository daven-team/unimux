// What the rail on the left can open: the two lists the user works from (projects in CLI mode, agents in Agent mode) and the
// pages. Every entry is a page of `RAIL_PAGES` (shared/sidebarPanels.ts, same id; `kind: 'view'` exactly for the entries with
// `view`); which tiles the rail shows comes from the user's pins (`settings.railPins`), the rest sit in the "..." menu. A page
// id without an entry here is not shown at all.
//   id               stable identifier, the rail page id
//   label            Polish translation key, shown as tile tooltip, accessible name and panel title
//   icon             tile icon (20px, a name of ui/icons/registry.ts)
//   component        the panel content of a list; it fills the column to the right of the rail
//   view             a page's main-area content (RailViewHost renders it; opened with openRailView)
//   available        optional: false hides the tile altogether
// The tools (files, Git, databases, SSH, Monitor, Library) are not here: they stand in the right panel (shell/rightRegistry.tsx).
import type { ComponentType, ReactNode } from 'react';
import type { MessageKey } from '../../shared/i18n';
import type { PanelDef } from '../../shared/sidebarPanels';
import { AgentListActions, AgentListTitle } from './agent/AgentListHead';
import { NeedsBadge } from './agent/NeedsBadge';
import type { PanelResizeProps } from './components/PanelResizeHandle';
import { warm, type LazyPart, type Loader } from './components/lazyPart';
import { LazyScreen } from './components/LazyScreen';
import { ProjectsPanel, ProjectsPanelActions } from './components/ProjectsPanel';
import { ApprovalsBadge } from './routines/ApprovalsBadge';
import { Icon } from './ui/Icon';

export interface PanelProps { resize: PanelResizeProps }

/** A part whose code loads on demand. `warm` loads it ahead: the pointer on its tile is there a moment before the click. */
const onDemand = (load: Loader, panel?: boolean): LazyPart => Object.assign(() => <LazyScreen load={load} panel={panel} />, { warm: () => warm(load) });
// 1.3.0: the home panel of Agent mode. Agent mode code is reached only through import(), so CLI-only users never load it.
export const AgentListLazy = onDemand(() => import('./agent/AgentList').then((m) => ({ default: m.AgentList })), true);
// 1.3.0 (behind the `usageLedger` switch): the Usage page, a view in the main area (spec 5.6.5).
const UsagePageLazy = onDemand(() => import('./usage/UsagePage'));
// 1.3.0 (behind the `dashboard` switch): the Dashboard, a view in the main area with the cards agents add.
const DashboardLazy = onDemand(() => import('./dashboard/DashboardView'));
// 1.3.0 (Agent mode): the agents and skills, the user's own and the ready ones, a view in the main area.
const ReadyPageLazy = onDemand(() => import('./catalog/readyPage/ReadyPage'));
// 1.3.0: the user's own MCP servers, a view in the main area.
const McpServersLazy = onDemand(() => import('./catalog/McpServersPage'));
// 1.3.0 (Agent mode): what runs by itself, a view in the main area.
const AutomationsLazy = onDemand(() => import('./routines/AutomationsPage'));
// 1.3.1 (Agent mode): the files of all chats, a view in the main area.
const AgentFilesLazy = onDemand(() => import('./agentFiles/AgentFilesPage'));
// 1.3.1 (Agent mode): work to give away and the threads of all agents, a view in the main area.
const ThreadsLazy = onDemand(() => import('./threads/ThreadsPage').then((m) => ({ default: m.ThreadsPage })));
const TThreads = () => <Icon name="threads" size={20} />;
const TUsage = () => <Icon name="usage" size={20} />;
const TDashboard = () => <Icon name="dashboard" size={20} />;
const TSkills = () => <Icon name="skills" size={20} />;
const TAgents = () => <Icon name="agent" size={20} />;
const TMcpServers = () => <Icon name="server" size={20} />;
const TWorkflows = () => <Icon name="workflows" size={20} />;
const TAgentFiles = () => <Icon name="file" size={20} />;

export interface SidebarPanel extends PanelDef {
  label: MessageKey;
  icon: () => ReactNode;
  /** The panel content next to the rail; absent for a page. */
  component?: ComponentType<PanelProps>;
  /** 1.3.0: a page's content in the main area, rendered by RailViewHost while `ui.railView` names the page. */
  view?: LazyPart;
  /** 1.0.9: a count on the tile and in the row of the "..." menu (it follows the store itself, so the rail does not re-render for it). */
  badge?: ComponentType;
  /** 1.2.5: icon buttons at the right of the panel title (shown while the pointer is over the panel, like Cursor's Explorer). */
  actions?: ComponentType;
  /** 1.3.0: what stands in the head of the panel in the place of its label (the project of the list of agents). */
  title?: ComponentType;
}

const TProjects = () => <Icon name="projects" size={20} />;

export const SIDEBAR_PANELS: readonly SidebarPanel[] = [
  { id: 'projects', label: 'Projekty', icon: TProjects, component: ProjectsPanel, actions: ProjectsPanelActions, badge: NeedsBadge },
  { id: 'agents', label: 'Agenci', icon: TAgents, component: AgentListLazy, title: AgentListTitle, actions: AgentListActions, badge: NeedsBadge },
  { id: 'threads', label: 'Wątki', icon: TThreads, view: ThreadsLazy, available: (ctx) => ctx.features?.agentMode === true },
  { id: 'usage', label: 'Użycie', icon: TUsage, view: UsagePageLazy, available: (ctx) => ctx.features?.usageLedger === true },
  { id: 'dashboard', label: 'Pulpit', icon: TDashboard, view: DashboardLazy, available: (ctx) => ctx.features?.dashboard === true },
  { id: 'skills', label: 'Agenci i umiejętności', icon: TSkills, view: ReadyPageLazy, available: (ctx) => ctx.features?.agentMode === true },
  { id: 'mcpServers', label: 'Własne narzędzia', icon: TMcpServers, view: McpServersLazy },
  { id: 'workflows', label: 'Automatyzacje', icon: TWorkflows, view: AutomationsLazy, badge: ApprovalsBadge, available: (ctx) => ctx.features?.agentMode === true },
  { id: 'agentFiles', label: 'Pliki agentów', icon: TAgentFiles, view: AgentFilesLazy, available: (ctx) => ctx.features?.agentMode === true },
];
