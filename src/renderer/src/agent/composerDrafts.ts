/** What is written in the composers survives a restart: it lies in the storage of the window. Of a picture only its name in the
 *  app (`Attachment.media`, `draft`) is saved. A message that the service has is not saved: it would come back after it was sent. */
import { getS, useStore } from '../store';
import { isDraftKey, joinMessages, lastDrafts, otherDrafts, useContents, type ComposerContent, type ComposerMessage, type Drafts, type SavedDraft } from './composerContent';
import { DRAFTS_KEY } from './draftsPlace';
import { dropPictures } from './pictureCopy';
import { useTrustQuestion } from './trustQuestion';
import { getThread } from './threadIndex';

const DELAY_MS = 500;
const FORGET_MS = 30_000;
/** The oldest go first. */
const MAX_DRAFTS = 100;
const MAX_CHARS = 2_000_000;

let saved: Drafts = lastDrafts;
let shown = useContents.getState();
let timer: number | undefined;
/** The threads with something written, as the service knows them. */
let told: string | undefined;

const threadsOf = (drafts: object): string[] => Object.keys(drafts).filter((key) => !isDraftKey(key));

/** The newest drafts that fit. */
export function fitDrafts(drafts: Drafts): Drafts {
  let room = MAX_CHARS;
  const newest = Object.entries(drafts).sort(([, a], [, b]) => b.at - a.at).slice(0, MAX_DRAFTS);
  return Object.fromEntries(newest.filter(([, draft]) => (room -= JSON.stringify(draft).length) >= 0));
}

/** What of a composer is only in this window; `isAsking`: a message on its way waits for the answer about its folder. */
export function unsentOf({ text, attachments, quotes, starting, sending, later, kept, leaving }: ComposerContent, isAsking: boolean): ComposerMessage {
  const field: ComposerMessage = starting && !isAsking ? { text: '', attachments: [] } : { text, attachments, quotes };
  const own = kept ? joinMessages(kept, field) : field;
  const here = later ? joinMessages(own, { text: later, attachments: [] }) : own;
  const written = leaving ? joinMessages(leaving, here) : here;
  return sending && isAsking ? joinMessages(sending, written) : written;
}

/** Writes what changed since the last time. A window that shows no chat changes nothing, so it writes nothing. */
export function flushComposerDrafts(): void {
  window.clearTimeout(timer);
  timer = undefined;
  const all = useContents.getState();
  const isAsking = useTrustQuestion.getState().isOpen;
  const next: Record<string, SavedDraft> = {};
  for (const [key, content] of Object.entries(all)) {
    const { text, attachments, quotes } = unsentOf(content, isAsking);
    if (!text && attachments.length === 0 && !quotes?.length) continue;
    const before = saved[key];
    next[key] = before?.text === text && before.attachments === attachments && before.quotes === quotes ? before : { text, attachments, quotes, at: Date.now() };
  }
  const keys = Object.keys(next);
  // Each window says the threads of both: the service knows one list, and the other window may not be open.
  void tellThreads([...new Set([...threadsOf(next), ...threadsOf(otherDrafts())])]);
  if (keys.length === Object.keys(saved).length && keys.every((key) => next[key] === saved[key])) return;
  saved = next;
  try { localStorage.setItem(DRAFTS_KEY, JSON.stringify(fitDrafts(next))); } catch { /* full: the text stays in this run */ }
}

/** A thread with a draft never goes into the archive by itself, and none does before the first word of a window. */
async function tellThreads(threadIds: string[]): Promise<void> {
  const now = JSON.stringify(threadIds.sort());
  if (now === told) return;
  told = now;
  try { await window.mc.chat.draftThreads(threadIds); } catch { told = undefined; }
}

/** Forgets what is written for a thread or a project that is gone, with its pictures. */
export function forgetComposer(isGone: (key: string) => boolean): void {
  const all = useContents.getState();
  const gone = Object.keys(all).filter(isGone);
  if (gone.length === 0) return;
  for (const key of gone) dropPictures(all[key].attachments);
  useContents.setState(Object.fromEntries(Object.entries(all).filter(([key]) => !gone.includes(key))), true);
  flushComposerDrafts();
}

/** Saves the drafts from now on, and what was written before this ran. */
function follow(): void {
  useContents.subscribe((all) => {
    if (all === shown) return;
    shown = all;
    timer ??= window.setTimeout(flushComposerDrafts, DELAY_MS);
  });
  useTrustQuestion.subscribe(flushComposerDrafts);
  // The window may end without the delay running out.
  window.addEventListener('beforeunload', flushComposerDrafts);
  document.addEventListener('visibilitychange', flushComposerDrafts);
  window.mc.on('app:before-quit', flushComposerDrafts);
  // A thread whose start was refused goes too, and its text is on its way back to the composer of the draft then.
  window.mc.on('chat:threads', ({ removed }) => {
    if (removed.length > 0) window.setTimeout(() => forgetComposer((key) => removed.includes(key) && !getThread(key)), FORGET_MS);
  });
  useStore.subscribe((now, before) => {
    if (now.s.projects === before.s.projects || !before.s.projects.length) return;
    const gone = before.s.projects.filter(({ id }) => !getS().projects.some((p) => p.id === id)).map(({ id }) => `:${id}`);
    if (gone.length > 0) forgetComposer((key) => isDraftKey(key) && gone.some((end) => key.endsWith(end)));
  });
}

follow();
flushComposerDrafts();
