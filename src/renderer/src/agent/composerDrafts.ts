/** What is written in the composers survives a restart: it lies in the storage of the window. Of a picture only its name in the
 *  app (`Attachment.media`, `draft`) is saved. A message that the service has is not saved: it would come back after it was sent. */
import type { Attachment } from '../../../shared/chat';
import { getS, useStore } from '../store';
import { useContents, type ComposerContent, type ComposerMessage } from './composerContent';
import { dropPictures } from './pictureCopy';
import { useTrustQuestion } from './folderTrust';
import { getThread } from './threadIndex';

const KEY = 'unimux.composerDrafts';
const DELAY_MS = 500;
const FORGET_MS = 30_000;
/** The oldest go first. */
const MAX_DRAFTS = 100;
const MAX_CHARS = 2_000_000;

interface SavedDraft extends ComposerMessage {
  at: number;
}

type Drafts = Readonly<Record<string, SavedDraft>>;

let saved: Drafts = {};
let shown: Readonly<Record<string, ComposerContent>> = {};
let timer: number | undefined;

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

/** The newest drafts that fit. */
export function fitDrafts(drafts: Drafts): Drafts {
  let room = MAX_CHARS;
  const newest = Object.entries(drafts).sort(([, a], [, b]) => b.at - a.at).slice(0, MAX_DRAFTS);
  return Object.fromEntries(newest.filter(([, draft]) => (room -= JSON.stringify(draft).length) >= 0));
}

/** What of a composer is only in this window; `isAsking`: a message on its way waits for the answer about its folder. */
export function unsentOf({ text, attachments, starting, sending }: ComposerContent, isAsking: boolean): ComposerMessage {
  const written: ComposerMessage = starting && !isAsking ? { text: '', attachments: [] } : { text, attachments };
  if (!sending || !isAsking) return written;
  return { text: [sending.text, written.text].filter(Boolean).join('\n'), attachments: [...sending.attachments, ...written.attachments] };
}

/** Writes what changed since the last time. A window that shows no chat changes nothing, so it writes nothing. */
export function flushComposerDrafts(): void {
  window.clearTimeout(timer);
  timer = undefined;
  const all = useContents.getState();
  const isAsking = useTrustQuestion.getState().isOpen;
  const next: Record<string, SavedDraft> = {};
  for (const [key, content] of Object.entries(all)) {
    const { text, attachments } = unsentOf(content, isAsking);
    if (!text && attachments.length === 0) continue;
    const before = saved[key];
    next[key] = before?.text === text && before.attachments === attachments ? before : { text, attachments, at: Date.now() };
  }
  const keys = Object.keys(next);
  if (keys.length === Object.keys(saved).length && keys.every((key) => next[key] === saved[key])) return;
  saved = next;
  try { localStorage.setItem(KEY, JSON.stringify(fitDrafts(next))); } catch { /* full: the text stays in this run */ }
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

/** Brings the drafts of the last run back and saves them from now on. */
function restore(): void {
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEY); } catch { /* nothing to bring back */ }
  saved = parseDrafts(raw);
  const contents = Object.fromEntries(Object.entries(saved).map(([key, { text, attachments }]) => [key, { text, attachments }]));
  // What was put into a composer before this ran goes first.
  const isWritten = ([, { text, attachments }]: [string, ComposerContent]): boolean => text !== '' || attachments.length > 0;
  useContents.setState((now) => ({ ...now, ...contents, ...Object.fromEntries(Object.entries(now).filter(isWritten)) }));
  shown = useContents.getState();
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
    if (gone.length > 0) forgetComposer((key) => key.startsWith('draft:') && gone.some((end) => key.endsWith(end)));
  });
}

restore();
