// Logic of the left panel rail (the tiles that switch panels). The registry itself, with icons and components, lives in
// the renderer (panelRegistry.ts); this file holds what can be tested without a DOM.
import type { AppMode } from './appMode';
import type { FeatureId } from './features';
import type { GitProbe } from './git';
import type { MessageKey } from './i18n';
import type { AppPlatform } from './platform';
import type { Settings } from './types';

/** `git`: what a probe of the active project found (null: not known yet, which never blocks the tile). */
export interface PanelContext {
  hasProject: boolean;
  platform: AppPlatform;
  git?: GitProbe | null;
  /** 1.3.0: the development feature switches that are on (shared/features.ts); a page with an absent or false switch is hidden. */
  features?: Partial<Record<FeatureId, boolean>>;
}

/**
 * 1.0.9: panels the rail showed only when switched on in the settings (`settings.sidePanels`, off by default). Since 1.3.0
 * they are pinned rail pages like the others; `sidePanels` keeps their CLI pins in sync because 1.2.8 reads it.
 */
export const OPTIONAL_PANELS = ['monitor', 'waiting'] as const;
export type OptionalPanel = typeof OPTIONAL_PANELS[number];

/** Keeps only `true` switches of known optional panels (a stored value from any version). */
export function normalizeSidePanels(value: unknown): Partial<Record<OptionalPanel, boolean>> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const out: Partial<Record<OptionalPanel, boolean>> = {};
  for (const id of OPTIONAL_PANELS) if ((value as Record<string, unknown>)[id] === true) out[id] = true;
  return Object.keys(out).length ? out : undefined;
}

/** What the rail needs to know about a panel. */
export interface PanelDef {
  id: string;
  /** False hides the tile altogether (a panel that does not exist on this platform). Default: shown. */
  available?: (ctx: PanelContext) => boolean;
  /** A reason (translation key) when the tile is shown but cannot be opened right now; null/absent: it can. */
  unavailableReason?: (ctx: PanelContext) => string | null;
  /** The tile opens a view in the main area (the SSH view, a rail view) instead of a panel next to the rail. */
  opensView?: boolean;
}

export const DEFAULT_PANEL = 'projects';

/** The Git tile needs a project; without a repository (or without git) the panel itself offers `git init` / installing Git. */
export function gitPanelReason(ctx: PanelContext): MessageKey | null {
  return ctx.hasProject ? null : 'Wybierz folder, w którym mają pracować agenci';
}

export function visiblePanels<T extends PanelDef>(defs: readonly T[], ctx: PanelContext): T[] {
  return defs.filter((def) => def.available?.(ctx) !== false);
}

export const panelOpenable = (def: PanelDef, ctx: PanelContext): boolean => !def.unavailableReason?.(ctx);

/**
 * The panel to show for a wanted id (a stored or older value, or one from a newer version): the wanted one when it exists,
 * is visible and can be opened, otherwise `fallback` (the mode's home: Projects in CLI mode, Agents in Agent mode).
 */
export function resolvePanelId(defs: readonly PanelDef[], wanted: unknown, ctx: PanelContext, fallback: string = DEFAULT_PANEL): string {
  const found = typeof wanted === 'string' ? visiblePanels(defs, ctx).find((def) => def.id === wanted && !def.opensView) : undefined;
  return found && panelOpenable(found, ctx) ? found.id : fallback;
}

export interface RailState { collapsed: boolean; view: string }

/** A click on a tile: open that panel; clicking the open panel's tile again folds the panel away (only the rail stays). */
export function railClick(state: RailState, clicked: string): RailState {
  if (!state.collapsed && state.view === clicked) return { collapsed: true, view: clicked };
  return { collapsed: false, view: clicked };
}

/**
 * `activeView`: the view in front of the main area, by its rail page id (`'ssh'` while the SSH view is in front, else
 * `ui.railView`); null when none is. A view behind Settings still counts here, `settingsActive` tells it is not on screen.
 */
