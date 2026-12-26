/** What the user picked and wrote so far for the questions of an agent, and the answers that come out of it. */
import type { Answers, ApprovalQuestion, ThreadEvent } from '../../../shared/chatEvents';
import { chatWire } from './wire';

export interface AnswerDraft {
  /** Labels of choices. */
  picked: readonly string[];
  /** The user's own words. They stay while another choice is picked. */
  own: string;
  /** The own words count: always for a question without choices. */
  isOwn: boolean;
}

export interface QuestionsDraft {
  step: number;
  answers: Readonly<Record<string, AnswerDraft>>;
}

export const NO_ANSWER: AnswerDraft = { picked: [], own: '', isOwn: false };
const NOTHING: QuestionsDraft = { step: 0, answers: {} };

export const hasChoices = (q: ApprovalQuestion): boolean => (q.choices?.length ?? 0) > 0;
export const isSecretSet = (questions: readonly ApprovalQuestion[]): boolean => questions.some((q) => q.secret === true);
/** An own answer next to the choices; a question without any takes nothing else. */
export const takesOwn = (q: ApprovalQuestion): boolean => q.allowOther !== false;

/** The draft after a click on a choice: one more or one less where several count, else the only one. */
export function picking(q: ApprovalQuestion, draft: AnswerDraft, choice: string): AnswerDraft {
  if (!q.multiSelect) return { ...draft, picked: [choice], isOwn: false };
  const picked = draft.picked.includes(choice) ? draft.picked.filter((c) => c !== choice) : [...draft.picked, choice];
  return { ...draft, picked };
}

/** The draft with the own answer switched on or off. */
export function choosingOwn(q: ApprovalQuestion, draft: AnswerDraft, isOwn: boolean): AnswerDraft {
  return { ...draft, isOwn, picked: isOwn && !q.multiSelect ? [] : draft.picked };
}

/** Whether the composer may take the answer: never a secret, which is written only in its card. */
export const isWritten = (q: ApprovalQuestion): boolean => q.secret !== true && (!hasChoices(q) || takesOwn(q));

/** A, B, C. More choices than letters go on with numbers. */
export const letterOf = (at: number): string => (at < 26 ? String.fromCharCode(65 + at) : String(at + 1));

/** The choice a text names: by its own words or by the letter of its row. */
function namedChoice({ choices = [] }: ApprovalQuestion, text: string): string | undefined {
  const said = text.toLowerCase();
  return choices.find((choice) => choice.toLowerCase() === said) ?? (/^[a-z]$/.test(said) ? choices.find((_, at) => letterOf(at).toLowerCase() === said) : undefined);
}

/** The draft once the user wrote their answer: it stands beside the picked choices where several count, else in their place. */
export function inWords(q: ApprovalQuestion, draft: AnswerDraft, own: string): AnswerDraft {
  const choice = namedChoice(q, own);
  if (choice === undefined) return { ...choosingOwn(q, draft, true), own };
  return q.multiSelect && draft.picked.includes(choice) ? draft : picking(q, draft, choice);
}

/** The answer to one question; `null` while it has none. Several choices stay a list, so a comma in one parts nothing. */
export function answerOf(q: ApprovalQuestion, draft: AnswerDraft = NO_ANSWER): string | string[] | null {
  // Spaces may belong to a password.
  const own = q.secret ? draft.own : draft.own.trim();
  if (!hasChoices(q)) return own || null;
  // In the order of the choices, not of the clicks.
  const picked = (q.choices ?? []).filter((choice) => draft.picked.includes(choice));
  const given = draft.isOwn && own ? [...picked, own] : picked;
  if (given.length === 0) return null;
  return q.multiSelect ? given : given[given.length - 1];
}

/** Whether the user can go on from the question: one without choices may stay empty, and so may an optional one. */
export const isDone = (q: ApprovalQuestion, draft?: AnswerDraft): boolean => !hasChoices(q) || q.optional === true || answerOf(q, draft) !== null;

export function answersOf(questions: readonly ApprovalQuestion[], { answers }: QuestionsDraft): Answers {
  return Object.fromEntries(questions.flatMap((q) => {
    const answer = answerOf(q, answers[q.id]);
    return answer === null ? [] : [[q.id, answer]];
  }));
}

