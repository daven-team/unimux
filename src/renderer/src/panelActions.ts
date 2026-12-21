// Opening a panel of the left rail from outside the rail (command palette, shortcuts, the "..." menu): the same rules as a
// click on its tile. A panel opens whether or not it is pinned (1.3.0).
import { activeProject } from '../../shared/state';
import { panelOpenable, railPagesFor, visiblePanels, type PanelContext } from '../../shared/sidebarPanels';
import { featureFlags } from './features';
import { getGitProbe } from './git/gitProbe';
import { tr } from './i18n';
import { SIDEBAR_PANELS } from './panelRegistry';
import { getAppMode, setAppMode } from './shell/appModeActions';
import { leaveMainViews } from './shell/railView';
import { getS, setUi, toast, update } from './store';

/** What the rail knows about the window right now (the Sidebar builds the same from its hooks). */
export function panelContext(): PanelContext {
  const project = activeProject(getS());
  return { hasProject: !!project, platform: window.mc.platform, git: getGitProbe(project?.id), features: featureFlags() };
}

/**
 * Shows the panel (ending SSH mode and any rail view, unfolding the sidebar when it is folded); a panel that cannot be
 * opened now says why in a toast. A panel of the other app mode only (Monitor, Waiting in Agent mode) switches the mode
 * first. Returns whether it opened.
 */
export function openSidebarPanel(id: string): boolean {
  const ctx = panelContext();
  const panel = visiblePanels(SIDEBAR_PANELS, ctx).find((p) => p.id === id && !p.opensView);
  if (!panel) return false;
  const mode = getAppMode();
  if (!railPagesFor(mode, ctx).some((p) => p.id === id)) {
    const other = mode === 'cli' ? 'agent' : 'cli';
    if (!railPagesFor(other, ctx).some((p) => p.id === id)) return false;
    setAppMode(other);
    if (getAppMode() !== other) return false;
  }
  if (!panelOpenable(panel, ctx)) {
    const reason = panel.unavailableReason?.(ctx);
    if (reason) toast(tr(reason), 'error');
    return false;
  }
  // A toggle page (the Library) has its own place, the right column: the side panel and the view in front stay.
  if (panel.toggle) {
    if (!panel.toggle.active(getS())) panel.toggle.onActivate();
    return true;
  }
  if (getS().sidebarCollapsed) update((s) => ({ ...s, sidebarCollapsed: false }));
  // The side panel shows the SSH navigation while the SSH view is in front: opening a panel ends SSH mode (and a rail view).
  leaveMainViews();
  setUi({ sidebarView: id });
  return true;
}
