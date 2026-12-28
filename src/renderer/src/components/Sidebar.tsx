import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { useI18n } from '../i18n';
import { railLayout } from '../../../shared/railLayout';
import { activeProject } from '../../../shared/state';
import { useGitProbeSync } from '../git/gitProbe';
import { pinnedPages, railFocusTarget, railHome, railTileAction, railTileShown, visiblePanels, type PanelContext, type RailPage } from '../../../shared/sidebarPanels';
import { useFeatureFlags } from '../features';
import { SIDEBAR_PANELS, type SidebarPanel } from '../panelRegistry';
import { useAppMode } from '../shell/appModeActions';
import { useFrame } from '../shell/rightPanelStore';
import { RailMore } from '../shell/RailMore';
import { RailUsage } from '../shell/RailUsage';
import { setRailPinned } from '../shell/railPins';
import { closeRailPage, NO_PAGE, openRailView, showSidePanel, usePageOnScreen, useRailView, useSidePanelFolded } from '../shell/railView';
import { setUi, update, useStore } from '../store';
import { openMenu, openMenuAt } from '../ui/ContextMenu';
import { Icon } from '../ui/Icon';
import { PanelHeader } from '../ui/Panel';
import { PanelResizeHandle, type PanelResizeProps } from './PanelResizeHandle';
import './sidebar.css';

/** A tile of the rail: its rail page and its registered entry. */
interface RailTile { page: RailPage; entry: SidebarPanel }

/**
 * Left side: a rail of tiles and, next to it, the list the user works from with the resize handle: the projects in CLI mode,
 * the agents in Agent mode. One rule for both: on the left stands what the user works on, the tools stand on the right
 * (shell/ToolStrip.tsx).
 * The home tile folds that list away and brings it back; the rail stays (the collapsed state). The pages (after the divider)
 * take the whole width: while one or Settings is on screen the panel steps aside: it stays mounted, hidden, and is back as it was
 * with the work; so it does for the right panel where there is room for one of the two. A click on the tile of the page closes it.
 * 1.3.0: the tiles are the mode's home and the pages pinned for the app mode (`settings.railPins`); every other page is in
 * the "..." menu, and a right click on a page's tile unpins it. Pinned tiles that do not fit the rail's height (railLayout) are
 * left out in rail order; the "..." menu still lists them, and the "..." tile is marked `aria-current` while the page on screen
 * has no tile.
 * The limit rings (RailUsage) are at the bottom of the rail; railLayout keeps room for them.
 */
