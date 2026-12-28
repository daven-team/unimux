// The one panel on the right (1.3.0): "about this thing, or to put into this". Which tabs the work in front has, which of them
// and which detail show, and which side the tools live on: on the left stands who the user talks to, on the right what they work
// with, so in Agent mode every tool is a tab here. Pure; the state is kept by shell/rightPanelStore.ts.
import type { AppMode } from './appMode';

export type RightTab = 'agent' | HomeTool | 'history' | 'library' | 'team';
export type RightDetailKind = 'dbValue' | 'dbConnection' | 'redisKey' | 'sshHost' | 'sshKey' | 'sshIdentity' | 'sshKnownHosts';
/** A thing that is new is made in the work, in a tab of the strip (shell/formRegistry.tsx). */
export type NewFormKind = 'dbConnection' | 'sshHost' | 'sshKey' | 'sshIdentity';

/** One thing shown on top of the tabs. */
export interface RightDetail {
  kind: RightDetailKind;
  /** The work it belongs to (`workKeyOf`): it goes away with it and is back with it. `ANY_WORK`: it was opened from the left panel. */
  owner: string;
  id: string;
  title: string;
}
export const ANY_WORK = '';

export interface RightWork {
  mode: AppMode;
  /** A chat is open in Agent mode, also behind a file or a table. */
  chat: boolean;
  /** An SQL editor is in front. */
  sql: boolean;
  /** The team of the grid has a task or a message. */
  team: boolean;
  /** The Library exists here (its switch is on, and this is the main window). */
  library: boolean;
}

/** The tools of the project and of the computer. */
export type HomeTool = 'files' | 'git' | 'db' | 'ssh' | 'monitor';
export const HOME_TOOLS: readonly HomeTool[] = ['files', 'git', 'db', 'ssh', 'monitor'];
export const isHomeTool = (id: string): id is HomeTool => (HOME_TOOLS as readonly string[]).includes(id);

/**
 * The tabs of the work in front, in their order; the first is what the panel opens with. In Agent mode they are the strip at the
 * right edge, where a tool keeps its place: what only some work has stands at the ends.
 */
export function tabsFor({ mode, chat, sql, team, library }: RightWork): RightTab[] {
  if (mode === 'agent') return [...(chat ? ['agent' as const] : []), ...HOME_TOOLS, ...(library ? ['library' as const] : []), ...(sql ? ['history' as const] : [])];
  return [...(sql ? ['history' as const] : []), ...(library ? ['library' as const] : []), ...(team ? ['team' as const] : [])];
}

/** The tools have one home per mode: the right panel in Agent mode, where the agents have the left one, and the left panel in CLI. */
export const homeOf = (tool: string, mode: AppMode): 'left' | 'right' => (isHomeTool(tool) && mode === 'agent' ? 'right' : 'left');

export interface RightState {
  /** The chosen tab; a work without it shows the Library, if that was open, else nothing, and the tab is back with a work that has it. */
  tab: Exclude<RightTab, 'library'> | null;
  /** `AppState.libraryOpen`: the panel is open on the Library, maybe under another tab. */
  library: boolean;
  /** At most one per work, by its key. */
  details: Readonly<Record<string, RightDetail>>;
  /** The user put the panel away with all it holds; its button brings it back as it was. */
  isHidden?: boolean;
}

export function openTab(state: RightState, tab: RightTab): RightState {
  return tab === 'library' ? { ...state, tab: null, library: true } : { ...state, tab };
}

export function showDetail(state: RightState, detail: RightDetail): RightState {
  return { ...state, details: { ...state.details, [detail.owner]: detail } };
}

export function closeDetail(state: RightState, owner: string): RightState {
  if (!(owner in state.details)) return state;
  const { [owner]: _closed, ...details } = state.details;
  return { ...state, details };
}

/** Closes the tabs; a detail is asked about and closed before (`closeDetail`). */
export function closeTabs(state: RightState): RightState {
  return { ...state, tab: null, library: false };
}

export interface RightView {
  tabs: RightTab[];
  tab: RightTab | null;
  detail: RightDetail | null;
  /** Not while a page is in front, nor once it was put away: then the panel steps aside with what it holds. */
  isOpen: boolean;
}

/**
 * What the panel holds. `workKey`: the work in front. `page`: a page that takes the whole width, or null; `pageRight`: the page
 * beside which the user called the panel back, for as long as that page is open: there it has the Library alone.
 */
export function rightView(state: RightState, work: RightWork, workKey: string, page: string | null, pageRight: string | null): RightView {
  if (page !== null && pageRight === page && work.library) return { tabs: ['library'], tab: 'library', detail: null, isOpen: true };
  const tabs = tabsFor(work);
  const tab = state.tab !== null && tabs.includes(state.tab) ? state.tab : state.library && tabs.includes('library') ? 'library' : null;
  const detail = state.details[workKey] ?? state.details[ANY_WORK] ?? null;
  return { tabs, tab, detail, isOpen: page === null && !state.isHidden && (tab !== null || detail !== null) };
}