export interface RailTileContext { collapsed: boolean; activeId: string; activeView: string | null; settingsActive: boolean }

/**
 * Whether a tile looks selected: a panel tile while its panel is open, a view tile while its own view is on screen (not
 * behind Settings). While a view is on screen no panel tile is selected (for SSH the side panel shows the view's navigation).
 */
export function railTileShown(def: Pick<PanelDef, 'id' | 'opensView'>, ctx: RailTileContext): boolean {
  const viewMode = ctx.activeView !== null && !ctx.settingsActive;
  return def.opensView ? viewMode && ctx.activeView === def.id : !viewMode && !ctx.collapsed && def.id === ctx.activeId;
}

export interface RailAction extends RailState {
  /** Bring the tile's view to the front (SSH mode starts). */
  openView: boolean;
  /** Send the view to the background, so the normal side panel and the grid or file come back (SSH mode ends). */
  leaveView: boolean;
  /** Close the page in front: back to where the user was before it. */
  closePage?: true;
}

/** What a click needs to know about a tile; `isPage`: its view takes the whole width (every view but SSH). */
export type RailTileDef = Pick<PanelDef, 'id' | 'opensView'> & { isPage?: boolean };

/**
 * A click on a tile, also in view mode (a view in front of the main area; for SSH its navigation in the side panel):
 * - a view tile opens its view and leaves the fold of the side panel as it is (like the palette); while its own view is
 *   on screen the SSH tile folds and unfolds the side panel like an open panel's tile, and the tile of a page closes it;
 * - a panel tile in view mode leaves the view and shows that panel (never folds it); otherwise railClick, and a view that
 *   waits behind Settings goes to the background too (choosing a panel ends view mode).
 */
export function railTileAction(state: RailState & { activeView: string | null; settingsActive: boolean }, def: RailTileDef): RailAction {
  const { collapsed, view, activeView, settingsActive } = state;
  const viewMode = activeView !== null && !settingsActive;
  if (def.isPage && viewMode && activeView === def.id) return { collapsed, view, openView: false, leaveView: false, closePage: true };
  if (def.opensView) return viewMode && activeView === def.id ? { collapsed: !collapsed, view, openView: false, leaveView: false } : { collapsed, view, openView: true, leaveView: false };
  if (viewMode) return { collapsed: false, view: def.id, openView: false, leaveView: true };
  return { ...railClick({ collapsed, view }, def.id), openView: false, leaveView: activeView !== null };
}

/**
 * Whether only the rail shows. A page takes the whole width, so the panel steps aside while one is on screen (`page`, else
 * null) and the stored fold (`collapsed`) stays untouched under it; `pagePanel` is the page the user called the panel back
 * beside, for as long as that page is open.
 */
export function sidePanelFolded(i: { collapsed: boolean; page: string | null; pagePanel: string | null }): boolean {
  return i.page === null ? i.collapsed : i.pagePanel !== i.page;
}

/** What the side panel next to the rail shows: nothing when folded, the view's navigation in view mode, otherwise the panel. */
export function sidePanelContent(ctx: { collapsed: boolean; viewMode: boolean; panelId: string }): { kind: 'view' } | { kind: 'panel'; id: string } | null {
  if (ctx.collapsed) return null;
  return ctx.viewMode ? { kind: 'view' } : { kind: 'panel', id: ctx.panelId };
}

