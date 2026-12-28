// Which rail view is in front of the main area (1.3.0, plan 03 SH-1). A rail view takes the whole main area;
// leaving it shows what is under it again: a form, SFTP, a file, the grid or the Agent workspace (shared/mainSurface.ts
// decides which).
// A rail view is a page: it takes the whole width, so both panels step aside while one is on screen. That is only
// what is shown: the stored fold (`sidebarCollapsed`) stays as the user left it, so the panel is back the moment the page goes.
import { railPageNow } from '../../../shared/sidebarPanels';
import { updateSettings } from '../../../shared/state';
import { getS, getUi, setUi, update, useStore } from '../store';
import { leaveSettings } from '../settings/openSettings';
import { useSftpStore } from '../sftpStore';
import { useForms } from './formStore';
import { useFrame, useRightPanel, frameNow } from './rightPanelStore';

/** No page is open, so nothing of one is left either. */
export const NO_PAGE = { railView: null, pagePanel: null, pagePanelKept: false, pageRight: null, pageFromMode: null } as const;

/** Brings a rail view (a `kind: 'view'` rail page) to the front. */
export function openRailView(asked: string): void {
  const id = railPageNow(asked);
  const { railView } = getUi();
  leaveSettings();
  setUi({ ...(railView === null ? NO_PAGE : railView === id ? {} : { pagePanel: null, pageRight: null }), railView: id });
}

/** SFTP, the rail view and the form of a new thing go to the background, so what is under them (grid, file, Agent) shows. */
export function leaveMainViews(): void {
  useSftpStore.setState({ isFront: false });
  useForms.setState({ front: null });
  if (getUi().railView !== null) setUi(NO_PAGE);
}

/** Closes the page in front and goes back to where the user was before the first page: the grid, the file, the chat or SFTP, in the app mode of then. */
export function closeRailPage(): void {
  const { railView, pageFromMode } = getUi();
  if (railView === null) return;
  setUi(NO_PAGE);
  if (pageFromMode !== null) update((s) => updateSettings(s, { appMode: pageFromMode }));
}

/** The id of the rail view in front, or null. */
export function useRailView(): string | null {
  return useStore((st) => st.ui.railView);
}

/** Whether only the rail shows now: the panel is folded, or it stepped aside for a page or for the right panel. */
export function useSidePanelFolded(): boolean {
  return useFrame((frame) => frame.left === 0);
}

/** The left panel shows beside the work, before the right one where there is room for one only. */
export function showSidePanel(): void {
  if (getS().sidebarCollapsed) update((s) => ({ ...s, sidebarCollapsed: false }));
  useRightPanel.setState({ last: 'left' });
  useSftpStore.setState({ isPanelCalled: true });
}

/**
 * The button and the key of the left panel, and its palette row: folds and unfolds it. On a page it shows the panel beside the
 * page and takes it away again, for as long as that page is open, and the stored fold stays as it is.
 */
export function toggleSidePanel(): void {
  const { left, page } = frameNow();
  if (page !== null) {
    setUi({ pagePanel: left > 0 ? null : page, pagePanelKept: true });
    if (left === 0) useRightPanel.setState({ pageLast: 'left' });
  } else if (left > 0) update((s) => ({ ...s, sidebarCollapsed: true }));
  else showSidePanel();
}
