// The pins and reactions the user put on messages; the mirror of Rust `unimux_chat::marks`, which keeps them in
// `<data>/chat/marks/<threadId>.json`.
import type { ChatThread } from './chat';

/** In the order they stand in the menu. */
export const REACTIONS = ['yes', 'no', 'heart', 'laugh', 'look', 'done'] as const;
export type Reaction = (typeof REACTIONS)[number];

export interface MessageMark {
  /** When, in ms. */
  pinnedAt?: number;
  reaction?: Reaction;
  /** The agent heard of the reaction with a message of the user. */
  reactionTold?: true;
  /** What the message says, in one line, and who wrote it. */
  said?: ChatThread['lastMessage'];
}

export interface ChatMarks { items: Record<string /* itemId */, MessageMark> }

/** What is absent stays; `reaction: null` takes the reaction back. */
export interface MarkPatch { pinned?: boolean; reaction?: Reaction | null }

/** What `chat:marksChanged` says. */
export interface MarksChange { threadId: string; marks: ChatMarks }
