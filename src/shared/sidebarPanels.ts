// Logic of the rail on the left: the tile of the list the user works from (projects or agents) and the tiles of the pages. The
// registry itself, with icons and components, lives in the renderer (panelRegistry.tsx); this file holds what can be tested
// without a DOM.
import type { AppMode } from './appMode';
import type { FeatureId } from './features';
import type { MessageKey } from './i18n';
import type { AppPlatform } from './platform';
import type { Settings } from './types';

export interface PanelContext {
  hasProject: boolean;
  platform: AppPlatform;
  /** 1.3.0: the development feature switches that are on (shared/features.ts); a page with an absent or false switch is hidden. */
  features?: Partial<Record<FeatureId, boolean>>;
}

/** 1.0.9: panels the rail showed only when switched on in the settings (`settings.sidePanels`). 1.3.0 has them elsewhere and keeps the switches, because 1.2.8 reads them. */
export const OPTIONAL_PANELS = ['monitor', 'waiting'] as const;
export type OptionalPanel = typeof OPTIONAL_PANELS[number];

/** Keeps only `true` switches of known optional panels (a stored value from any version). */
export function normalizeSidePanels(value: unknown): Partial<Record<OptionalPanel, boolean>> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const out: Partial<Record<OptionalPanel, boolean>> = {};
  for (const id of OPTIONAL_PANELS) if ((value as Record<string, unknown>)[id] === true) out[id] = true;
  return Object.keys(out).length ? out : undefined;
}

/** What the rail needs to know about a panel or a page. */
export interface PanelDef {
  id: string;
  /** False hides the tile altogether. Default: shown. */
  available?: (ctx: PanelContext) => boolean;
}

/** The files and Git need a project. */
export const projectReason = (ctx: PanelContext): MessageKey | null => (ctx.hasProject ? null : 'Wybierz folder, w którym mają pracować agenci');

export function visiblePanels<T extends PanelDef>(defs: readonly T[], ctx: PanelContext): T[] {
  return defs.filter((def) => def.available?.(ctx) !== false);
}

/** `collapsed`: the panel on the left does not show. `activeView`: the page in front of the main area (`ui.railView`), or null. */
export interface RailTileContext { collapsed: boolean; activeView: string | null }

/** What a click needs to know about a tile. */
export type RailTileDef = Pick<RailPage, 'id' | 'kind'>;

/** Whether a tile looks selected: the home while its panel is open and no page is on screen, a page while it is on screen itself. */
export function railTileShown(def: RailTileDef, ctx: RailTileContext): boolean {
  const onPage = ctx.activeView !== null;
  return def.kind === 'view' ? onPage && ctx.activeView === def.id : !onPage && !ctx.collapsed;
}

/** What a click on a tile does: what shows goes away, what does not comes. The home over a page leads back to the work and never folds the panel. */
export function railTileAction(def: RailTileDef, ctx: RailTileContext): 'openPage' | 'closePage' | 'showPanel' | 'foldPanel' {
  const isShown = railTileShown(def, ctx);
  if (def.kind === 'view') return isShown ? 'closePage' : 'openPage';
  return isShown ? 'foldPanel' : 'showPanel';
}

/**
 * Whether only the rail shows. A page takes the whole width, so the panel steps aside while one is on screen (`page`, else
 * null) and the stored fold (`collapsed`) stays untouched under it; `pagePanel` is the page the user called the panel back
 * beside, for as long as that page is open.
 */