/** The place of a digit in the question: a choice, or the own answer behind them. */
export function digitPick(q: ApprovalQuestion, key: string): { choice: string } | 'own' | null {
  if (!/^[1-9]$/.test(key) || !hasChoices(q)) return null;
  const choices = q.choices ?? [];
  const at = Number(key) - 1;
  if (at < choices.length) return { choice: choices[at] };
  return at === choices.length && takesOwn(q) ? 'own' : null;
}

/** Whether anything is picked or written. */
export const hasAnswer = ({ answers }: QuestionsDraft): boolean => Object.values(answers).some(({ picked, own }) => picked.length > 0 || own.trim() !== '');

/** Drafts of cards that are not on screen now. In memory (the small chat saves them, `desk/smallAnswers.ts`), and never one of a
 *  set that asks for a secret. */
const drafts = new Map<string, QuestionsDraft>();
const MAX_DRAFTS = 50;

export type QuestionDrafts = Readonly<Record<string, QuestionsDraft>>;
/** Hear of every change; `isPut`: the draft came from elsewhere, so a card on screen has to take it over. */
const listeners = new Set<(key: string, draft: QuestionsDraft, isPut: boolean) => void>();
export function onDraft(listener: (key: string, draft: QuestionsDraft, isPut: boolean) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const tell = (key: string, isPut = false): void => { for (const listener of [...listeners]) listener(key, draftFor(key), isPut); };

/** The same for a request and for the open question it turns into, so nothing typed is lost when the time is up. */
export const draftKey = (threadId: string, questions: readonly ApprovalQuestion[]): string =>
  JSON.stringify([threadId, ...questions.map((q) => [q.id, q.text])]);

/** The thread of such a key. */
export function threadOfDraft(key: string): string | null {
  try {
    const [threadId] = JSON.parse(key) as unknown[];
    return typeof threadId === 'string' ? threadId : null;
  } catch { return null; }
}

export const allDrafts = (): QuestionDrafts => Object.fromEntries(drafts);
/** What was answered so far in the questions of a thread and not sent. */
export const draftsOf = (threadId: string): QuestionDrafts =>
  Object.fromEntries([...drafts].filter(([key, draft]) => threadOfDraft(key) === threadId && hasAnswer(draft)));

export const draftFor = (key: string): QuestionsDraft => drafts.get(key) ?? NOTHING;

/** The questions that wait from this event on. */
function askedBy(event: ThreadEvent): readonly ApprovalQuestion[] | undefined {
  if (event.type === 'approval') return event.request.questions;
  return event.type === 'itemStarted' && event.item.kind === 'question' ? event.item.questions : undefined;
}

/** A question that is over takes its draft along, unless the agent asks the same right then. */
function dropSettled(threadId: string, events: readonly ThreadEvent[]): void {
  for (const event of events) {
    if (event.type !== 'itemCompleted' || event.item.kind !== 'question') continue;
    const key = draftKey(threadId, event.item.questions);
    const isAskedAgain = events.some((e) => { const asked = askedBy(e); return asked !== undefined && draftKey(threadId, asked) === key; });
    if (!isAskedAgain) dropDraft(key);
  }
}
let watching = false;

export function keepDraft(key: string, questions: readonly ApprovalQuestion[], draft: QuestionsDraft): void {
  if (isSecretSet(questions)) return;
  keep(key, draft);
  tell(key);
}

/** Takes over what was answered elsewhere; what is answered here to other questions of the set stays. */
export function putDrafts(all: QuestionDrafts): void {
  for (const [key, { step, answers }] of Object.entries(all)) {
    keep(key, { step, answers: { ...draftFor(key).answers, ...answers } });
    tell(key, true);
  }
}

/** Forgets what another window took over, also in the cards on screen. */
export function takeBackDrafts(all: QuestionDrafts): void {
  for (const [key, draft] of Object.entries(all)) {
    // Answered further meanwhile: that stays.
    if (drafts.get(key) !== draft) continue;
    drafts.delete(key);
    tell(key, true);
  }
}

function keep(key: string, draft: QuestionsDraft): void {
  if (!watching) chatWire().onEvents(dropSettled);
  watching = true;
  drafts.delete(key);
  drafts.set(key, draft);
  if (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value!);
}

export const dropDraft = (key: string): void => { if (drafts.delete(key)) tell(key); };
