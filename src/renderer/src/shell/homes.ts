// Where the tools open: each mode has one place for them (shared/rightPanel.ts `homeOf`). In Agent mode that is the right panel,
// and the left one has the agents alone, so `ui.sidebarView` is only what the left panel of CLI mode shows.
import { homeOf, isHomeTool, type RightTab } from '../../../shared/rightPanel';
import { getUi, setUi, useStore } from '../store';
import { leaveSettings } from '../settings/openSettings';
import { NO_PAGE, showSidePanel } from './railView';
import { closeRight, frameNow, isTabShown, openRight, useFrame, useRightPanel, type FrameNow } from './rightPanelStore';

/** Ends a page, and Settings over it: the work comes back, whatever it is (a form, SFTP, a file, the grid or the chat). */
function showWork(): void {
  leaveSettings();
  setUi(NO_PAGE);
}

/** Shows the tool, or the list of agents or projects, beside the work. */
export function showTool(id: string): void {
  showWork();
  const { mode } = frameNow().work;
  if (isHomeTool(id) && homeOf(id, mode) === 'right') { openRight(id); return; }
  showSidePanel();
  if (mode === 'cli') setUi({ sidebarView: id });
}

/** A click on an icon of the strip: opens the tab beside the work, and closes the panel when it is in front already. The Library opens beside a page too. */
export function toggleStripTab(tab: RightTab): void {
  if (isTabShown(frameNow(), tab)) { closeRight(); return; }
  if (tab !== 'library') showWork();
  openRight(tab);
}

const isShown = (frame: FrameNow, id: string, sidebarView: string): boolean =>
  isHomeTool(id) && homeOf(id, frame.work.mode) === 'right' ? isTabShown(frame, id) : frame.left > 0 && sidebarView === id;

/** Whether the tool is on the screen. */
export function useToolShown(id: string): boolean {
  const view = useStore((st) => st.ui.sidebarView);
  return useFrame((frame) => isShown(frame, id, view));
}

/** Whether the tool is the chosen one of its panel, which may be closed or stand aside. */
export const isToolChosen = (id: string): boolean =>
  homeOf(id, frameNow().work.mode) === 'right' ? useRightPanel.getState().tab === id : getUi().sidebarView === id;