export function sidePanelFolded(i: { collapsed: boolean; page: string | null; pagePanel: string | null }): boolean {
  return i.page === null ? i.collapsed : i.pagePanel !== i.page;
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
// The rail of each app mode shows its home tile and the pages pinned for that mode; every other page sits in the "..." list.
// `settings.railPins` keeps only the user's choices (absent = the page's default). Its Rust twin is unimux-state
// `normalize::shell::normalize_rail_pins` with the same `RAIL_PAGES` table (the normalize goldens keep both byte-equal).
// `cli.monitor` and `cli.waiting` follow `settings.sidePanels`, which 1.2.8 reads and writes too.

/** A page the rail knows: the home of a mode, which opens the panel on the left, or a view that takes the whole width. */
export interface RailPage {
  id: string;
  mode: 'cli' | 'agent' | 'both';
  /** `view` pages have a tile, and so has the home of the mode. Every other `panel` stands on the right (shared/rightPanel.ts); it is known here because saved pins may hold it. */
  kind: 'panel' | 'view';
  /** Pinned while the user has made no choice, the same in both modes. */
  defaultPinned?: true;
  /** Shown only while this development feature switch is on. */
  feature?: FeatureId;
}

/** Every rail page in rail order (the Rust `RAIL_PAGES` lists the same ids and modes in the same order). */
export const RAIL_PAGES: readonly RailPage[] = [
  { id: 'projects', mode: 'cli', kind: 'panel' },
  { id: 'agents', mode: 'agent', kind: 'panel', feature: 'agentMode' },
  { id: 'files', mode: 'both', kind: 'panel' },
  { id: 'git', mode: 'both', kind: 'panel' },
  { id: 'db', mode: 'both', kind: 'panel' },
  { id: 'ssh', mode: 'both', kind: 'panel' },
  { id: 'monitor', mode: 'cli', kind: 'panel' },
  // `waiting` has no page any more (the group on top of the lists has what it had); saved pins keep the id.
  { id: 'waiting', mode: 'cli', kind: 'panel' },
  { id: 'library', mode: 'both', kind: 'panel', feature: 'library' },
  { id: 'threads', mode: 'both', kind: 'view', defaultPinned: true, feature: 'agentMode' },
  { id: 'agentFiles', mode: 'both', kind: 'view', feature: 'agentMode' },
  { id: 'dashboard', mode: 'both', kind: 'view', defaultPinned: true, feature: 'dashboard' },
  { id: 'usage', mode: 'both', kind: 'view', feature: 'usageLedger' },
  // The tasks with a clock are on the page `workflows` (`PAGE_NOW`); saved pins keep the id.
  { id: 'schedule', mode: 'both', kind: 'view', defaultPinned: true, feature: 'agentMode' },
  { id: 'workflows', mode: 'both', kind: 'view', defaultPinned: true, feature: 'agentMode' },
  { id: 'skills', mode: 'both', kind: 'view', defaultPinned: true, feature: 'agentMode' },
  // Nor has `gallery`: what is ready stands where such a thing is made.
  { id: 'gallery', mode: 'agent', kind: 'view', feature: 'agentMode' },
  { id: 'mcpServers', mode: 'both', kind: 'view' },
];

/** The pages that are not built yet: no tile and no row anywhere, saved pins stay. Whoever builds one takes its id out. */
const PAGES_TO_COME: readonly string[] = ['threads', 'agentFiles'];

/** The pages that went into another one: whoever asks for the old id gets the page that has it now, and a pin of either counts. */
const PAGE_NOW: Readonly<Record<string, string>> = { schedule: 'workflows' };
export const railPageNow = (id: string): string => (Object.hasOwn(PAGE_NOW, id) ? PAGE_NOW[id] : id);
/** The page itself and the ones that went into it. */
const pageIds = (id: string): string[] => [id, ...Object.keys(PAGE_NOW).filter((old) => PAGE_NOW[old] === id)];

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
  return pageIds(page.id).some((id) => {
    const choice = own(pins?.[mode], id);
    return typeof choice === 'boolean' ? choice : RAIL_PAGES.find((p) => p.id === id)?.defaultPinned === true;
  });
}

const featureOn = (page: RailPage, ctx: PanelContext): boolean => !page.feature || ctx.features?.[page.feature] === true;

/** Every page of a mode that can have a tile and whose feature is on, the home first (the "..." list of the rail). */
export function railPagesFor(mode: AppMode, ctx: PanelContext): RailPage[] {
  const home = railHome(mode);
  const pages = RAIL_PAGES.filter((page) => page.kind === 'view' && !PAGES_TO_COME.includes(page.id) && railPageNow(page.id) === page.id && inMode(page, mode) && featureOn(page, ctx));
  return [...RAIL_PAGES.filter((page) => page.id === home && featureOn(page, ctx)), ...pages];
}

/** The tiles of a mode's rail: the home first, then the pinned pages whose feature is on, in registry order. */
export function pinnedPages(mode: AppMode, pins: RailPins | undefined, ctx: PanelContext): RailPage[] {
  return railPagesFor(mode, ctx).filter((page) => resolvePinned(page, mode, pins));
}

/** Pins or unpins a page in a mode. */
export function withRailPin(s: Pick<Settings, 'railPins' | 'sidePanels'>, mode: AppMode, id: string, pinned: boolean): Pick<Settings, 'railPins'> {
  const raw = { ...s.railPins, [mode]: { ...s.railPins?.[mode], ...Object.fromEntries(pageIds(id).map((page) => [page, pinned])) } };
  return { railPins: normalizeRailPins(raw, s.sidePanels) };
}