export function Sidebar({ resize }: { resize: PanelResizeProps }) {
  const { tr } = useI18n();
  const mode = useAppMode();
  const features = useFeatureFlags();
  const pins = useStore((st) => st.s.settings.railPins);
  const railView = useRailView();
  const isStoredFolded = useStore((st) => st.s.sidebarCollapsed);
  const page = usePageOnScreen();
  const folded = useSidePanelFolded();
  const isAsideForRight = useFrame((frame) => frame.aside === 'left');
  // As the tiles see it: on a page the fold under it counts, elsewhere whether the panel is on the screen.
  const collapsed = page !== null && page !== 'settings' ? isStoredFolded : folded;
  const kept = useStore((st) => st.ui.pagePanelKept);
  /** Mounted, but hidden: open and stepped aside for what is in front, or called back beside a page and hidden again. */
  const aside = folded && (!isStoredFolded || isAsideForRight || kept);
  const hasProject = useStore((st) => !!activeProject(st.s));
  const projectId = useStore((st) => activeProject(st.s)?.id);
  const projectPath = useStore((st) => activeProject(st.s)?.path);
  const settingsActive = useStore((st) => st.ui.settingsActive);
  useGitProbeSync(projectId, projectPath);
  const rail = useRef<HTMLDivElement>(null);
  const railBox = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const ctx: PanelContext = { hasProject, platform: window.mc.platform, features };
  const home = railHome(mode);
  const registered = visiblePanels(SIDEBAR_PANELS, ctx);
  const withEntry = (pages: readonly RailPage[]): RailTile[] =>
    pages.flatMap((page) => { const entry = registered.find((e) => e.id === page.id); return entry ? [{ page, entry }] : []; });
  const pinnedTiles = withEntry(pinnedPages(mode, pins, ctx));
  const pinnedCount = pinnedTiles.filter((t) => t.entry.id !== home).length;
  const [ringCount, setRingCount] = useState(0);
  const fit = useRailFit(railBox, pinnedCount, ringCount);
  // The home first, then as many pinned tiles as fit (null: not measured yet, all of them).
  const tiles = fit === null ? pinnedTiles : [
    ...pinnedTiles.filter((t) => t.entry.id === home),
    ...pinnedTiles.filter((t) => t.entry.id !== home).slice(0, fit.tiles),
  ];
  // The list of the mode.
  const active = registered.find((entry) => entry.id === home);
  const Content = active?.component ?? (() => null);
  const hasContent = active !== undefined && (!folded || aside);
  // While the edge is dragged the app re-renders with a new width on every move; the panel content and the limit
  // rings keep the same elements (the content reads the latest resize props through this stable object), so they are skipped.
  const latest = useRef(resize);
  latest.current = resize;
  const contentResize = useMemo<PanelResizeProps>(() => ({
    get panel() { return latest.current.panel; },
    get width() { return latest.current.width; },
    get maxWidth() { return latest.current.maxWidth; },
    onResize: (width) => latest.current.onResize(width),
    onFinish: (width) => latest.current.onFinish(width),
  }), []);
  const contentElement = useMemo(() => <Content resize={contentResize} />, [Content, contentResize]);
  const ringSlots = fit?.ringSlots ?? null;
  const usage = useMemo(() => <RailUsage slots={ringSlots} onCount={setRingCount} />, [ringSlots]);

  // What was called back beside Settings goes with them.
  useEffect(() => {
    if (page !== 'settings') setUi((ui) => (ui.pagePanel === 'settings' || ui.pageRight === 'settings' ? { pagePanel: null, pageRight: null, pagePanelKept: false } : {}));
  }, [page]);

  const tileContext = { collapsed, activeView: railView, settingsActive };
  const choose = ({ page: { id, kind } }: RailTile, hasCount: boolean) => {
    const action = railTileAction({ id, kind }, tileContext);
    if (action === 'openPage') { openRailView(id); return; }
    if (action === 'closePage') { closeRailPage(); return; }
    // What was under a page or Settings comes back: a form, SFTP, a file, the grid or the chat.
    setUi({ settingsActive: false, ...NO_PAGE });
    if (action === 'foldPanel') { update((st) => ({ ...st, sidebarCollapsed: true })); return; }
    showSidePanel();
    // Who waits is on top of the list. One that stepped aside for a page comes back as it was, also scrolled away from there.
    if (hasCount) requestAnimationFrame(() => panelBox.current?.querySelector('[data-panel-scroll]')?.scrollTo({ top: 0 }));
  };
  /**
   * A right click (or the menu key) on a tile other than the home opens its menu at the pointer (or under the tile). It is
   * the window's context menu (ui/ContextMenu), which closes on a press outside, Esc or a choice and gives the focus back.
   */
  const onTileMenu = (e: ReactMouseEvent<HTMLButtonElement>, id: string) => {
    if (id === home) return;
    e.preventDefault();
    e.stopPropagation();
    const items = [{ id: 'unpin', label: tr('Odepnij'), testId: 'rail-tile-menu-unpin', onSelect: () => setRailPinned(mode, id, false) }];
    if (e.clientX === 0 && e.clientY === 0) openMenuAt(e.currentTarget, items);
    else openMenu(e.clientX, e.clientY, items);
  };
  // One tile is the rail's tab stop: the selected one, else the home.
  const selected = ({ page }: RailTile) => railTileShown(page, tileContext);
  const tabStop = (tiles.find(selected) ?? tiles[0])?.entry.id;
  // The page in front, and whether it has no tile on screen: then the "..." tile is current.
  const currentPage = settingsActive ? null : railView;
  const moreCurrent = currentPage !== null && !tiles.some((t) => t.entry.id === currentPage);
  // A panel that gives way to a page (or to the page's own width again) takes no focus with it: the tile of the page has it
  // then. After the effects of a closing dialog, which hands the focus back to where it was, maybe in that panel.
  const panelBox = useRef<HTMLDivElement>(null);
  const pageAlone = page !== null && folded;
  useEffect(() => {
    if (!pageAlone) return;
    const now = document.activeElement;
    if (!now || now === document.body || panelBox.current?.contains(now)) rail.current?.querySelector<HTMLElement>('.rail-tile.on')?.focus({ preventScroll: true });
  }, [pageAlone]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    const tiles = Array.from(rail.current?.querySelectorAll<HTMLButtonElement>('.rail-tile') ?? []);
    const target = railFocusTarget(tiles.length, tiles.indexOf(document.activeElement as HTMLButtonElement), e.key);
    if (target === null) return;
    e.preventDefault();
    tiles[target]?.focus();
  };

  const renderTile = (tile: RailTile) => {
    const { id, label: name, icon: TileIcon, badge: Badge } = tile.entry;
    const isHome = id === home;
    const shown = selected(tile);
    const label = tr(name);
    const again = tr(isHome ? 'Kliknij ponownie, aby zwinąć panel' : 'Kliknij ponownie, aby wrócić');
    return (
      <button
        key={id}
        id={`${id}-view`}
        data-testid={`rail-tile-${id}`}
        type="button"
        className={`rail-tile ${shown ? 'on' : ''}`}
        aria-pressed={shown}
        aria-controls={isHome && shown ? `sidebar-${id}` : undefined}
        aria-label={label}
        aria-describedby={Badge && `${id}-count`}
        tabIndex={id === tabStop ? 0 : -1}
        title={shown ? `${label} · ${again}` : label}
        onClick={(e) => choose(tile, e.currentTarget.querySelector('.rail-badge') !== null)}
        onContextMenu={(e) => onTileMenu(e, id)}
      ><TileIcon />{Badge && <span id={`${id}-count`} className="rail-count"><Badge /></span>}</button>
    );
  };
  const pageTiles = tiles.filter((t) => t.entry.id !== home);

  return (
    <aside data-testid="sidebar" data-state={folded ? 'collapsed' : undefined} className={`sidebar ${folded ? 'collapsed' : ''}`} aria-label={tr('Panel po lewej')}>
      <div ref={railBox} className="rail">
        <div ref={rail} data-testid="rail-tiles" className="rail-tiles" role="toolbar" aria-orientation="vertical" aria-label={tr('Panele i strony')} onKeyDown={onKeyDown}>
          {tiles.filter((t) => t.entry.id === home).map(renderTile)}
          {pageTiles.length > 0 && <>
            <span data-testid="rail-divider" className="rail-divider" aria-hidden="true" />
            <div data-testid="rail-pages" className="rail-group" role="group" aria-label={tr('Strony')}>{pageTiles.map(renderTile)}</div>
          </>}
          <button
            ref={more}
            type="button"
            data-testid="rail-more"
            className={`rail-tile ${moreCurrent ? 'on' : ''}`}
            aria-label={tr('Więcej')}
            title={tr('Więcej')}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            aria-current={moreCurrent ? 'page' : undefined}
            tabIndex={tabStop === undefined ? 0 : -1}
            onClick={() => setMoreOpen((open) => !open)}
          ><Icon name="more-horizontal" size={20} /></button>
        </div>
        <RailMore open={moreOpen} anchor={more.current} mode={mode} ctx={ctx} current={currentPage} onClose={() => setMoreOpen(false)} />
        {usage}
      </div>
      {hasContent && (
        <div ref={panelBox} data-testid={`side-panel-${active.id}`} data-state={aside ? 'aside' : undefined} className={`side-panel ${aside ? 'is-aside' : ''}`} inert={aside}
          id={`sidebar-${active.id}`} role="group" aria-labelledby={`${active.id}-view`}>
          <PanelResizeHandle {...resize} />
          <PanelHeader title={active.title ? <active.title /> : tr(active.label)} actions={active.actions && <active.actions />} />
          {contentElement}
        </div>
      )}
    </aside>
  );
}

interface RailFit { tiles: number; ringSlots: number }

/**
 * How many pinned tiles (other than the home) and limit rings fit the rail's height, by railLayout; null until the rail is
 * measured. One ResizeObserver watches the rail; the state changes only when one of the two numbers does.
 */
function useRailFit(box: React.RefObject<HTMLDivElement | null>, pinned: number, rings: number): RailFit | null {
  const [fit, setFit] = useState<RailFit | null>(null);
  const height = useRef<number | null>(null);
  const count = useRef({ pinned, rings });
  count.current = { pinned, rings };
  const measure = () => {
    if (height.current === null) return;
    const next = railLayout({ height: height.current, ...count.current });
    setFit((prev) => (prev && prev.tiles === next.tiles && prev.ringSlots === next.ringSlots ? prev : next));
  };
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    height.current = el.getBoundingClientRect().height;
    measure();
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      height.current = entry.contentRect.height;
      measure();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [box]); // eslint-disable-line react-hooks/exhaustive-deps
  // A pin, an unpin or another provider changes what there is to place.
  useLayoutEffect(measure, [pinned, rings]); // eslint-disable-line react-hooks/exhaustive-deps
  return fit;
}
