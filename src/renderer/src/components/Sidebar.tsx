import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { useI18n } from '../i18n';
import { railLayout } from '../../../shared/railLayout';
import { activeProject } from '../../../shared/state';
import { useGitProbe, useGitProbeSync } from '../git/gitProbe';
import {
  panelOpenable, pinnedPages, railFocusTarget, railHome, railPagesFor, railTileAction, railTileShown, resolvePanelId, sidePanelContent, visiblePanels,
  type PanelContext, type RailPage, type RailTileDef,
} from '../../../shared/sidebarPanels';
import { sshModeActive } from '../../../shared/sshView';
import { useFeatureFlags } from '../features';
import { SIDEBAR_PANELS, type SidebarPanel } from '../panelRegistry';
import { useAppMode } from '../shell/appModeActions';
import { homeOf, type HomeTool } from '../../../shared/rightPanel';
import { isOnTheRight, toggleTool } from '../shell/homes';
import { isTabShown, setWorkTab, useFrame } from '../shell/rightPanelStore';
import { BoardBadge } from '../agent/BoardBadge';
import { ApprovalsBadge } from '../routines/ApprovalsBadge';
import { RailMore } from '../shell/RailMore';
import { RailUsage } from '../shell/RailUsage';
import { setRailPinned } from '../shell/railPins';
import { closeRailPage, leaveMainViews, openRailView, showSidePanel, usePageOnScreen, useRailView, useSidePanelFolded } from '../shell/railView';
import { useSshStore } from '../sshStore';
import { setUi, update, useStore } from '../store';
import { openMenu, openMenuAt } from '../ui/ContextMenu';
import { Icon } from '../ui/Icon';
import { PanelHeader } from '../ui/Panel';
import { PanelResizeHandle, type PanelResizeProps } from './PanelResizeHandle';
import { SshNav } from './ssh/SshNav';
import './sidebar.css';

/** A tile of the rail: its rail page and its registered entry. */
interface RailTile { page: RailPage; entry: SidebarPanel }