/** Roving focus along the rail: where the focus goes for an arrow / Home / End key (null: not a rail key). */
export function railFocusTarget(count: number, index: number, key: string): number | null {
  if (count <= 0) return null;
  if (key === 'ArrowDown') return (index + 1) % count;
  if (key === 'ArrowUp') return (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

// ── 1.3.0: the rail page registry and the pages the user pins (plan 03 SH-0) ─────────────────────────────────────────
// The rail of each app mode shows its home tile and the pages pinned for that mode; every other page of the mode sits in
// the "..." list. `settings.railPins` keeps only the user's choices (absent = the page's default). Its Rust twin is
// unimux-state `normalize::shell::normalize_rail_pins` with the same `RAIL_PAGES` table (the normalize goldens keep both
// byte-equal). `cli.monitor` and `cli.waiting` follow `settings.sidePanels`, which 1.2.8 reads and writes too.

export type RailGroup = 'tools' | 'pages';

/** A page the rail can show: a panel next to the rail or a view in the main area, in one mode or in both. */
export interface RailPage {
  id: string;
  /**
   * What a click on its tile does, the same for the whole group: `tools` open beside the work, in the left panel (SSH has its
   * list there), `pages` take the whole width. null: no tile. The Library is the column on the right with a button of its
   * own in the title bar; it stays a known page because `railPins` of 1.3.0 test builds may hold it.
   */
  group: RailGroup | null;
  mode: 'cli' | 'agent' | 'both';
  kind: 'panel' | 'view';
  /** Pinned while the user has made no choice, per mode (a mode the page is not in is always false). */
  defaultPinned: { cli: boolean; agent: boolean };
  /** Shown only while this development feature switch is on. */
  feature?: FeatureId;
}

/** Every rail page in rail order, the tools before the pages (the Rust `RAIL_PAGES` lists the same ids and modes in the same order). */
export const RAIL_PAGES: readonly RailPage[] = [
  { id: 'projects', group: 'tools', mode: 'cli', kind: 'panel', defaultPinned: { cli: true, agent: false } },
  { id: 'agents', group: 'tools', mode: 'agent', kind: 'panel', defaultPinned: { cli: false, agent: true }, feature: 'agentMode' },
  { id: 'files', group: 'tools', mode: 'both', kind: 'panel', defaultPinned: { cli: true, agent: true } },
  { id: 'git', group: 'tools', mode: 'both', kind: 'panel', defaultPinned: { cli: true, agent: true } },
  { id: 'db', group: 'tools', mode: 'both', kind: 'panel', defaultPinned: { cli: true, agent: true } },
  { id: 'ssh', group: 'tools', mode: 'both', kind: 'view', defaultPinned: { cli: true, agent: false } },
  { id: 'monitor', group: 'tools', mode: 'cli', kind: 'panel', defaultPinned: { cli: false, agent: false } },
  // `waiting` and `threads` have no page any more (the group on top of the lists has what they had); saved pins keep their ids.
  { id: 'waiting', group: 'tools', mode: 'cli', kind: 'panel', defaultPinned: { cli: false, agent: false } },
  { id: 'library', group: null, mode: 'both', kind: 'panel', defaultPinned: { cli: true, agent: true }, feature: 'library' },
  { id: 'threads', group: 'pages', mode: 'both', kind: 'view', defaultPinned: { cli: false, agent: false }, feature: 'agentMode' },
  { id: 'dashboard', group: 'pages', mode: 'both', kind: 'view', defaultPinned: { cli: false, agent: true }, feature: 'dashboard' },
  { id: 'usage', group: 'pages', mode: 'both', kind: 'view', defaultPinned: { cli: false, agent: false }, feature: 'usageLedger' },
  { id: 'schedule', group: 'pages', mode: 'both', kind: 'view', defaultPinned: { cli: false, agent: true }, feature: 'agentMode' },
  { id: 'workflows', group: 'pages', mode: 'both', kind: 'view', defaultPinned: { cli: false, agent: true }, feature: 'agentMode' },
  { id: 'skills', group: 'pages', mode: 'agent', kind: 'view', defaultPinned: { cli: false, agent: true }, feature: 'agentMode' },
  { id: 'gallery', group: 'pages', mode: 'agent', kind: 'view', defaultPinned: { cli: false, agent: false }, feature: 'agentMode' },
  { id: 'mcpServers', group: 'pages', mode: 'both', kind: 'view', defaultPinned: { cli: false, agent: false } },
];

/** `settings.railPins`: the user's pin choices per mode (page id -> pinned); absent = the page's default. */
export interface RailPins { cli?: Record<string, boolean>; agent?: Record<string, boolean> }

const RAIL_MODES: readonly AppMode[] = ['cli', 'agent'];

/** The fixed first tile of a mode's rail (never unpinned, never stored). */
export function railHome(mode: AppMode): 'projects' | 'agents' {
  return mode === 'agent' ? 'agents' : 'projects';
}

const inMode = (page: RailPage, mode: AppMode): boolean => page.mode === mode || page.mode === 'both';

/** In CLI mode these two follow `settings.sidePanels` (1.2.8 switches them there). */
const isSidePanel = (mode: AppMode, id: string): id is OptionalPanel => mode === 'cli' && (OPTIONAL_PANELS as readonly string[]).includes(id);

const own = (v: unknown, key: string): unknown =>
  v !== null && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, key) ? (v as Record<string, unknown>)[key] : undefined;

/**
 * A stored `settings.railPins` from any version: per mode (`cli`, then `agent`) only own boolean values of that mode's
 * pages other than its home, in `RAIL_PAGES` order. `cli.monitor` / `cli.waiting` ignore the stored value and are `true`
 * exactly when the normalized `sidePanels` has them on (1.3.0 writes both in sync, so a difference is a newer 1.2.8 edit).
 * An empty mode is left out; undefined when both are empty.
 */
export function normalizeRailPins(v: unknown, sidePanels: Partial<Record<OptionalPanel, boolean>> | undefined): RailPins | undefined {
  const out: RailPins = {};
  for (const mode of RAIL_MODES) {
    const raw = own(v, mode);
    const map: Record<string, boolean> = {};
    for (const page of RAIL_PAGES) {
      if (!inMode(page, mode) || page.id === railHome(mode)) continue;
      if (isSidePanel(mode, page.id)) {
        if (sidePanels?.[page.id] === true) map[page.id] = true;
        continue;
      }
      const value = own(raw, page.id);
      if (typeof value === 'boolean') map[page.id] = value;
    }
    if (Object.keys(map).length) out[mode] = map;
  }
  return out.cli || out.agent ? out : undefined;
}

/** Whether a page is pinned in a mode: its home always, a page of another mode never, otherwise the choice before the default. */
export function resolvePinned(page: RailPage, mode: AppMode, pins: RailPins | undefined): boolean {
  if (!inMode(page, mode)) return false;
  if (page.id === railHome(mode)) return true;
  const choice = own(pins?.[mode], page.id);
  return typeof choice === 'boolean' ? choice : page.defaultPinned[mode];
}

const featureOn = (page: RailPage, ctx: PanelContext): boolean => !page.feature || ctx.features?.[page.feature] === true;

/** Every page of a mode that can have a tile and whose feature is on, the home first (the "..." list of the rail). */
export function railPagesFor(mode: AppMode, ctx: PanelContext): RailPage[] {
  const home = railHome(mode);
  const pages = RAIL_PAGES.filter((page) => page.group !== null && inMode(page, mode) && featureOn(page, ctx));
  return [...pages.filter((page) => page.id === home), ...pages.filter((page) => page.id !== home)];
}

/** The tiles of a mode's rail: the home first, then the pinned pages whose feature is on, in registry order. */
export function pinnedPages(mode: AppMode, pins: RailPins | undefined, ctx: PanelContext): RailPage[] {
  return railPagesFor(mode, ctx).filter((page) => resolvePinned(page, mode, pins));
}

/** Pins or unpins a page in a mode; in CLI mode Monitor and Waiting write `sidePanels` in sync (1.2.8 reads it). */
export function withRailPin(s: Pick<Settings, 'railPins' | 'sidePanels'>, mode: AppMode, id: string, pinned: boolean): Pick<Settings, 'railPins' | 'sidePanels'> {
  const sidePanels = isSidePanel(mode, id) ? normalizeSidePanels({ ...s.sidePanels, [id]: pinned }) : s.sidePanels;
  const raw = { ...s.railPins, [mode]: { ...s.railPins?.[mode], [id]: pinned } };
  return { railPins: normalizeRailPins(raw, sidePanels), sidePanels };
}
