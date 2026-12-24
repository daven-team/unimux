/** What is written in each composer (kept while another thread is shown) and what was sent from it; lives as long as the window. */
import { create } from 'zustand';
import type { Attachment, PermissionLevel } from '../../../shared/chat';
import type { ChatFailure } from './chatErrors';

/** A thread that starts with its first message. */
export interface DraftThread {
  agentRef: string;
  projectId: string;
  model: string | null;
  /** Only what the user picked here: until then the agent's own level holds (`permissionOfDraft`). */
  permission: PermissionLevel | null;
}

export interface ComposerMessage {
  text: string;
  /** A picture with a `draft` is not in a thread yet. */
  attachments: readonly Attachment[];
}

export interface ComposerContent extends ComposerMessage {
  /** How many pictures are being added: the message waits for them. */
  adding?: number;
  /** The message that is on its way to a thread. It counts as written while the user is asked about the folder. */
  sending?: ComposerMessage;
  /** The first message of a draft is on its way: a second one would start a second thread. */
  starting?: boolean;
  /** Why the last message did not go out. */
  failure?: ChatFailure;
}

const EMPTY: ComposerContent = { text: '', attachments: [] };
const HISTORY_MAX = 20;

/** By composer: the id of its thread, or `draftKey`. */
export const useContents = create<Readonly<Record<string, ComposerContent>>>(() => ({}));
const sent = new Map<string, readonly string[]>();

export const draftKey = ({ agentRef, projectId }: Pick<DraftThread, 'agentRef' | 'projectId'>): string => `draft:${agentRef}:${projectId}`;

export const contentOf = (key: string): ComposerContent => useContents.getState()[key] ?? EMPTY;

export const useComposerContent = (key: string): ComposerContent => useContents((all) => all[key] ?? EMPTY);

export function changeContent(key: string, change: Partial<ComposerContent>): void {
  useContents.setState((all) => ({ ...all, [key]: { ...(all[key] ?? EMPTY), ...change } }));
}

/** Puts a message that did not go out, or a text that lost its place, above what was written meanwhile. */
export function returnToContent(key: string, { text, attachments }: ComposerMessage): void {
  const now = contentOf(key);
  changeContent(key, {
    text: [text, now.text].filter((part) => part !== '').join('\n'),
    attachments: [...attachments, ...now.attachments],
  });
}

/** Adds a text at the end of what is written in a composer, in a line of its own. */
export function appendToComposer(key: string, text: string): void {
  const now = contentOf(key).text;
  changeContent(key, { text: now && !now.endsWith('\n') ? `${now}\n${text}` : now + text });
}

/** The texts sent from a thread, the newest last. */
export const sentTexts = (threadId: string): readonly string[] => sent.get(threadId) ?? [];

export function rememberSent(threadId: string, text: string): void {
  if (!text.trim()) return;
  sent.set(threadId, [...sentTexts(threadId).filter((t) => t !== text), text].slice(-HISTORY_MAX));
}
