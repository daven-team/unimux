import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { useI18n } from '../i18n';
import { railLayout } from '../../../shared/railLayout';
import { activeProject } from '../../../shared/state';
import { useGitProbe, useGitProbeSync } from '../git/gitProbe';
import {
  fillsSidePanel, panelOpenable, pinnedPages, railFocusTarget, railHome, railPagesFor, railTileAction, railTileShown, resolvePanelId, sidePanelContent, toggledTileIds, visiblePanels,
  type PanelContext, type RailPage,
} from '../../../shared/sidebarPanels';
import { sshModeActive } from '../../../shared/sshView';
import { useFeatureFlags } from '../features';
import { SIDEBAR_PANELS, type SidebarPanel } from '../panelRegistry';
import { useAppMode } from '../shell/appModeActions';
import { BoardBadge } from '../agent/BoardBadge';
import { ApprovalsBadge } from '../routines/ApprovalsBadge';
import { RailMore } from '../shell/RailMore';
import { RailUsage } from '../shell/RailUsage';
import { setRailPinned } from '../shell/railPins';
import { leaveMainViews, openRailView, useRailView } from '../shell/railView';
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
  const collapsed = useStore((st) => st.s.sidebarCollapsed);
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
  const [ringCount, setRingCount] = useState(0);
  const fit = useRailFit(railBox, pinnedCount, ringCount);
  // The home first, then as many pinned tiles as fit (null: not measured yet, all of them).
  const tiles = fit === null ? pinnedTiles : [
    ...pinnedTiles.filter((t) => t.entry.id === home),
    ...pinnedTiles.filter((t) => t.entry.id !== home).slice(0, fit.tiles),
  ];
  // The toggle tiles that are pressed now, as one string (the rail re-renders only when it changes).
  const toggledOn = useStore((st) => toggledTileIds(SIDEBAR_PANELS, st.s)).split(' ');
  // Any panel of the mode can be open, pinned or not (the "..." menu and the palette open unpinned ones too), except a toggle page (the Library column).
  const contentPanels = withEntry(railPagesFor(mode, ctx)).filter((t) => t.page.kind === 'panel' && fillsSidePanel(t.entry)).map((t) => t.entry);
  const view = resolvePanelId(contentPanels, wanted, ctx, home);
  const active = contentPanels.find((panel) => panel.id === view) ?? contentPanels[0];
  const Content = active?.component ?? (() => null);
  // The view in front of the main area by its page id: the SSH view, else a rail view (they never are in front together).
  const activeView = sshActive ? 'ssh' : railView;
  const sshMode = sshModeActive({ viewActive: sshActive, settingsActive });
  const content = active ? sidePanelContent({ collapsed, viewMode: sshMode, panelId: active.id }) : null;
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

  const tileDef = ({ page, entry }: RailTile) => ({ id: entry.id, opensView: page.kind === 'view' });
  const choose = (tile: RailTile) => {
    const def = tileDef(tile);
    const next = railTileAction({ collapsed, view, activeView, settingsActive }, def);
    if (next.collapsed !== collapsed) update((st) => ({ ...st, sidebarCollapsed: next.collapsed }));
    if (next.openView) {
      if (tile.entry.onActivate) tile.entry.onActivate();
      else openRailView(def.id);
    }
    if (next.leaveView) leaveMainViews();
    if (!def.opensView) setUi({ sidebarView: next.view });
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
  const selected = (tile: RailTile) => railTileShown(tileDef(tile), { collapsed, activeId: active?.id ?? home, activeView, settingsActive });
  const tabStop = (tiles.find(selected) ?? tiles.find((t) => t.entry.id === active?.id) ?? tiles[0])?.entry.id;
  // The page in front (a view, else the open side panel) and whether it has no tile on screen: then the "..." tile is current.
  const currentPage = activeView !== null && !settingsActive ? activeView : !collapsed && content?.kind === 'panel' ? active?.id ?? null : null;
  const moreCurrent = currentPage !== null && !tiles.some((t) => t.entry.id === currentPage);
  // A run that waits for an approval shows nowhere else, so its count is on the "..." tile while no tile of its pages is there.
  const hasApprovals = ({ badge }: SidebarPanel) => badge === ApprovalsBadge || badge === BoardBadge;
  const countOnMore = registered.some(hasApprovals) && !tiles.some((t) => hasApprovals(t.entry));
  const onKeyDown = (e: React.KeyboardEvent) => {
    const tiles = Array.from(rail.current?.querySelectorAll<HTMLButtonElement>('.rail-tile') ?? []);
    const target = railFocusTarget(tiles.length, tiles.indexOf(document.activeElement as HTMLButtonElement), e.key);
    if (target === null) return;
    e.preventDefault();
    tiles[target]?.focus();
  };

  return (
    <aside data-testid="sidebar" data-state={collapsed ? 'collapsed' : undefined} className={`sidebar ${collapsed ? 'collapsed' : ''}`} aria-label={tr("Panel projektów")}>
      <div ref={railBox} className="rail">
        <div ref={rail} data-testid="rail-tiles" className="rail-tiles" role="tablist" aria-orientation="vertical" aria-label={tr("Panele boczne")} onKeyDown={onKeyDown}>
          {tiles.map((tile) => {
            const panel = tile.entry;
            const isView = tile.page.kind === 'view';
            const reason = panel.unavailableReason?.(ctx) ?? null;
            // A toggle tile (the Library column) is pressed while its page is shown; it never fills the side panel.
            const { toggle } = panel;
            const shown = toggle ? toggledOn.includes(panel.id) : selected(tile);
            const isButton = isView || !!toggle;
            const TileIcon = panel.icon;
            const Badge = panel.badge;
            const label = tr(panel.label);
            return (
              <button
                key={panel.id}
                id={`${panel.id}-view`}
                data-testid={`rail-tile-${panel.id}`}
                type="button"
                // A view or toggle tile is a toggle button (aria-pressed), so only the open panel's tile is the selected tab of the rail.
                role={isButton ? undefined : 'tab'}
                className={`rail-tile ${shown ? 'on' : ''}`}
                aria-selected={isButton ? undefined : shown}
                aria-pressed={isButton ? shown : undefined}
                aria-controls={shown && !isButton ? `sidebar-${panel.id}` : undefined}
                aria-disabled={reason ? true : undefined}
                aria-label={label}
                aria-describedby={Badge && `${panel.id}-count`}
                tabIndex={panel.id === tabStop ? 0 : -1}
                title={reason ? tr(reason) : !toggle && shown && (!isView || !collapsed) ? `${label} · ${tr("Kliknij ponownie, aby zwinąć panel")}` : label}
                onClick={() => { if (toggle) toggle.onActivate(); else if (panelOpenable(panel, ctx)) choose(tile); }}
                onContextMenu={(e) => onTileMenu(e, panel.id)}
              ><TileIcon />{Badge && <span id={`${panel.id}-count`} className="rail-count"><Badge /></span>}</button>
            );
          })}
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
        <div data-testid="side-panel-terminal" className="side-panel" id="sidebar-ssh">
          <PanelResizeHandle {...resize} />
          <PanelHeader title={tr('SSH')} />
          <SshNav />
        </div>
      )}
      {content?.kind === 'panel' && active && (
        <div data-testid={`side-panel-${active.id}`} className="side-panel" id={`sidebar-${active.id}`} role="tabpanel"
          // An unpinned panel (opened from the "..." menu or the palette) has no tile to be labelled by.
          aria-labelledby={tiles.some((t) => t.entry.id === active.id) ? `${active.id}-view` : undefined}
          aria-label={tiles.some((t) => t.entry.id === active.id) ? undefined : tr(active.label)}>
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
