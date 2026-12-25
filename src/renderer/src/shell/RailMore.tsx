// The "..." menu of the rail (1.3.0, plan 03 SH-2): every page of the app mode except its home, pinned or not. A row opens
// its page; the pin button at the row's end pins or unpins it (the tile appears in or leaves the rail). The row of the page
// in front is marked current (pinned tiles that do not fit a short rail are reached here, plan 03 SH-2.2) and closes it, as a
// tile does; a page of the other mode has a row for as long as it is in front. The rows are in the two groups of the rail,
// each under its heading: the tools beside the work, then the pages.
import { useEffect, useRef, type KeyboardEvent } from 'react';
import type { AppMode } from '../../../shared/appMode';
import type { MessageKey } from '../../../shared/i18n';
import { RAIL_PAGES, railHome, railPagesFor, resolvePinned, visiblePanels, type PanelContext, type RailGroup } from '../../../shared/sidebarPanels';
import { useI18n } from '../i18n';
import { SIDEBAR_PANELS } from '../panelRegistry';
import { useStore } from '../store';
import { IconButton } from '../ui/IconButton';
import { Item } from '../ui/Item';
import { listTarget, PanelList } from '../ui/Panel';
import { Popover } from '../ui/Popover';
import { openRailPage, setRailPinned } from './railPins';
import { closeRailPage, toggleSidePanel, useSidePanelFolded } from './railView';

const RAIL_GROUPS: ReadonlyArray<{ id: RailGroup; title: MessageKey }> = [{ id: 'tools', title: 'Panele' }, { id: 'pages', title: 'Strony' }];

export interface RailMoreProps {
  open: boolean;
  /** The "..." tile the menu opens next to. */
  anchor: HTMLElement | null;
  mode: AppMode;
  /** The rail's context (project, platform, git probe, feature switches), the same the tiles use. */
  ctx: PanelContext;
  /** The page in front (its view, else the open side panel), whose row is marked current; null for none. */
  current?: string | null;
  onClose: () => void;
}

export function RailMore({ open, anchor, mode, ctx, current = null, onClose }: RailMoreProps) {
  const { tr } = useI18n();
  const pins = useStore((st) => st.s.settings.railPins);
  const folded = useSidePanelFolded();
  const list = useRef<HTMLDivElement>(null);
  // Opened from the keyboard or the mouse, the focus goes to the first row (after the popover is placed and visible), so
  // the arrows work at once; closing with the focus inside gives it back to the "..." tile.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[data-ui-item-focus]')?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [open]);
  const close = () => {
    if (list.current?.contains(document.activeElement)) anchor?.focus({ preventScroll: true });
    onClose();
  };
  if (!open) return null;
  const home = railHome(mode);
  const registered = visiblePanels(SIDEBAR_PANELS, ctx);
  const listed = railPagesFor(mode, ctx);
  const rows = RAIL_PAGES.filter((page) => page.id === current || listed.includes(page)).flatMap((page) => {
    const entry = page.id === home ? undefined : registered.find((e) => e.id === page.id);
    return entry ? [{ page, entry }] : [];
  });
  const groups = RAIL_GROUPS.map(({ id, title }) => ({ id, title: tr(title), rows: rows.filter(({ page }) => page.group === id) })).filter((group) => group.rows.length > 0);
  // The arrows go through both groups, as they do on the rail (each list alone would stop at its end).
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(list.current?.querySelectorAll<HTMLElement>('[data-ui-item-focus]') ?? []);
    const index = items.indexOf(e.target as HTMLElement);
    const next = index < 0 ? null : listTarget(e.key, index, items.length);
    if (next === null) return;
    e.preventDefault();
    items[next].focus();
  };
  return (
    <Popover open anchor={anchor} placement="right-start" ariaLabel={tr('Więcej')} className="shell-rail-more" onClose={close}>
      <div ref={list} onKeyDownCapture={onKeyDown}>
        {groups.map((group) => (
          <div key={group.id} data-testid={`rail-more-group-${group.id}`} className="shell-rail-more__group">
            {/* The list has the name itself. */}
            <div className="shell-rail-more__title" aria-hidden="true">{group.title}</div>
            <PanelList ariaLabel={group.title}>
              {group.rows.map(({ page, entry }) => {
                const pinned = resolvePinned(page, mode, pins);
                const label = tr(entry.label);
                const isCurrent = page.id === current;
                const isPage = page.group === 'pages';
                // As a click on a tile: what is not open opens, what is open closes (SSH folds and unfolds its list).
                const choose = !isCurrent ? () => { openRailPage(page.id); } : isPage ? closeRailPage : toggleSidePanel;
                const hint = !isCurrent ? null : isPage ? tr('Kliknij ponownie, aby wrócić') : folded ? null : tr('Kliknij ponownie, aby zwinąć panel');
                const { icon: PageIcon, badge: PageBadge } = entry;
                return (
                  <Item
                    key={page.id}
                    testId={`rail-more-${page.id}`}
                    className={pinned ? 'is-pinned' : undefined}
                    selected={isCurrent}
                    media={<PageIcon />}
                    title={label}
                    description={hint}
                    meta={PageBadge && <PageBadge />}
                    onClick={() => { close(); choose(); }}
                    actions={listed.includes(page) && (
                      <IconButton
                        icon="pin"
                        size="sm"
                        pressed={pinned}
                        label={tr(pinned ? 'Odepnij: {page}' : 'Przypnij: {page}', { page: label })}
                        testId={`rail-more-${page.id}-pin`}
                        onClick={() => setRailPinned(mode, page.id, !pinned)}
                      />
                    )}
                  />
                );
              })}
            </PanelList>
          </div>
        ))}
      </div>
    </Popover>
  );
}
