// What goes with an agent or a chat that the user removes for good; the mirror of Rust `unimux_chat::removal`.
import type { ProviderId } from './providers';

export type RemovalTarget = { agentRef: string } | { threadId: string };

export interface RemovalFacts {
  chats: number;
  /** Of them: an agent works there now. */
  working: number;
  /** Messages that wait in their queues. */
  queued: number;
  files: number;
  bytes: number;
  routines: { id: string; name: string }[];
  workflows: { id: string; name: string }[];
  /** The names of the groups the agent is in. */
  groups: string[];
  /** `history`: what becomes of the history the provider keeps itself. */
  providers: { provider: ProviderId; sessions: number; history: 'deleted' | 'archived' | 'stays' }[];
  /** `hasWork`: it has work that is nowhere else, so it stays. */
  worktrees: { path: string; hasWork: boolean }[];
}

/** Something that could not be removed or was left on purpose. */
export interface RemovalLeft { kind: 'worktree' | 'session' | 'file'; what: string }
