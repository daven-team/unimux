// Renderer SFTP state (0.9.8): its tab, the one session it shows, its login prompt, the transfer queue from the SFTP Host's
// port and what the remote pane should show next. No imports of actions, files or terminals.
import { create } from 'zustand';
import type { SshPrompt } from '../../shared/ssh';
import type { SftpSessionState, TransferItem } from '../../shared/sftp';

interface SftpStore {
  /** The tab is in the strip; its view stays mounted for that long. The tab lives only in this run of the app. */
  isOpen: boolean;
  /** The tab is the one in front (a page or a form may cover it, shared/mainSurface.ts). */
  isFront: boolean;
  /** The session the view shows (one at a time); null before the first connect and after a disconnect. */
  sessionId: string | null;
  hostId: string | null;
  session: SftpSessionState | null;
  prompt: SshPrompt | null;
  /** The host each session belongs to (for a retry of an item after an SFTP Host restart). */
  sessionHosts: Record<string, string>;
  /** Every item of every queue (sessions and local copies), in enqueue order. */
  transfers: TransferItem[];
  /** The items queued since nothing was under way: what the foot counts (shared/sftpView.ts `transferRun`). */
  transferRun: ReadonlySet<string>;
  /** Enqueues still walking their folders (no items yet): shown with Cancel in the transfer panel. */
  preparing: Array<{ batchId: string; queue: string | null; sources: number }>;
  /** The list of transfers under the panes shows; a transfer that fails opens it. */
  transfersOpen: boolean;
  /** The host picker of the remote pane is open. */
  pickerOpen: boolean;
  /** The user called the left panel back beside that list of hosts (shell/rightPanelStore.ts). */
  isPanelCalled: boolean;
  /** A folder the remote pane should go to (set by "Otwórz SFTP tutaj" on the connected host); bumped by `seq`. */
  remoteGoto: { path: string; seq: number } | null;
  /** Counts the times the files of a server were asked for from outside: where one side shows, it is that one then. */
  serverSeq: number;
  /** Progress of long operations by op id (a recursive permission change, 0.9.9). */
  opProgress: Record<string, { done: number; total: number }>;
}

export const useSftpStore = create<SftpStore>(() => ({
  isOpen: false, isFront: false, sessionId: null, hostId: null, session: null, prompt: null, sessionHosts: {}, transfers: [], transferRun: new Set(), preparing: [], transfersOpen: false, pickerOpen: false, isPanelCalled: false, remoteGoto: null, serverSeq: 0, opProgress: {},
}));

/** Whether the side of the server is the list of hosts to choose from. */
export const isPickingHost = ({ pickerOpen, session, sessionId }: Pick<SftpStore, 'pickerOpen' | 'session' | 'sessionId'>): boolean =>
  pickerOpen || !session || (!sessionId && session.state !== 'error');
