/**
 * Agent mode (1.3.0): thread index, wire and request types shared by the bridge and the chat UI; the serde camelCase mirror
 * of Rust `unimux_chat::{adapter, thread}` (contract 5.3 and 7.2). Optional fields (`?`) may be absent; `T | null` fields
 * are always present.
 */
import type { ThreadEvent, TitleSource, TokenCounts, TurnOrigin } from './chatEvents';
import type { ProviderId } from './providers';

export type PermissionLevel = 'ask' | 'auto' | 'full';
export type SendMode = 'queue' | 'steer';

export type AttachmentKind = 'path' | 'image';
export interface Attachment {
  kind: AttachmentKind;
  path: string;
  mime: string | null;
}

export interface UserInput {
  text: string;
  attachments: Attachment[];
}

/** The user's answer to an approval request. */
export interface ApprovalDecision {
  optionId: string;
  note?: string;
  answers?: Record<string, string>;
  updatedInput?: unknown;
}

export type ChatErrorCode =
  | 'capReached'
  | 'versionBlocked'
  | 'versionTooOld'
  | 'notInstalled'
  | 'signedOut'
  | 'ownedElsewhere'
  | 'unknownThread'
  | 'busy'
  | 'refused'
  | 'processExited'
  | 'failed';

export type ThreadStatus = 'idle' | 'starting' | 'resuming' | 'working' | 'needsYou' | 'stopped' | 'error';

export interface ChatThread {
  id: string;
  agentRef: string;
  projectId: string;
  cwd: string;
  worktree?: { path: string; branch: string };
  title: string;
  titleSource: TitleSource;
  provider: ProviderId;
  model: string | null;
  providerSessionId?: string;
  permission: PermissionLevel;
  status: ThreadStatus;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  parentThreadId?: string;
  branchFromItemId?: string;
  channelId?: string;
  spawn?: { byThreadId?: string; byCellId?: string; depth: number; at: number };
  unread: number;
  needsYou: boolean;
  costUsd?: number | null;
  tokens?: TokenCounts;
}

/** One line of `<data>/chat/threads/<threadId>.jsonl`. */
export interface PersistedEvent {
  seq: number;
  at: number;
  event: ThreadEvent;
}

/** A page of a thread's events, newest last; `cursor` reads the next older page. */
export interface ThreadPage {
  threadId: string;
  events: PersistedEvent[];
  cursor: string | null;
  hasOlder: boolean;
}

export interface WireThread {
  threadId: string;
  events: ThreadEvent[];
  status?: ThreadStatus;
}

/** What one window receives on the `chat` port, at most once per 16 ms. */
export interface ChatWireBatch {
  seq: number;
  threads: WireThread[];
}

export interface StartThreadRequest {
  agentRef?: string;
  provider?: ProviderId;
  model?: string;
  projectId: string;
  cwd?: string;
  permission?: PermissionLevel;
  title?: string;
  parentThreadId?: string;
  channelId?: string;
  initialMessage?: UserInput;
  origin?: TurnOrigin;
  worktree?: boolean;
}

export type ChatResult<T> = ({ ok: true } & T) | { ok: false; code: ChatErrorCode; message?: string };

export interface ThreadFilter {
  projectId?: string;
  agentRef?: string;
  includeArchived?: boolean;
}

export interface ModelInfo {
  id: string;
  label: string;
  default?: boolean;
  hidden?: boolean;
}

/** What "open in terminal" hands to a cell: resume `sessionId` of `provider` in `cwd`. */
export interface TerminalHandoff {
  cellCommand: 'resume';
  provider: ProviderId;
  sessionId: string;
  cwd: string;
}
