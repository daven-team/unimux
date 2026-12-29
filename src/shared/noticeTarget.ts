/**
 * What a click on a notification, or outside the window on the dock, opens in the main window (`NoticeTarget` of
 * `unimux-app/src/commands/os.rs`). It only shows: nothing is approved or answered by it.
 */
export type NoticeTarget =
  | { kind: 'thread'; threadId: string }
  | { kind: 'routine'; routineId: string }
  /** Without a run the workflow alone. */
  | { kind: 'workflow'; projectId: string; workflowId: string; runId?: string }
  /** Without an agent the list to choose one from. */
  | { kind: 'newChat'; agentRef?: string; projectId?: string }
  | { kind: 'settings'; row: 'dock' | 'island' | 'voice-language' };
