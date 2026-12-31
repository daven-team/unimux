// The "..." menu of the rail (1.3.0, plan 03 SH-2): every page of the app mode, pinned or not. A row opens its page; the pin
// button at the row's end pins or unpins it (the tile appears in or leaves the rail). The row of the page in front is marked
// current (pinned tiles that do not fit a short rail are reached here, plan 03 SH-2.2) and closes it, as a tile does.
import { useEffect, useRef } from 'react';
import type { AppMode } from '../../../shared/appMode';
import { railHome, railPagesFor, resolvePinned, visiblePanels, type PanelContext } from '../../../shared/sidebarPanels';
import { useI18n } from '../i18n';
import { SIDEBAR_PANELS } from '../panelRegistry';
import { useStore } from '../store';
import { IconButton } from '../ui/IconButton';
import { Item } from '../ui/Item';
import { PanelList } from '../ui/Panel';
import { Popover } from '../ui/Popover';
import { openRailPage, setRailPinned } from './railPins';
import { closeRailPage } from './railView';

export interface RailMoreProps {
  open: boolean;
  /** The "..." tile the menu opens next to. */
  anchor: HTMLElement | null;
  mode: AppMode;
  /** The rail's context (project, platform, feature switches), the same the tiles use. */
  ctx: PanelContext;
  /** The page in front, whose row is marked current; null for none. */
  current?: string | null;
  onClose: () => void;
}

export function RailMore({ open, anchor, mode, ctx, current = null, onClose }: RailMoreProps) {
  const { tr } = useI18n();
  const pins = useStore((st) => st.s.settings.railPins);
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
  const registered = visiblePanels(SIDEBAR_PANELS, ctx);
  const rows = railPagesFor(mode, ctx).flatMap((page) => {
    const entry = page.id === railHome(mode) ? undefined : registered.find((e) => e.id === page.id);
    return entry ? [{ page, entry }] : [];
  });
  return (
    <Popover open anchor={anchor} placement="right-start" ariaLabel={tr('Więcej')} className="shell-rail-more" onClose={close}>
      <div ref={list}>
        <PanelList ariaLabel={tr('Strony')}>
          {rows.map(({ page, entry }) => {
            const pinned = resolvePinned(page, mode, pins);
            const label = tr(entry.label);
            const isCurrent = page.id === current;
            const { icon: PageIcon, badge: PageBadge } = entry;
            return (
              <Item
                key={page.id}
                testId={`rail-more-${page.id}`}
                className={pinned ? 'is-pinned' : undefined}
                selected={isCurrent}
                media={<PageIcon />}
                title={label}
                description={isCurrent ? tr('Kliknij ponownie, aby wrócić') : null}
                meta={PageBadge && <PageBadge />}
                onPointerEnter={() => void entry.view?.warm()}
                // As a click on a tile: what is not open opens, what is open closes.
                onClick={() => { close(); if (isCurrent) closeRailPage(); else openRailPage(page.id); }}
                actions={(
                  <IconButton
                    icon="pin"
                    size="xs"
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
    </Popover>
  );
}
