// Pinning rail pages and opening any page of the rail (1.3.0, plan 03 SH-2): the tile menu and the "..." menu pin through here,
// and whatever leads to a page opens it with openRailPage.
import type { AppMode } from '../../../shared/appMode';
import { updateSettings } from '../../../shared/state';
import { RAIL_PAGES, railPageNow, visiblePanels, withRailPin } from '../../../shared/sidebarPanels';
import { panelContext } from '../panelActions';
import { SIDEBAR_PANELS } from '../panelRegistry';
import { update } from '../store';
import { openRailView } from './railView';

/** Pins or unpins a page in a mode. */
export function setRailPinned(mode: AppMode, id: string, pinned: boolean): void {
  update((s) => updateSettings(s, withRailPin(s.settings, mode, id, pinned)));
}

/** Opens a page on the whole width, whether or not it is pinned. False when it is unknown, has no registered entry or its feature is off. */
export function openRailPage(asked: string): boolean {
  const id = railPageNow(asked);
  const ctx = panelContext();
  const page = RAIL_PAGES.find((p) => p.id === id && p.kind === 'view');
  if (!page || (page.feature && ctx.features?.[page.feature] !== true) || !visiblePanels(SIDEBAR_PANELS, ctx).some((p) => p.id === id)) return false;
  openRailView(id);
  return true;
}
