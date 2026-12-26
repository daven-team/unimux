/** What the user picked and wrote for the questions of an agent and did not send outlives this page, which goes a few minutes after
 *  its window was closed. Never what belongs to a secret: `questionDraft.ts` has none of that. */
import { SMALL_ANSWERS } from '../agent/draftsPlace';
import { allDrafts, hasAnswer, onDraft, putDrafts, threadOfDraft, type AnswerDraft, type QuestionDrafts, type QuestionsDraft } from '../agent/questionDraft';
import { getThread } from '../agent/threadIndex';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isAnswer = (v: unknown): v is AnswerDraft =>
  isObject(v) && typeof v.own === 'string' && typeof v.isOwn === 'boolean' && Array.isArray(v.picked) && v.picked.every((p) => typeof p === 'string');
const isDraft = (v: unknown): v is QuestionsDraft => isObject(v) && Number.isInteger(v.step) && isObject(v.answers) && Object.values(v.answers).every(isAnswer);

function read(): QuestionDrafts {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(SMALL_ANSWERS) ?? '{}');
    return isObject(all) ? Object.fromEntries(Object.entries(all).filter((entry): entry is [string, QuestionsDraft] => isDraft(entry[1]))) : {};
  } catch { return {}; }
}

/** The questions were answered or dropped while this page was not there. */
function isOver(key: string): boolean {
  const thread = getThread(threadOfDraft(key) ?? '');
  return thread !== undefined && thread.status !== 'needsYou' && !thread.needsYou && !thread.openQuestions;
}

function save(): void {
  const all = Object.fromEntries(Object.entries(allDrafts()).filter(([, draft]) => hasAnswer(draft)));
  try { localStorage.setItem(SMALL_ANSWERS, JSON.stringify(all)); } catch { /* full: they stay as long as the page */ }
}

/** Once, when the chats are known and before one is drawn. */
export function keepAnswers(): void {
  putDrafts(Object.fromEntries(Object.entries(read()).filter(([key]) => !isOver(key))));
  save();
  onDraft(save);
}
