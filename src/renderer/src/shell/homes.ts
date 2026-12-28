// One rule for both modes: the list the user works from (projects or agents) stands on the left, the tools on the right.
import type { HomeTool, RightTab } from '../../../shared/rightPanel';
import { setUi } from '../store';
import { NO_PAGE, showSidePanel } from './railView';
import { closeRight, frameNow, isTabShown, openRight } from './rightPanelStore';

/** Ends a page and Settings: the work comes back, whatever it is (a form, SFTP, a file, the grid or the chat). */
function showWork(): void {
  setUi({ settingsActive: false, ...NO_PAGE });
}

/** Shows the list on the left beside the work: the projects in CLI mode, the agents in Agent mode. */
export function showHome(): void {
  showWork();
  showSidePanel();
}

/** Shows the tool on the right beside the work. */
export function showTool(id: HomeTool): void {
  showWork();
  openRight(id);
}

/** A click on an icon of the strip: opens the tab beside the work, and closes the panel when it is in front already. The Library opens beside a page too. */
export function toggleStripTab(tab: RightTab): void {
  if (isTabShown(frameNow(), tab)) { closeRight(); return; }
  if (tab !== 'library') showWork();
  openRight(tab);
}
