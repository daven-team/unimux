// What a turn did and how long each step of it took; the mirror of Rust `unimux_chat::trace`, which computes it from the log.
import type { TokenCounts } from './chatEvents';

/** `waiting`: for the user; `agent`: another agent worked. */
export type TraceKind = 'thinking' | 'answer' | 'tool' | 'waiting' | 'agent' | 'model';

/** Times are ms since the epoch; `endedAt: null`: it goes on. */
export interface TraceStep {
  id: string;
  kind: TraceKind;
  /** The item of the chat it is about. */
  itemId?: string;
  /** At most 300 characters, secrets masked; `error` too. */
  label: string;
  startedAt: number;
  endedAt: number | null;
  failed?: true;
  error?: string;
  /** Its time follows from its neighbours: the log has none for it. */
  estimated?: true;
}

export interface TurnTrace {
  turnId: string;
  startedAt: number;
  endedAt: number | null;
  /** At most 500. */
  steps: TraceStep[];
  tools: number;
  errors: number;
  tokens?: TokenCounts;
  costUsd?: number;
  /** The id of the step that took the longest. */
  slowest?: string;
}
