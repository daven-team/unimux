/** What is written in each composer (kept while another thread is shown) and what was sent from it; lives as long as the window.
 *  The drafts of the last run are there from the start: whoever puts a text into a composer finds what was begun in it
 *  (`composerDrafts.ts` saves them). */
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
  /** How many drops, pastes and chosen files are not through yet, a file whose path is still asked for among them. */
  reading?: number;
  /** The user sent the message while something was still being added to it. It goes as it is then, so nobody writes on. */
  due?: boolean;
  /** The message that is on its way to a thread. It counts as written while the user is asked about the folder. */
  sending?: ComposerMessage;
  /** The first message of a draft is on its way: a second one would start a second thread. */
  starting?: boolean;
  /** What was sent here from elsewhere while the message was `due` or `starting`: it comes behind it, or goes to its thread. */
  later?: string;
  /** Why the last message did not go out. */
  failure?: ChatFailure;
}

const EMPTY: ComposerContent = { text: '', attachments: [] };
const HISTORY_MAX = 20;

export const DRAFTS_KEY = 'unimux.composerDrafts';

export interface SavedDraft extends ComposerMessage {
  at: number;
}

export type Drafts = Readonly<Record<string, SavedDraft>>;

const isAttachment = (a: unknown): a is Attachment => typeof a === 'object' && a !== null && typeof (a as Attachment).path === 'string' && typeof (a as Attachment).kind === 'string';

/** The saved drafts; what is no draft is left out. */
export function parseDrafts(raw: string | null): Drafts {
  let all: unknown;
  try { all = JSON.parse(raw ?? '{}'); } catch { return {}; }
  if (typeof all !== 'object' || all === null) return {};
  return Object.fromEntries(Object.entries(all).flatMap(([key, value]: [string, unknown]) => {
    if (typeof value !== 'object' || value === null) return [];
    const { text, attachments, at } = value as Partial<SavedDraft>;
    if (typeof text !== 'string') return [];
    const kept = Array.isArray(attachments) ? attachments.filter(isAttachment) : [];
    return text || kept.length > 0 ? [[key, { text, attachments: kept, at: typeof at === 'number' ? at : 0 }]] : [];
  }));
}

function readDrafts(): Drafts {
  try { return parseDrafts(localStorage.getItem(DRAFTS_KEY)); } catch { return {}; }
}

/** What the last run left. */
export const lastDrafts = readDrafts();

/** Tells the service which pictures of the last run a composer still has: otherwise it clears them up after a week. */
export async function keepLastDrafts(): Promise<void> {
  const drafts = Object.values(lastDrafts).flatMap(({ attachments }) => attachments.flatMap(({ draft }) => draft ?? []));
  await window.mc.chat.media.keepDrafts([...new Set(drafts)]);
}

/** By composer: the id of its thread, or `draftKey`. */
export const useContents = create<Readonly<Record<string, ComposerContent>>>(
  () => Object.fromEntries(Object.entries(lastDrafts).map(([key, { text, attachments }]) => [key, { text, attachments }])),
);
const sent = new Map<string, readonly string[]>();

export const draftKey = ({ agentRef, projectId }: Pick<DraftThread, 'agentRef' | 'projectId'>): string => `draft:${agentRef}:${projectId}`;

export const contentOf = (key: string): ComposerContent => useContents.getState()[key] ?? EMPTY;

/** Whether nothing is written in a composer, on its way from it or about to come into it. */
export function isEmptyContent(key: string): boolean {
  const { text, attachments, sending, starting } = contentOf(key);
  return text.trim() === '' && attachments.length === 0 && !sending && !starting && !isAdding(contentOf(key));
}

export const useComposerContent = (key: string): ComposerContent => useContents((all) => all[key] ?? EMPTY);

export function changeContent(key: string, change: Partial<ComposerContent>): void {
  useContents.setState((all) => ({ ...all, [key]: { ...(all[key] ?? EMPTY), ...change } }));
}

/** Whether something is still being added to the message. */
export const isAdding = ({ adding = 0, reading = 0 }: ComposerContent): boolean => adding + reading > 0;

/** Does `work`, which adds something to the message. The message waits for it from the first moment on. */
export async function whileReading<T>(key: string, work: () => Promise<T>): Promise<T> {
  const count = (by: 1 | -1): void => changeContent(key, { reading: Math.max(0, (contentOf(key).reading ?? 0) + by) });
  count(1);
  try {
    return await work();
  } finally {
    count(-1);
  }
}

/** Calls `send` when everything is there that is still being added to the message, also when the user is in another thread by
 *  then. Not when `due` is taken back before, or the composer is forgotten. */
export function sendWhenAdded(key: string, send: () => void): void {
  changeContent(key, { due: true });
  const stop = useContents.subscribe((all) => {
    const now = all[key];
    if (now?.due && isAdding(now)) return;
    stop();
    if (!now?.due) return;
    changeContent(key, { due: false });
    send();
  });
}

/** Puts a message that did not go out, or a text that lost its place, above what was written meanwhile. */
export function returnToContent(key: string, { text, attachments }: ComposerMessage): void {
  const now = contentOf(key);
  changeContent(key, {
    text: [text, now.text].filter((part) => part !== '').join('\n'),
    attachments: [...attachments, ...now.attachments],
  });
}

const joined = (before: string, text: string): string => (before && !before.endsWith('\n') ? `${before}\n${text}` : before + text);

/** Adds a text at the end of what is written in a composer, in a line of its own. */
export function appendToComposer(key: string, text: string): void {
  changeContent(key, { text: joined(contentOf(key).text, text) });
}

/** Keeps a text until the message that is on its way from a composer is gone or stays. */
export function addForLater(key: string, text: string): void {
  changeContent(key, { later: joined(contentOf(key).later ?? '', text) });
}

/** What `addForLater` kept, which the composer has no more. */
export function takeLater(key: string): string {
  const { later = '' } = contentOf(key);
  if (later) changeContent(key, { later: undefined });
  return later;
}

/** The texts sent from a thread, the newest last. */
export const sentTexts = (threadId: string): readonly string[] => sent.get(threadId) ?? [];

export function rememberSent(threadId: string, text: string): void {
  if (!text.trim()) return;
  sent.set(threadId, [...sentTexts(threadId).filter((t) => t !== text), text].slice(-HISTORY_MAX));
}
