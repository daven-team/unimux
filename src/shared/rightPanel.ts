// The one panel on the right (1.3.0). One rule for both modes: on the left stands what the user works on (the agents, or the
// projects and their grids), on the right what they work with, so every tool is a tab here. Which tabs the work in front has,
// and which of them and which detail show. Pure; the state is kept by shell/rightPanelStore.ts.

export type RightTab = 'agent' | 'browser' | HomeTool | 'history' | 'library' | 'team';
export type RightDetailKind = 'dbValue' | 'dbConnection' | 'redisKey' | 'sshHost' | 'sshKey' | 'sshIdentity' | 'sshKnownHosts' | 'aside' | 'routine';
/** A thing that is new is made in the work, in a tab of the strip (shell/formRegistry.tsx). */
export type NewFormKind = 'dbConnection' | 'sshHost' | 'sshKey' | 'sshIdentity';

/** One thing shown on top of the tabs. */
export interface RightDetail {
  kind: RightDetailKind;
  /** The work it belongs to (`workKeyOf`): it goes away with it and is back with it. `ANY_WORK`: it was opened from the list of a tool. */
  owner: string;
  id: string;
  title: string;
}
export const ANY_WORK = '';
/** The owner of a detail that belongs to a page (a rail view): it shows beside that page alone. */
export const pageKey = (page: string): string => `page:${page}`;

export interface RightWork {
  /** The window has the tools: the main one. */
  tools: boolean;
  /** A chat of Agent mode is open, also behind a file or a table. */
  chat: boolean;
  /** The browser exists here (its switch is on), and a chat is open to have one. */
  browser: boolean;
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

/** The tabs that every work has: they are always there, first and in the same place, whatever the mode and the work. */
const STEADY_TABS: readonly RightTab[] = [...HOME_TOOLS, 'library'];
export const isSteadyTab = (tab: RightTab): boolean => STEADY_TABS.includes(tab);

/** The tabs of the work in front, in the order of their icons at the right edge. What only some work has stands after the rest, so no icon ever moves. */
export function tabsFor({ tools, chat, browser, sql, team, library }: RightWork): RightTab[] {
  return [
    ...(tools ? HOME_TOOLS : []), ...(library ? ['library' as const] : []),
    ...(chat ? ['agent' as const] : []), ...(browser ? ['browser' as const] : []), ...(team ? ['team' as const] : []), ...(sql ? ['history' as const] : []),
  ];
}

export interface RightState {
  /** The chosen tab; a work without it shows the Library, if that was open, else nothing, and the tab is back with a work that has it. */
  tab: Exclude<RightTab, 'library'> | null;
  /** `AppState.libraryOpen`: the panel is open on the Library, maybe under another tab. */
  library: boolean;
  /** At most one per work, by its key. */
  details: Readonly<Record<string, RightDetail>>;
  /** The user put the panel away with all it holds; its button brings it back as it was. */
  isHidden?: boolean;
  /** It was opened with nothing chosen: beside a chat it offers what can be opened here (shell/RightStart.tsx). */
  isStart?: boolean;
}

export function openTab(state: RightState, tab: RightTab): RightState {
  return tab === 'library' ? { ...state, tab: null, library: true, isStart: false } : { ...state, tab, isStart: false };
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
  return { ...state, tab: null, library: false, isStart: false };
}

export interface RightView {
  tabs: RightTab[];
  tab: RightTab | null;
  detail: RightDetail | null;
  /** Nothing is open in it, and it says what could be. */
  isStart: boolean;
  /** Not while a page is in front, nor once it was put away: then the panel steps aside with what it holds. */
  isOpen: boolean;
}

/**
 * What the panel holds. `workKey`: the work in front. `page`: a page that takes the whole width, or null; `pageRight`: the page
 * beside which the user called the panel back, for as long as that page is open: there it has the Library and what the page opened itself.
 */
export function rightView(state: RightState, work: RightWork, workKey: string, page: string | null, pageRight: string | null): RightView {
  if (page !== null) {
    const tabs: RightTab[] = work.library ? ['library'] : [];
    const tab = pageRight === page && work.library ? 'library' : null;
    const detail = state.details[pageKey(page)] ?? null;
    if (tab !== null || detail !== null) return { tabs, tab, detail, isStart: false, isOpen: true };
  }
  const tabs = tabsFor(work);
  const tab = state.tab !== null && tabs.includes(state.tab) ? state.tab : state.library && tabs.includes('library') ? 'library' : null;
  const detail = state.details[workKey] ?? state.details[ANY_WORK] ?? null;
  const isStart = state.isStart === true && work.chat && tab === null && detail === null;
  return { tabs, tab, detail, isStart, isOpen: page === null && !state.isHidden && (tab !== null || detail !== null || isStart) };
}
