// What goes with an agent or a chat that the user removes for good; the mirror of Rust `unimux_chat::removal`.
import type { ProviderId } from './providers';

export type RemovalTarget = { agentRef: string } | { threadId: string };

export interface RemovalFacts {
  /** The name of the list these facts tell about: what the user agrees to is carried out by it. */
  plan: string;
  /** The file of the agent, which goes to the bin; absent for a chat and for an agent whose file is gone. */
  file?: string;
  /** The list of chats was damaged: nothing of the chats is deleted, they go to the archive. */
  onlyArchive?: true;
  chats: number;
  /** Of them: in the archive. */
  archived: number;
  /** Of them: an agent works there now. */
  working: number;
  /** Of them: a question waits for the user. */
  asking: number;
  /** Messages that wait in their queues. */
  queued: number;
  files: number;
  bytes: number;
  /** The projects the chats are in, by their ids. */
  projects: string[];
  /** They only start this agent, so they go. */
  routines: NamedRow[];
  /** They have a step for it and stay. */
  workflows: NamedRow[];
  /** The routines that start such a workflow: they stay, turned off. */
  paused: NamedRow[];
  /** What its chats wait for. */
  waits: number;
  /** Its cards on the dashboard; they stay. */
  cards: number;
  /** The names of the groups the agent is in. */
  groups: string[];
  /** `history`: what becomes of the history the provider keeps itself; `missing`: it is not in `place`. `place`: where it lies, when that is known. */
  providers: { provider: ProviderId; sessions: number; history: 'deleted' | 'archived' | 'missing' | 'stays'; place?: string }[];
  /** `hasWork`: it has work that is nowhere else, so it stays. */
  worktrees: { path: string; hasWork: boolean }[];
}

export interface NamedRow { id: string; name: string }

/** What the user agreed to. */
export interface RemovalChoice {
  /** `RemovalFacts.plan`. */
  plan: string;
  /** The chats go to the archive and keep all that is theirs. */
  keepChats?: boolean;
  /** The bin does not take the file, and the user wants it gone all the same. */
  isForGood?: boolean;
}

/** `left`: it is gone, but for this. `changed`: nothing was removed, there is more than the user agreed to. `noBin`: nothing was removed, the bin does not take this file. */
export type RemovalAnswer = { left: RemovalLeft[] } | { changed: RemovalFacts } | { noBin: string };

/** Something that could not be removed or was left on purpose. */
export interface RemovalLeft { kind: 'worktree' | 'session' | 'file'; what: string }
