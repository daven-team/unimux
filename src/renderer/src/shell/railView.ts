// Which rail view is in front of the main area (1.3.0, plan 03 SH-1). A rail view, Settings and the SSH view each take the
// whole main area; opening one sends the others to the background (they stay mounted), and leaving them shows the grid,
// the file or the Agent workspace under them again (shared/mainSurface.ts decides which).
// A rail view is a page: it takes the whole width, so the left panel steps aside while one is on screen. That is only what
// is shown: the stored fold (`sidebarCollapsed`) stays as the user left it, so the panel is back the moment the page goes.
import { sidePanelFolded } from '../../../shared/sidebarPanels';
import { getUi, setUi, update, useStore } from '../store';
import { useSshStore } from '../sshStore';

/** No page is open, so nothing of one is left either. */
export const NO_PAGE = { railView: null, pagePanel: null, pageFrom: null } as const;

/** Brings a rail view (a `kind: 'view'` rail page) to the front. */
export function openRailView(id: string): void {
  const { railView, settingsActive, pageFrom } = getUi();
  const from = railView !== null ? pageFrom : settingsActive ? 'settings' : useSshStore.getState().viewActive ? 'ssh' : null;
  useSshStore.setState({ viewActive: false });
  setUi({ railView: id, settingsActive: false, pageFrom: from, ...(railView === id ? {} : { pagePanel: null }) });
}

/** The SSH view and the rail view go to the background, so what is under them (grid, file, Agent) shows. */
export function leaveMainViews(): void {
  useSshStore.setState({ viewActive: false });
  if (getUi().railView !== null) setUi(NO_PAGE);
}

/** Closes the page in front and goes back to where the user was before the first page: the grid, the file, the chat, SSH or Settings. */
export function closeRailPage(): void {
  const { railView, pageFrom, settingsTabOpen } = getUi();
  if (railView === null) return;
  setUi(NO_PAGE);
  if (pageFrom === 'ssh') useSshStore.setState({ viewActive: true });
  else if (pageFrom === 'settings' && settingsTabOpen) setUi({ settingsActive: true });
}

/** The id of the rail view in front, or null. */
export function useRailView(): string | null {
  return useStore((st) => st.ui.railView);
}

/** The id of the page on screen (one behind Settings is not), or null. */
export function usePageOnScreen(): string | null {
  const sshActive = useSshStore((st) => st.viewActive);
  return useStore((st) => (sshActive || st.ui.settingsActive ? null : st.ui.railView));
}

/** Whether only the rail shows now: the panel is folded, or it stepped aside for a page. */
export function useSidePanelFolded(): boolean {
  const page = usePageOnScreen();
  return useStore((st) => sidePanelFolded({ collapsed: st.s.sidebarCollapsed, page, pagePanel: st.ui.pagePanel }));
}

/**
 * The "side panel" button, key and palette row: folds and unfolds the panel. On a page it shows the panel beside the page and
 * takes it away again, for as long as that page is open, and the stored fold stays as it is.
 */
export function toggleSidePanel(): void {
  const { railView, settingsActive, pagePanel } = getUi();
  if (railView !== null && !settingsActive && !useSshStore.getState().viewActive) setUi({ pagePanel: pagePanel === railView ? null : railView });
  else update((s) => ({ ...s, sidebarCollapsed: !s.sidebarCollapsed }));
}
