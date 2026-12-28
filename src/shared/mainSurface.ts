// What the main area shows (1.3.0, plan 03 SH-1): one pure decision that App.tsx reads instead of a chain of display
// conditions. In order: a rail view (a `kind: 'view'` rail page), the form of a new thing, the SFTP tab, a file tab (beside the grid with
// the split view, which exists only in CLI mode), and otherwise the workspace of the app mode (the CLI grid; the Agent
// chat, or the terminal of a server over it). The hidden workspaces stay mounted: grid cells keep running and receiving output behind any of these.
// Settings are none of them: they lie over the whole window (renderer settings/SettingsScreen.tsx).
import type { AppMode } from './appMode';

export type MainSurface = 'railView' | 'form' | 'sftp' | 'file' | 'split' | 'grid' | 'agent';

export interface SurfaceInput {
  /** The effective mode (`effectiveAppMode`): 'cli' while Agent mode is switched off. */
  mode: AppMode;
  /** The id of the rail view in front (`ui.railView`), or null. */
  railView: string | null;
  /** The form of a new thing is in front (shell/formRegistry.tsx). */
  formOpen: boolean;
  /** The SFTP tab is in front (`useSftpStore`). */
  sftpActive: boolean;
  /** A file tab is on screen (in front, or beside the grid with the split view). */
  fileOpen: boolean;
  /** A grid of servers is in front in Agent mode, in the place of the chat. */
  serverGrid: boolean;
  /** The split view is on with a file beside the grid. */
  split: boolean;
}

export function mainSurface(i: SurfaceInput): MainSurface {
  if (i.railView !== null) return 'railView';
  if (i.formOpen) return 'form';
  if (i.sftpActive) return 'sftp';
  if (i.fileOpen) return i.split && i.mode === 'cli' ? 'split' : 'file';
  return i.mode === 'agent' && !i.serverGrid ? 'agent' : 'grid';
}