/**
 * Left side: a rail of tiles and, next to it, the content of the selected panel with the resize handle.
 * Clicking the open panel's tile folds the content away; the rail stays (the collapsed state).
 * One rule for the tiles: the tools (first) open beside the work in the left panel, the pages (after the divider) take the
 * whole width. While a page or Settings is on screen the panel steps aside: it stays mounted, hidden, and is back as it was with
 * the work; so it does for the right panel where there is room for one of the two. A click on the tile of the page closes it.
 * Beside a chat Files and Git open in the right panel (shared/rightPanel.ts `homeOf`). The Library has no tile, it is a tab there.
 * 1.3.0: the tiles are the mode's home and the pages pinned for the app mode (`settings.railPins`); every other page of
 * the mode is in the "..." menu, and a right click on a tile other than the home unpins it. Pinned tiles that do not fit the
 * rail's height (railLayout) are left out in rail order; the "..." menu still lists them, and the "..." tile is marked
 * `aria-current` while the open panel or view has no tile on screen.
 * SSH mode: while the SSH view is in front, the side panel shows the SSH navigation (Hosty, Klucze, Znane hosty, SFTP) instead;
 * a panel tile, a grid or a file tab ends it.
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
  const isChat = useFrame((frame) => frame.work.chat);
  const rightTab = useFrame((frame) => (isTabShown(frame, 'files') ? 'files' : isTabShown(frame, 'git') ? 'git' : null));
  // As the tiles see it: on a page the fold under it counts, elsewhere whether the panel is on the screen.
  const collapsed = page !== null && page !== 'settings' ? isStoredFolded : folded;
  const kept = useStore((st) => st.ui.pagePanelKept);
  /** Mounted, but hidden: open and stepped aside for the page in front, or called back beside a page and hidden again. */
  const aside = folded && ((page !== null && !isStoredFolded) || isAsideForRight || kept);
  const wanted = useStore((st) => st.ui.sidebarView);
  const hasProject = useStore((st) => !!activeProject(st.s));
  const projectId = useStore((st) => activeProject(st.s)?.id);
  const projectPath = useStore((st) => activeProject(st.s)?.path);
  const sshActive = useSshStore((st) => st.viewActive);
  const settingsActive = useStore((st) => st.ui.settingsActive);
  useGitProbeSync(projectId, projectPath);
  const git = useGitProbe(projectId);
  const rail = useRef<HTMLDivElement>(null);
  const railBox = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const ctx: PanelContext = { hasProject, platform: window.mc.platform, git, features };
  const home = railHome(mode);
  const registered = visiblePanels(SIDEBAR_PANELS, ctx);
  const withEntry = (pages: readonly RailPage[]): RailTile[] =>
    pages.flatMap((page) => { const entry = registered.find((e) => e.id === page.id); return entry ? [{ page, entry }] : []; });
  const pinnedTiles = withEntry(pinnedPages(mode, pins, ctx));
  const pinnedCount = pinnedTiles.filter((t) => t.entry.id !== home).length;
  const pinnedTools = pinnedTiles.filter((t) => t.entry.id !== home && t.page.group === 'tools').length;
  const [ringCount, setRingCount] = useState(0);
  const fit = useRailFit(railBox, pinnedCount, pinnedTools, ringCount);
  // The home first, then as many pinned tiles as fit (null: not measured yet, all of them).
  const tiles = fit === null ? pinnedTiles : [
    ...pinnedTiles.filter((t) => t.entry.id === home),
    ...pinnedTiles.filter((t) => t.entry.id !== home).slice(0, fit.tiles),
  ];
  // Any panel of the mode can be open, pinned or not (the "..." menu and the palette open unpinned ones too).
  const contentPanels = withEntry(railPagesFor(mode, ctx)).filter((t) => t.page.kind === 'panel').map((t) => t.entry);
  const view = resolvePanelId(contentPanels, wanted, ctx, home);
  const active = contentPanels.find((panel) => panel.id === view) ?? contentPanels[0];
  const Content = active?.component ?? (() => null);
  // The view in front of the main area by its page id: the SSH view, else a rail view (they never are in front together).
  const activeView = sshActive ? 'ssh' : railView;
  const sshMode = sshModeActive({ viewActive: sshActive, settingsActive });
  const content = active ? sidePanelContent({ collapsed: folded && (!aside || sshMode), viewMode: sshMode, panelId: active.id }) : null;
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

  const tileDef = ({ page, entry }: RailTile): RailTileDef => ({ id: entry.id, opensView: page.kind === 'view', isPage: page.group === 'pages' });
  // When a chat opens while the left panel shows a tool that lives on the right, the agents come back and the tool is a tab there.
  // It is only chosen, not raised: where one panel fits the agents stay, and under a page it waits for the work. CLI gets its
  // own panel back, and then the right one is as the user left it in Agent mode.
  const movedTool = useRef<HomeTool | null>(null);
  const returnedTool = useRef<HomeTool | null>(null);
  useLayoutEffect(() => {
    if (mode === 'cli') {
      const back = movedTool.current;
      movedTool.current = null;
      if (back !== null && wanted === railHome('agent')) {
        returnedTool.current = back;
        setUi({ sidebarView: back });
      } else if (view !== returnedTool.current) returnedTool.current = null;
      return;
    }
    if (homeOf(view, { mode, chat: isChat }) !== 'right') return;
    const tool = view as HomeTool;
    setUi({ sidebarView: home });
    if (returnedTool.current !== tool && !isStoredFolded && !isAsideForRight) setWorkTab(tool);
    returnedTool.current = null;
    movedTool.current = tool;
  }, [view, mode, isChat]); // eslint-disable-line react-hooks/exhaustive-deps
  // What was called back beside Settings goes with them.
  useEffect(() => {
    if (page !== 'settings') setUi((ui) => (ui.pagePanel === 'settings' || ui.pageRight === 'settings' ? { pagePanel: null, pageRight: null, pagePanelKept: false } : {}));
  }, [page]);

  const choose = (tile: RailTile) => {
    const def = tileDef(tile);
    if (isOnTheRight(def.id)) { toggleTool(def.id); return; }
    const next = railTileAction({ collapsed, view, activeView, settingsActive }, def);
    if (next.collapsed !== collapsed && next.collapsed) update((st) => ({ ...st, sidebarCollapsed: true }));
    else if (!next.collapsed && (!def.opensView || next.collapsed !== collapsed)) showSidePanel();
    if (next.closePage) closeRailPage();
    if (next.openView) {
      if (tile.entry.onActivate) tile.entry.onActivate();
      else openRailView(def.id);
    }
    if (next.leaveView) leaveMainViews();
    if (!def.opensView) setUi({ sidebarView: next.view, settingsActive: false });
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
  // One tile is the rail's tab stop: the selected one, else the open panel's, else the first.
  const selected = (tile: RailTile) => (rightTab !== null && rightTab === tile.entry.id) || railTileShown(tileDef(tile), { collapsed, activeId: active?.id ?? home, activeView, settingsActive });
  const selectedTile = tiles.find((t) => t.entry.id !== rightTab && selected(t)) ?? tiles.find(selected);
  const tabStop = (selectedTile ?? tiles.find((t) => t.entry.id === active?.id) ?? tiles[0])?.entry.id;
  // The page in front (a view, else the open side panel) and whether it has no tile on screen: then the "..." tile is current.
  const currentPage = activeView !== null && !settingsActive ? activeView : !collapsed && content?.kind === 'panel' ? active?.id ?? null : null;
  const moreCurrent = currentPage !== null && !tiles.some((t) => t.entry.id === currentPage);
  // A run that waits for an approval shows nowhere else, so its count is on the "..." tile while no tile of its pages is there.
  const hasApprovals = ({ badge }: SidebarPanel) => badge === ApprovalsBadge || badge === BoardBadge;
  const countOnMore = registered.some(hasApprovals) && !tiles.some((t) => hasApprovals(t.entry));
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
    const panel = tile.entry;
    // The tools are the tabs of the left panel; a page is a button that is pressed while it is on screen.
    const isTab = tile.page.group === 'tools';
    const reason = panel.unavailableReason?.(ctx) ?? null;
    const shown = selected(tile);
    const TileIcon = panel.icon;
    const Badge = panel.badge;
    const label = tr(panel.label);
    const again = !shown ? null : !isTab ? tr('Kliknij ponownie, aby wrócić') : collapsed ? null : tr('Kliknij ponownie, aby zwinąć panel');
    return (
      <button
        key={panel.id}
        id={`${panel.id}-view`}
        data-testid={`rail-tile-${panel.id}`}
        type="button"
        role={isTab ? 'tab' : undefined}
        className={`rail-tile ${shown ? 'on' : ''}`}
        aria-selected={isTab ? shown : undefined}
        aria-pressed={isTab ? undefined : shown}
        aria-controls={isTab && shown && content && panel.id !== rightTab ? `sidebar-${panel.id}` : undefined}
        aria-disabled={reason ? true : undefined}
        aria-label={label}
        aria-describedby={Badge && `${panel.id}-count`}
        tabIndex={panel.id === tabStop ? 0 : -1}
        title={reason ? tr(reason) : again ? `${label} · ${again}` : label}
        onClick={() => { if (panelOpenable(panel, ctx)) choose(tile); }}
        onContextMenu={(e) => onTileMenu(e, panel.id)}
      ><TileIcon />{Badge && <span id={`${panel.id}-count`} className="rail-count"><Badge /></span>}</button>
    );
  };
  const pageTiles = tiles.filter((t) => t.page.group === 'pages');
  const hasTile = (id: string) => tiles.some((t) => t.entry.id === id);

  return (
    <aside data-testid="sidebar" data-state={folded ? 'collapsed' : undefined} className={`sidebar ${folded ? 'collapsed' : ''}`} aria-label={tr('Panel po lewej')}>
      <div ref={railBox} className="rail">
        <div ref={rail} data-testid="rail-tiles" className="rail-tiles" role="toolbar" aria-orientation="vertical" aria-label={tr('Panele i strony')} onKeyDown={onKeyDown}>
          <div data-testid="rail-tools" className="rail-group" role="tablist" aria-orientation="vertical" aria-label={tr('Panele')}>
            {tiles.filter((t) => t.page.group === 'tools').map(renderTile)}
          </div>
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
            aria-describedby={countOnMore ? 'rail-more-count' : undefined}
            title={tr('Więcej')}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            aria-current={moreCurrent ? 'page' : undefined}
            tabIndex={tabStop === undefined ? 0 : -1}
            onClick={() => setMoreOpen((open) => !open)}
          ><Icon name="more-horizontal" size={20} />{countOnMore && <span id="rail-more-count" className="rail-count"><ApprovalsBadge /></span>}</button>
        </div>
        <RailMore open={moreOpen} anchor={more.current} mode={mode} ctx={ctx} current={currentPage} onClose={() => setMoreOpen(false)} />
        {usage}
      </div>
      {content?.kind === 'view' && (
        <div data-testid="side-panel-terminal" className="side-panel" id="sidebar-ssh" role="tabpanel"
          aria-labelledby={hasTile('ssh') ? 'ssh-view' : undefined} aria-label={hasTile('ssh') ? undefined : tr('SSH')}>
          <PanelResizeHandle {...resize} />
          <PanelHeader title={tr('SSH')} />
          <SshNav />
        </div>
      )}
      {content?.kind === 'panel' && active && (
        <div ref={panelBox} data-testid={`side-panel-${active.id}`} data-state={aside ? 'aside' : undefined} className={`side-panel ${aside ? 'is-aside' : ''}`} inert={aside}
          id={`sidebar-${active.id}`} role="tabpanel"
          // An unpinned panel (opened from the "..." menu or the palette) has no tile to be labelled by.
          aria-labelledby={hasTile(active.id) ? `${active.id}-view` : undefined}
          aria-label={hasTile(active.id) ? undefined : tr(active.label)}>
          <PanelResizeHandle {...resize} />
          <PanelHeader title={tr(active.label)} actions={active.actions && <active.actions />} />
          {contentElement}
        </div>
      )}
    </aside>
  );
}

interface RailFit { tiles: number; ringSlots: number }

/**
 * How many pinned tiles (other than the home; `tools` of them are tools) and limit rings fit the rail's height, by railLayout; null until the rail is
 * measured. One ResizeObserver watches the rail; the state changes only when one of the two numbers does.
 */
function useRailFit(box: React.RefObject<HTMLDivElement | null>, pinned: number, tools: number, rings: number): RailFit | null {
  const [fit, setFit] = useState<RailFit | null>(null);
  const height = useRef<number | null>(null);
  const count = useRef({ pinned, tools, rings });
  count.current = { pinned, tools, rings };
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
  useLayoutEffect(measure, [pinned, tools, rings]); // eslint-disable-line react-hooks/exhaustive-deps
  return fit;
}
