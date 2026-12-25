// Which rail view is in front of the main area (1.3.0, plan 03 SH-1). A rail view, Settings and the SSH view each take the
// whole main area; opening one sends the others to the background (they stay mounted), and leaving them shows the grid,
// the file or the Agent workspace under them again (shared/mainSurface.ts decides which).
// A rail view and Settings are pages: they take the whole width, so both panels step aside while one is on screen. That is only
// what is shown: the stored fold (`sidebarCollapsed`) stays as the user left it, so the panel is back the moment the page goes.
import { updateSettings } from '../../../shared/state';
import { getS, getUi, setUi, update, useStore } from '../store';
import { useSshStore } from '../sshStore';
import { useForms } from './formStore';
import { useFrame, useRightPanel, frameNow } from './rightPanelStore';

/** No page is open, so nothing of one is left either. */
export const NO_PAGE = { railView: null, pagePanel: null, pagePanelKept: false, pageRight: null, pageFrom: null, pageFromMode: null } as const;

/** Brings a rail view (a `kind: 'view'` rail page) to the front. */
export function openRailView(id: string): void {
  const { railView, settingsActive } = getUi();
  const pageFrom = settingsActive ? 'settings' : useSshStore.getState().viewActive ? 'ssh' : null;
  useSshStore.setState({ viewActive: false });
  setUi({ ...(railView === null ? { ...NO_PAGE, pageFrom } : railView === id ? {} : { pagePanel: null, pageRight: null }), railView: id, settingsActive: false });
}

/** The SSH view, the rail view and the form of a new thing go to the background, so what is under them (grid, file, Agent) shows. */
export function leaveMainViews(): void {
  useSshStore.setState({ viewActive: false });
  useForms.setState({ front: null });
  if (getUi().railView !== null) setUi(NO_PAGE);
}

/** Closes the page in front and goes back to where the user was before the first page: the grid, the file, the chat, SSH or Settings, in the app mode of then. */
export function closeRailPage(): void {
  const { railView, pageFrom, pageFromMode, settingsTabOpen } = getUi();
  if (railView === null) return;
  setUi(NO_PAGE);
  if (pageFromMode !== null) update((s) => updateSettings(s, { appMode: pageFromMode }));
  if (pageFrom === 'ssh') useSshStore.setState({ viewActive: true });
  else if (pageFrom === 'settings' && settingsTabOpen) setUi({ settingsActive: true });
}

/** The id of the rail view in front, or null. */
export function useRailView(): string | null {
  return useStore((st) => st.ui.railView);
}

/** The id of the page on screen ('settings' for Settings; a rail view behind it is not), or null. */
export function usePageOnScreen(): string | null {
  return useFrame((frame) => frame.page);
}

/** The id of the page on screen, outside React. */
export function pageOnScreen(): string | null {
  const { railView, settingsActive } = getUi();
  return settingsActive ? 'settings' : useSshStore.getState().viewActive ? null : railView;
}

/** Whether only the rail shows now: the panel is folded, or it stepped aside for a page or for the right panel. */
export function useSidePanelFolded(): boolean {
  return useFrame((frame) => frame.left === 0);
}

/** The left panel shows beside the work, before the right one where there is room for one only. */
export function showSidePanel(): void {
  if (getS().sidebarCollapsed) update((s) => ({ ...s, sidebarCollapsed: false }));
  useRightPanel.setState({ last: 'left' });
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
