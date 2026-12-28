// Opening a panel of the left rail from outside the rail (command palette, shortcuts, the "..." menu): the same rules as a
// click on its tile. A panel opens whether or not it is pinned (1.3.0).
import type { AppMode } from '../../shared/appMode';
import { isHomeTool } from '../../shared/rightPanel';
import { activeProject } from '../../shared/state';
import { panelOpenable, railPagesFor, visiblePanels, type PanelContext } from '../../shared/sidebarPanels';
import { featureFlags } from './features';
import { getGitProbe } from './git/gitProbe';
import { tr } from './i18n';
import { SIDEBAR_PANELS } from './panelRegistry';
import { getAppMode, setAppMode } from './shell/appModeActions';
import { showTool } from './shell/homes';
import { getS, toast } from './store';

/** What the rail knows about the window right now (the Sidebar builds the same from its hooks). */
export function panelContext(): PanelContext {
  const project = activeProject(getS());
  return { hasProject: !!project, platform: window.mc.platform, git: getGitProbe(project?.id), features: featureFlags() };
}

/** A tool is in both modes, on the side where the mode has it. */
const hasPanel = (mode: AppMode, id: string, ctx: PanelContext): boolean => isHomeTool(id) || railPagesFor(mode, ctx).some((p) => p.id === id);

/**
 * Shows the panel in the place it has in this mode (ending any rail view, unfolding the sidebar when it is folded); a panel
 * that cannot be opened now says why in a toast. A panel of the other app mode only (the list of projects) switches the mode
 * first. Returns whether it opened.
 */
export function openSidebarPanel(id: string): boolean {
  const ctx = panelContext();
  const panel = visiblePanels(SIDEBAR_PANELS, ctx).find((p) => p.id === id && !p.opensView);
  if (!panel) return false;
  const mode = getAppMode();
  if (!hasPanel(mode, id, ctx)) {
    const other = mode === 'cli' ? 'agent' : 'cli';
    if (!hasPanel(other, id, ctx)) return false;
    setAppMode(other);
    if (getAppMode() !== other) return false;
  }
  if (!panelOpenable(panel, ctx)) {
    const reason = panel.unavailableReason?.(ctx);
    if (reason) toast(tr(reason), 'error');
    return false;
  }
  // The side panel steps aside for a page: opening a panel ends it.
  showTool(id);
  return true;
}
