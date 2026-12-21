// Which rail view is in front of the main area (1.3.0, plan 03 SH-1). A rail view, Settings and the SSH view each take the
// whole main area; opening one sends the others to the background (they stay mounted), and leaving them shows the grid,
// the file or the Agent workspace under them again (shared/mainSurface.ts decides which).
import { getUi, setUi, useStore } from '../store';
import { useSshStore } from '../sshStore';

/** Brings a rail view (a `kind: 'view'` rail page) to the front. */
export function openRailView(id: string): void {
  useSshStore.setState({ viewActive: false });
  setUi({ railView: id, settingsActive: false });
}

/** The SSH view and the rail view go to the background, so what is under them (grid, file, Agent) shows. */
export function leaveMainViews(): void {
  useSshStore.setState({ viewActive: false });
  if (getUi().railView !== null) setUi({ railView: null });
}

/** The id of the rail view in front, or null. */
export function useRailView(): string | null {
  return useStore((st) => st.ui.railView);
}
