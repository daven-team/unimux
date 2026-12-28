// Opening a tool from outside its strip (command palette, menu View, a form that is done): the same rules as a click on its icon.
import type { HomeTool } from '../../shared/rightPanel';
import { activeProject } from '../../shared/state';
import type { PanelContext } from '../../shared/sidebarPanels';
import { featureFlags } from './features';
import { tr } from './i18n';
import { showTool } from './shell/homes';
import { RIGHT_TABS } from './shell/rightRegistry';
import { getS, toast } from './store';

/** What the rail and the strip know about the window right now (they build the same from their hooks). */
export function panelContext(): PanelContext {
  return { hasProject: !!activeProject(getS()), platform: window.mc.platform, features: featureFlags() };
}

/** Whether the tool can open now: the files and Git need a project. */
export const canOpenTool = (id: HomeTool): boolean => !RIGHT_TABS[id].unavailableReason?.(panelContext());

/** Shows the tool on the right, in either mode, and ends a page. One that cannot open now says why in a toast. Whether it opened. */
export function openTool(id: HomeTool): boolean {
  const reason = RIGHT_TABS[id].unavailableReason?.(panelContext());
  if (reason) { toast(tr(reason), 'error'); return false; }
  showTool(id);
  return true;
}
