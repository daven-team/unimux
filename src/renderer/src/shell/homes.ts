// Where Files and Git open: each mode has one place for them (shared/rightPanel.ts `homeOf`).
import { homeOf, type HomeTool } from '../../../shared/rightPanel';
import { setUi } from '../store';
import { leaveMainViews, showSidePanel } from './railView';
import { closeRight, frameNow, isTabShown, openRight } from './rightPanelStore';

/** Ends a page, Settings and the SSH view: the work comes back. */
function showWork(): void {
  setUi({ settingsActive: false });
  leaveMainViews();
}

/** Whether the tool lives in the right panel now. */
export const isOnTheRight = (id: string): id is HomeTool => homeOf(id, frameNow().work) === 'right';

/** Shows the tool beside the work: a tab of the right panel beside a chat, else the left panel. */
export function showTool(id: string): void {
  showWork();
  if (isOnTheRight(id)) { openRight(id); return; }
  showSidePanel();
  setUi({ sidebarView: id });
}

/** A click on the tile of a tool that lives on the right; on the tile of the tab in front it closes the panel. */
export function toggleTool(id: HomeTool): void {
  if (isTabShown(frameNow(), id)) { closeRight(); return; }
  showWork();
  openRight(id);
}
