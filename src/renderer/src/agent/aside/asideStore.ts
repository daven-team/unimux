/**
 * The side questions of the chats: what was asked and answered, and the text in the field. Only in memory, and only until the
 * panel closes: nothing of it is an event of the thread, so the log, the search and the unread mark never hear of it.
 */
import { create } from 'zustand';
import type { ChatResult } from '../../../../shared/chat';
import { MAX_ASIDE } from '../../../../shared/contextUse';
import { failureOf, type ChatFailure } from '../chatErrors';
import { chatHost } from '../chatHost';

export type AsidePair = { id: number; question: string } & (
  | { state: 'waiting' | 'stopping' | 'stopped' }
  | { state: 'answered'; answer: string }
  | { state: 'failed'; failure: ChatFailure }
);

export interface Aside {
  pairs: readonly AsidePair[];
  /** What is typed for the next question. */
  text: string;
}

const NOTHING: Aside = { pairs: [], text: '' };

/** By thread; only those whose panel is open or put away. */
const useStore = create<Readonly<Record<string, Aside>>>(() => ({}));

export const asideOf = (threadId: string): Aside => useStore.getState()[threadId] ?? NOTHING;
export const useAside = (threadId: string): Aside => useStore((all) => all[threadId] ?? NOTHING);

const isRunning = ({ state }: AsidePair): boolean => state === 'waiting' || state === 'stopping';

/** One question at a time. */
export const isAsking = ({ pairs }: Aside): boolean => pairs.some(isRunning);

export const isTooLong = (question: string): boolean => question.trim().length > MAX_ASIDE;

function change(threadId: string, next: Partial<Aside>): void {
  useStore.setState({ [threadId]: { ...asideOf(threadId), ...next } });
}

/** The panel is open, with nothing in it: the service may still know what was asked before the page loaded again. */
export function beginAside(threadId: string): void {
  change(threadId, {});
  if (!forgetting.has(threadId)) forgetInService(threadId);
}
export const isAsideOpen = (threadId: string): boolean => threadId in useStore.getState();
export const typeAside = (threadId: string, text: string): void => change(threadId, { text });

/** What closing would lose: an answer, or a text that was not asked yet. */
export const holdsSomething = ({ pairs, text }: Aside): boolean => text.trim() !== '' || pairs.some(({ state }) => state === 'answered');

/** The service still forgets the last questions of these threads: a new one waits, or it would be forgotten too. */
const forgetting = new Map<string, Promise<unknown>>();
let count = 0;

/** Asks what stands in the field. */
export function askTyped(threadId: string): void {
  const { text } = asideOf(threadId);
  if (askAside(threadId, text)) typeAside(threadId, '');
}

/** Whether the question is on its way: not an empty or a too long one, nor a second one at a time. */
export function askAside(threadId: string, question: string): boolean {
  const asked = question.trim();
  if (asked === '' || isTooLong(asked) || isAsking(asideOf(threadId))) return false;
  const id = ++count;
  change(threadId, { pairs: [...asideOf(threadId).pairs, { id, question: asked, state: 'waiting' }] });
  void answer(threadId, id, asked);
  return true;
}

/** The user wants the answer no more: the panel is closed (or was opened again), or they stopped it. */
const isUnwanted = (threadId: string, id: number): boolean => asideOf(threadId).pairs.find((pair) => pair.id === id)?.state !== 'waiting';
const NOT_ASKED = { ok: false, code: 'refused' } as const;

async function answer(threadId: string, id: number, question: string): Promise<void> {
  let result: ChatResult<{ answer: string }>;
  try {
    await forgetting.get(threadId);
    // An agent that sleeps starts for it, and it starts only in a folder the user trusts.
    result = await chatHost().withFolderTrust(async () => {
      // All that comes before it takes its time.
      if (isUnwanted(threadId, id)) return NOT_ASKED;
      const said = await window.mc.chat.askAside(threadId, question);
      // Nor is anything asked about the folder then.
      return !said.ok && isUnwanted(threadId, id) ? NOT_ASKED : said;
    });
  } catch (e) {
    result = { ok: false, ...failureOf(e) };
  }
  const { pairs } = asideOf(threadId);
  // The panel was closed meanwhile, or it was closed and opened again.
  if (!pairs.some((pair) => pair.id === id)) return;
  change(threadId, {
    pairs: pairs.map((pair): AsidePair => {
      if (pair.id !== id) return pair;
      if (result.ok) return { id, question, state: 'answered', answer: result.answer };
      return pair.state === 'stopping' ? { id, question, state: 'stopped' } : { id, question, state: 'failed', failure: { code: result.code, message: result.message, key: result.key } };
    }),
  });
}

/** Asks a question once more that had no answer. */
export function askAgain(threadId: string, { id, question }: AsidePair): void {
  const { pairs } = asideOf(threadId);
  if (isAsking({ pairs, text: '' })) return;
  change(threadId, { pairs: pairs.filter((pair) => pair.id !== id) });
  askAside(threadId, question);
}

export function stopAside(threadId: string): void {
  const { pairs } = asideOf(threadId);
  if (!pairs.some(({ state }) => state === 'waiting')) return;
  change(threadId, { pairs: pairs.map((pair): AsidePair => (pair.state === 'waiting' ? { id: pair.id, question: pair.question, state: 'stopping' } : pair)) });
  // The question itself answers that it was stopped. When even that fails, it goes on, and can be stopped again.
  const goOn = (): void => change(threadId, { pairs: asideOf(threadId).pairs.map((pair): AsidePair => (pair.state === 'stopping' ? { id: pair.id, question: pair.question, state: 'waiting' } : pair)) });
  window.mc.chat.stopAside(threadId).then(({ ok }) => { if (!ok) goOn(); }, goOn);
}

/** The panel is gone, and with it all that was asked. */
export function forgetAside(threadId: string): void {
  useStore.setState(({ [threadId]: _gone, ...others }) => others, true);
  forgetInService(threadId);
}

function forgetInService(threadId: string): void {
  const done: Promise<unknown> = window.mc.chat.closeAside(threadId).catch(() => {}).finally(() => { if (forgetting.get(threadId) === done) forgetting.delete(threadId); });
  forgetting.set(threadId, done);
}
