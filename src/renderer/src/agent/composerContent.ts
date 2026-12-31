/** What is written in each composer (kept while another thread is shown) and what was sent from it; lives as long as the window.
 *  The drafts of the last run are there from the start: whoever puts a text into a composer finds what was begun in it
 *  (`composerDrafts.ts` saves them). */
import { create } from 'zustand';
import type { Attachment, PermissionLevel } from '../../../shared/chat';
import type { ProviderId } from '../../../shared/providers';
import type { ChatFailure } from './chatErrors';
import { DRAFTS_KEY, OTHER_DRAFTS_KEY } from './draftsPlace';
import { splitQuotes } from './quotes';

/** A thread that starts with its first message. */
export interface DraftThread {
  agentRef: string;
  projectId: string;
  model: string | null;
  effort?: string | null;
  /** The provider the user picked for this chat alone, in place of the one of the agent's file. */
  provider?: ProviderId;
  /** Only what the user picked here: until then the agent's own level holds (`permissionOfDraft`). */
  permission: PermissionLevel | null;
  /** The field on the page of all threads: what is written there stays whomever it goes to. */
  isOnPage?: true;
  /** 1.3.1: the group of accounts the user picked for this chat alone. */
  accountGroup?: string;
}

export interface ComposerMessage {
  /** What the user quotes, without the signs of a quote; it is sent in the text, above the words (`withQuotes`). */
  quotes?: readonly string[];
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
  /** What was written in an empty chat that begins with something the user said: it goes on in the field of the thread. */
  kept?: ComposerMessage;
  /** What the other window is about to take, the main one from the small chat. Until it says so it is only here. */
  leaving?: ComposerMessage;
  /** The user sent the text in the small chat, which could not: it goes out as soon as this composer is there. */
  goes?: boolean;
  /** Why the last message did not go out. */
  failure?: ChatFailure;
}

const EMPTY: ComposerContent = { text: '', attachments: [] };
const HISTORY_MAX = 20;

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
    const { text, attachments, quotes, at } = value as Partial<SavedDraft>;
    if (typeof text !== 'string') return [];
    const kept = Array.isArray(attachments) ? attachments.filter(isAttachment) : [];
    const quoted = Array.isArray(quotes) ? quotes.filter((quote) => typeof quote === 'string' && quote !== '') : [];
    return text || kept.length > 0 || quoted.length > 0
      ? [[key, { text, attachments: kept, ...(quoted.length > 0 && { quotes: quoted }), at: typeof at === 'number' ? at : 0 }]] : [];
  }));
}

function readDrafts(key: string): Drafts {
  try { return parseDrafts(localStorage.getItem(key)); } catch { return {}; }
}

/** What the last run left. */
export const lastDrafts = readDrafts(DRAFTS_KEY);

/** What the other window has: the small chat, or for that one the main window. */
export const otherDrafts = (): Drafts => readDrafts(OTHER_DRAFTS_KEY);

/** Tells the service which pictures of the last run a composer of either window still has: otherwise it clears them up after a
 *  week. Only the main window says so, once. */
export async function keepLastDrafts(): Promise<void> {
  const drafts = [lastDrafts, otherDrafts()].flatMap((all) => Object.values(all)).flatMap(({ attachments }) => attachments.flatMap(({ draft }) => draft ?? []));
  await window.mc.chat.media.keepDrafts([...new Set(drafts)]);
}

/** By composer: the id of its thread, or `draftKey`. */
export const useContents = create<Readonly<Record<string, ComposerContent>>>(
  () => Object.fromEntries(Object.entries(lastDrafts).map(([key, { at: _, ...message }]) => [key, message])),
);
const sent = new Map<string, readonly string[]>();

/** The key of the field on the page of all threads. No agent has it, as every `agentRef` has a ":". */
export const PAGE_DRAFT = 'draft:page';

export const draftKey = ({ agentRef, projectId, isOnPage }: Pick<DraftThread, 'agentRef' | 'projectId' | 'isOnPage'>): string => (isOnPage ? PAGE_DRAFT : `draft:${agentRef}:${projectId}`);
/** Whether a composer is the one of an empty chat. */
export const isDraftKey = (key: string): boolean => key.startsWith('draft:');

export const contentOf = (key: string): ComposerContent => useContents.getState()[key] ?? EMPTY;

/** Whether nothing is written in a composer, on its way from it or about to come into it. */
export function isEmptyContent(key: string): boolean {
  const { text, attachments, quotes = [], sending, starting, leaving } = contentOf(key);
  return text.trim() === '' && quotes.length === 0 && attachments.length === 0 && !sending && !starting && !leaving && !isAdding(contentOf(key));
}

export const useComposerContent = (key: string): ComposerContent => useContents((all) => all[key] ?? EMPTY);

export function changeContent(key: string, change: Partial<ComposerContent>): void {
  useContents.setState((all) => ({ ...all, [key]: { ...(all[key] ?? EMPTY), ...change } }));
}

/** Whether something is still being added to the message. */
export const isAdding = ({ adding = 0, reading = 0 }: ComposerContent): boolean => adding + reading > 0;

/** Resolves once nothing is being added to the message any more. */
export const whenAdded = (key: string): Promise<void> => whenContent(key, (now) => !isAdding(now));

/** Resolves once `holds` is true for a composer. */
export function whenContent(key: string, holds: (now: ComposerContent) => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = (): boolean => holds(contentOf(key));
    if (check()) return resolve();
    const stop = useContents.subscribe(() => {
      if (!check()) return;
      stop();
      resolve();
    });
  });
}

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

/** A message as it was sent, with the quotes above its words taken out of the text again. */
function takenApart({ quotes, text, attachments }: ComposerMessage): ComposerMessage {
  if (quotes) return { quotes, text, attachments };
  const split = splitQuotes(text, attachments.length > 0);
  return { quotes: split.quotes, text: split.text, attachments };
}

/** One message out of two; `above` is first in the text, the quotes and the pictures. */
export function joinMessages(above: ComposerMessage, below: ComposerMessage): ComposerMessage {
  const first = takenApart(above);
  const quotes = [...first.quotes!, ...below.quotes ?? []];
  return {
    text: [first.text, below.text].filter((part) => part !== '').join('\n'),
    attachments: [...first.attachments, ...below.attachments],
    ...(quotes.length > 0 && { quotes }),
  };
}

/** Puts a message that did not go out, or a text that lost its place, above what was written meanwhile. */
export function returnToContent(key: string, message: ComposerMessage): void {
  changeContent(key, joinMessages(message, contentOf(key)));
}

/** Puts a quote above the field of a composer; the one that stands there last does not come twice. */
export function addQuote(key: string, quote: string): void {
  const { quotes = [] } = contentOf(key);
  const said = quote.trim();
  if (said !== '' && quotes.at(-1) !== said) changeContent(key, { quotes: [...quotes, said] });
}

export function removeQuote(key: string, index: number): void {
  const quotes = contentOf(key).quotes?.filter((_, i) => i !== index);
  changeContent(key, { quotes: quotes?.length ? quotes : undefined });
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
