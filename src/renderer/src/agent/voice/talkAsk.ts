/** What waits for the user in the chat of a conversation, and what is said of it. A voice never decides: a permission, a plan, the
 *  trust in a folder and the form of a program are answered on the screen alone. */
import type { Language } from '../../../../shared/languages';
import type { ApprovalQuestion, ApprovalRequest } from '../../../../shared/chatEvents';
import { guessLanguage, saysOnly, spokenPieces } from '../../../../shared/spokenText';
import type { Ask } from '../../../../shared/voiceTalk';
import { visibleText } from '../../dashboard/scriptText';
import { isThreadInFront } from '../agentUi';
import { useFirstSendCards } from '../firstSendCards';
import { fieldCard } from '../questionAnswer';
import { draftKey } from '../questionDraft';
import { pendingApprovalKeys, type ThreadModel } from '../threadModel';
import type { SpokenPart } from './answerFeed';

/** A question whose answers go to a program, where "true" may mean "do it" (`QuestionCard.tsx` calls it a form of a server). */
function isForm({ details }: ApprovalRequest): boolean {
  if (typeof details !== 'object' || details === null) return false;
  const { server, requestedSchema } = details as { server?: unknown; requestedSchema?: unknown };
  return requestedSchema !== undefined || typeof server === 'string' && server !== '';
}

/** The question on the screen that takes an answer in words, by the id of its card. */
export function questionCardOf(threadId: string): string | null {
  const card = isThreadInFront(threadId) ? fieldCard(threadId) : null;
  return card?.kind === 'question' && !card.isForm ? card.id : null;
}

/** `model`: null in an empty chat, whose first message may wait for the trust in its folder. */
export function askOf(key: string, model: ThreadModel | null): Ask | null {
  if (useFirstSendCards.getState()[key]) return { kind: 'decide', id: 'first' };
  if (!model) return null;
  const waiting = pendingApprovalKeys(model).map((id) => ({ id, entry: model.entries.get(id) }));
  const requests = waiting.flatMap(({ entry }) => (entry?.kind === 'approval' ? [entry.request] : []));
  const decision = requests.find((request) => request.kind !== 'question' || request.app !== undefined || isForm(request));
  if (decision) return { kind: 'decide', id: decision.requestId };
  if (waiting.length === 0) return null;
  const card = questionCardOf(model.threadId);
  if (card !== null) return { kind: 'answer', id: card };
  return requests.length > 0 ? { kind: 'elsewhere', id: requests[0].requestId } : { kind: 'told', id: waiting[0].id };
}

/** The question of a card: the id has the questions of the request and the place of this one. */
function questionOf(card: string, model: ThreadModel): ApprovalQuestion | undefined {
  for (const id of pendingApprovalKeys(model)) {
    const entry = model.entries.get(id);
    const questions = entry?.kind === 'approval' ? entry.request.questions : entry?.kind === 'item' && entry.item.kind === 'question' ? entry.item.questions : undefined;
    const at = questions?.findIndex((_, step) => `${draftKey(model.threadId, questions)}/${step}` === card) ?? -1;
    if (at >= 0) return questions![at];
  }
  return undefined;
}

/** The choice of a question on the screen that somebody names, as the card has it; null when they say anything else. */
export function choiceNamed(card: string | null, model: ThreadModel | null, words: string): string | null {
  const question = card !== null && model ? questionOf(card, model) : undefined;
  return question?.choices?.find((choice) => saysOnly(words, choice)) ?? null;
}

/** What is said of it. `language`: the one of the answers. */
export function wordsOfAsk({ kind, id }: Ask, model: ThreadModel | null, language: Language): SpokenPart[] {
  if (kind === 'decide') return [{ key: 'Agent prosi o zgodę. Zdecyduj na ekranie.', language }];
  const question = kind === 'answer' && model ? questionOf(id, model) : undefined;
  if (!question) return [{ key: 'Agent ma pytanie. Odpowiedz na czacie.', language }];
  // A choice is read like a sentence of its own.
  const text = [question.text, ...question.choices ?? []].map(visibleText).join('\n\n');
  const own = guessLanguage(text) ?? language;
  return spokenPieces(text, true).flatMap((piece): SpokenPart[] => ('text' in piece ? [{ text: piece.text, language: own }] : []));
}
