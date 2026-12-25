// Pinning rail pages and opening any page of the rail (1.3.0, plan 03 SH-2): the tile menu, the "..." menu and Settings >
// Ogólne pin through here; the "..." menu opens pages that have no tile through openRailPage.
import type { AppMode } from '../../../shared/appMode';
import { updateSettings } from '../../../shared/state';
import { RAIL_PAGES, panelOpenable, visiblePanels, withRailPin } from '../../../shared/sidebarPanels';
import { tr } from '../i18n';
import { openSidebarPanel, panelContext } from '../panelActions';
import { SIDEBAR_PANELS } from '../panelRegistry';
import { getUi, setUi, toast, update } from '../store';
import { getAppMode, setAppMode } from './appModeActions';
import { openRailView } from './railView';

/** Pins or unpins a page in a mode (CLI Monitor and Waiting also write `settings.sidePanels`, which 1.2.8 reads). */
export function setRailPinned(mode: AppMode, id: string, pinned: boolean): void {
  update((s) => updateSettings(s, withRailPin(s.settings, mode, id, pinned)));
}

/**
 * Opens a rail page whether or not it is pinned: a panel next to the rail (openSidebarPanel), a view in the main area (its
 * own `onActivate`, else openRailView). A page of the other mode only changes the mode first, and closing it (closeRailPage) changes it back. False when the page is unknown, has no registered entry or cannot open now.
 */
export function openRailPage(id: string): boolean {
  const page = RAIL_PAGES.find((p) => p.id === id);
  if (!page) return false;
  if (page.kind === 'panel') return openSidebarPanel(id);
  const ctx = panelContext();
  const entry = visiblePanels(SIDEBAR_PANELS, ctx).find((p) => p.id === id);
  if (!entry || (page.feature && ctx.features?.[page.feature] !== true)) return false;
  if (!panelOpenable(entry, ctx)) {
    const reason = entry.unavailableReason?.(ctx);
    if (reason) toast(tr(reason), 'error');
    return false;
  }
  const before = getAppMode();
  if (page.mode !== 'both') setAppMode(page.mode);
  if (entry.onActivate) entry.onActivate();
  else if (entry.view) openRailView(id);
  else return false;
  if (getAppMode() !== before && getUi().pageFromMode === null) setUi({ pageFromMode: before });
  return true;
}
