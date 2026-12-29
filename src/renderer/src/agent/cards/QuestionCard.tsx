/** Questions of an agent, one at a time: the choices are rows to click, an answer in the user's own words is written in the composer. */
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import type { Answers, ApprovalOption, ApprovalQuestion } from '../../../../shared/chatEvents';
import { visibleText } from '../../dashboard/scriptText';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { cx } from '../../ui/cx';
import { Field } from '../../ui/Field';
import { Icon } from '../../ui/Icon';
import { Input } from '../../ui/Input';
import { defaultDeny, questionDecision } from '../approvalKeys';
import { chatHost } from '../chatHost';
import { changeContent, contentOf, returnToContent } from '../composerContent';
import { composerField } from '../composerField';
import { answerInField, setWordsAside, useFieldCard, useHasWords, useNoteBegun, wordsFor, writing } from '../questionAnswer';
import {
  answersOf, choosingOwn, digitPick, draftFor, draftKey, dropDraft, hasAnswer, hasChoices, inWords, isDone, isWritten, keepDraft, letterOf, NO_ANSWER, onDraft, picking, takesOwn,
  type AnswerDraft, type QuestionsDraft,
} from '../questionDraft';
import type { OpenQuestion } from '../threadStore';
import { isTextField, OptionButton, RequestCard, TWICE_MS, useRespond, useSendAnswer, type RequestProps } from './RequestCard';
import { useRowThread } from './threadContext';

/** How long a click on a choice may be changed by another one before it is the answer. */
export const CHOICE_MS = 250;

/** The field for a secret: the only answer in words that is written in the card. */
const SECRET_FIELD = 'chat-question__secret';
const CHOICE = '.chat-question__choice input';
const PICKED = `${CHOICE}:checked`;

interface MarkProps {
  at: number;
  isPicked: boolean;
}

/** The letter of a row; the tick stands in its place once it is picked. */
const Mark = ({ at, isPicked }: MarkProps) => (
  <span className="chat-question__mark" aria-hidden="true">{isPicked ? <Icon name="check" size={12} /> : letterOf(at)}</span>
);

interface QuestionProps {
  question: ApprovalQuestion;
  draft: AnswerDraft;
  disabled: boolean;
  onDraft: (draft: AnswerDraft) => void;
  /** A choice was pressed; `isClick`: with the pointer. */
  onPick: (choice: string, isClick: boolean) => void;
  onWrite: () => void;
}

function Question({ question, draft, disabled, onDraft, onPick, onWrite }: QuestionProps) {
  const { tr } = useI18n();
  const name = useId();
  const { id, choices = [], choiceDescriptions = {}, multiSelect = false, secret = false } = question;
  const isChoice = hasChoices(question);
  const own = draft.isOwn || !isChoice ? draft.own.trim() : '';
  return (
    <>
      {isChoice && (
        <div className="chat-question__choices" role={multiSelect ? 'group' : 'radiogroup'} aria-label={visibleText(question.text)}>
          {choices.map((label, i) => {
            const about = Object.hasOwn(choiceDescriptions, label) ? choiceDescriptions[label] : undefined;
            const isPicked = draft.picked.includes(label);
            return (
              <label key={i} className={cx('ui-row chat-question__choice', isPicked && 'is-selected')}>
                {/* It lies over the whole row and is not seen. A click of the pointer counts its presses, one of a key has none. */}
                <input
                  type={multiSelect ? 'checkbox' : 'radio'} name={name} checked={isPicked} disabled={disabled} data-testid={`question-choice-${id}-${i}`}
                  aria-labelledby={`${name}-${i}`} aria-describedby={about === undefined ? undefined : `${name}-${i}-about`}
                  onClick={(e) => onPick(label, e.detail > 0)} onChange={() => undefined}
                />
                <Mark at={i} isPicked={isPicked} />
                <span className="chat-question__words">
                  <span id={`${name}-${i}`} className="chat-question__label">{visibleText(label)}</span>
                  {about !== undefined && <span id={`${name}-${i}-about`} className="chat-question__about">{visibleText(about)}</span>}
                </span>
              </label>
            );
          })}
          {takesOwn(question) && !secret && (
            <Button variant="ghost" wraps className={cx('chat-question__choice', own && 'is-selected')} aria-pressed={multiSelect ? own !== '' : undefined} disabled={disabled} testId={`question-other-${id}`} onClick={onWrite}>
              <Mark at={choices.length} isPicked={own !== ''} />
              <span className="chat-question__words">
                <span className="chat-question__label">{tr('Coś innego')}</span>
                {own && <span className="chat-question__about">{visibleText(own)}</span>}
              </span>
            </Button>
          )}
        </div>
      )}
      {!isChoice && !secret && own && <div className="chat-question__given">{visibleText(own)}</div>}
      {secret && takesSecret(question) && (
        <Field label={tr(isChoice ? 'Coś innego' : 'Wpisz odpowiedź')} hint={tr('Odpowiedź trafi tylko do agenta. Nie zapisze się w rozmowie.')}>
          <Input
            className={SECRET_FIELD} type="password" autoComplete="off" value={draft.own} testId={`question-own-${id}`}
            onChange={(words) => onDraft(isChoice ? { ...choosingOwn(question, draft, words !== ''), own: words } : { ...draft, own: words })}
          />
        </Field>
      )}
    </>
  );
}

const takesSecret = (q: ApprovalQuestion): boolean => q.secret === true && (!hasChoices(q) || takesOwn(q));

interface CardProps {
  /** Of the request or the item. */
  id: string;
  options: readonly ApprovalOption[];
  questions: readonly ApprovalQuestion[];
  /** Shown when there is no question at all, and above those of a server. */
  summary: string;
  /** The server whose form the agent passes on. */
  server?: string;
  /** It is the card on screen: what the user writes in the composer answers it. */
  isShown: boolean;
  sending: boolean;
  /** True when the answers went out. */
  onAnswer: (answers: Answers) => Promise<boolean>;
  onPick: (optionId: string) => void;
  /** Gives no answer to any of them. */
  onSkip?: () => void;
  /** Of the button that skips. */
  skipId?: string;
  /** Answered or skipped as a whole. */
  isForm?: boolean;
  /** Gets the key of the draft when the card goes away with the focus in it. */
  lostFocus?: RefObject<string | null>;
  /** The options of a question without any choice or field. */
  children?: ReactNode;
}

function QuestionsCard({ id, options, questions, summary, server, isShown, sending, onAnswer, onPick, onSkip, skipId, isForm = false, lostFocus, children }: CardProps) {
  const { tr } = useI18n();
  const threadId = useRowThread();
  const key = draftKey(threadId, questions);
  const [draft, setDraft] = useState(() => draftFor(key));
  useEffect(() => onDraft((other, next, isPut) => { if (isPut && other === key) setDraft(next); }), [key]);
  useNoteBegun(key, hasAnswer(draft));
  const form = useRef<HTMLFormElement>(null);
  const shownStep = useRef(draft.step);
  /** When the user went on or back to this question, until they answer it. */
  const turnedAt = useRef(-Infinity);
  const step = Math.min(draft.step, Math.max(questions.length - 1, 0));
  const question: ApprovalQuestion | undefined = questions[step];
  const isLast = step >= questions.length - 1;
  const answer = (question && draft.answers[question.id]) ?? NO_ANSWER;
  /** One question with one choice: a click is the whole answer. */
  const isClickEnough = questions.length === 1 && hasChoices(question) && !question.multiSelect;
  /** The answer waits for the button: it was not picked by a click, or it was and did not go out. */
  const [isHeld, setHeld] = useState(answer.picked.length > 0);
  const clicked = useRef<ReturnType<typeof setTimeout>>(undefined);
  const forget = () => clearTimeout(clicked.current);
  useEffect(() => forget, []);

  const canGoOn = (now: QuestionsDraft): boolean => {
    if (!question) return false;
    if (!isLast) return isDone(question, now.answers[question.id]);
    // The user skipped the ones before that have no answer.
    return (isForm ? questions : [question]).every((q) => isDone(q, now.answers[q.id])) && (Object.keys(answersOf(questions, now)).length > 0 || questions.every((q) => q.optional));
  };
  const cardId = `${key}/${step}`;
  /** The draft with what stands in the composer for this question, as its last word; `null` without such a text. */
  function withWords(): QuestionsDraft | null {
    const words = wordsFor(threadId, cardId);
    return question && words !== null ? { step, answers: { ...draft.answers, [question.id]: inWords(question, answer, words) } } : null;
  }
  useHasWords(threadId, cardId);
  const isReady = canGoOn(withWords() ?? draft);

  // The control that had the focus is gone with the question before. Who writes goes on writing.
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    form.current?.querySelector('.chat-request__body')?.scrollTo?.({ top: 0 });
    const active = document.activeElement;
    if (active !== document.body && !form.current?.closest('.chat-request')?.contains(active)) return;
    const at = form.current?.querySelector<HTMLElement>(PICKED) ?? form.current?.querySelector<HTMLElement>(CHOICE) ?? form.current?.querySelector<HTMLElement>(`.${SECRET_FIELD}`);
    if (at) at.focus({ preventScroll: true });
    // A text that was begun before is a message, unless the user says that it is the answer.
    else composerField()?.focus();
  }, [step]);

  // An effect of the layout ends while the card is still in the document.
  useLayoutEffect(() => {
    const card = form.current?.closest('.chat-request');
    return () => { if (lostFocus && card?.contains(document.activeElement)) lostFocus.current = key; };
  }, [key, lostFocus]);

  function change(next: QuestionsDraft): void {
    setDraft(next);
    keepDraft(key, questions, next);
  }
  function answerWith(q: ApprovalQuestion, next: AnswerDraft): void {
    turnedAt.current = -Infinity;
    change({ step, answers: { ...draft.answers, [q.id]: next } });
  }
  /** Whether a click or an Enter still belongs to the "Next" or "Back" before: another button stands in its place now. */
  const isSecondOfTwo = () => performance.now() - turnedAt.current < TWICE_MS;

  /** Goes on with what `now` holds; whether the answers went out, or the next question is there. */
  async function goOnWith(now: QuestionsDraft): Promise<boolean> {
    forget();
    if (!canGoOn(now) || sending) return false;
    if (!isLast) {
      turnedAt.current = performance.now();
      change({ ...now, step: step + 1 });
      return true;
    }
    const isOut = await onAnswer(answersOf(questions, now));
    if (isOut) dropDraft(key);
    else setHeld(true);
    return isOut;
  }
  async function goOn(): Promise<void> {
    if (isSecondOfTwo()) return;
    // The button of the card also takes what stands in the composer for its question.
    const written = withWords();
    if (!written) return void await goOnWith(draft);
    if (!canGoOn(written) || sending) return;
    // They leave the field at once, as with its own button: what the user writes meanwhile is something else.
    const { text, quotes } = contentOf(threadId);
    changeContent(threadId, { text: '', quotes: undefined });
    if (!await goOnWith(written)) writing(cardId, () => returnToContent(threadId, { text, quotes, attachments: [] }));
  }

  function goBack(): void {
    if (isSecondOfTwo()) return;
    turnedAt.current = performance.now();
    change({ ...draft, step: step - 1 });
  }

  /** Leaves out the question on screen alone: one press never throws a set away, nor the answers that were given. */
  async function skip(): Promise<void> {
    if (!question || sending || isSecondOfTwo()) return;
    forget();
    const { [question.id]: _, ...answers } = draft.answers;
    if (!isLast && !isForm) {
      turnedAt.current = performance.now();
      change({ step: step + 1, answers });
      return;
    }
    const given = isForm ? {} : answersOf(questions, { step, answers });
    if (Object.keys(given).length === 0) onSkip?.();
    else if (await onAnswer(given)) dropDraft(key);
  }

  function pick(choice: string, isClick: boolean): void {
    if (!question || sending) return;
    forget();
    if (!question.multiSelect) setWordsAside(threadId);
    const next = picking(question, answer, choice);
    answerWith(question, next);
    if (!isClickEnough) return;
    setHeld(!isClick);
    if (isClick) clicked.current = setTimeout(() => void latestGoOn.current({ step, answers: { [question.id]: next } }), CHOICE_MS);
  }
  /** An answer in words that was given before the user came back to the question. */
  const isOwnGiven = question !== undefined && isWritten(question) && (answer.isOwn || !hasChoices(question)) && answer.own.trim() !== '';
  const latestGoOn = useRef(goOnWith);
  latestGoOn.current = goOnWith;

  function write(): void {
    forget();
    // One of several, which a second click takes back like any other.
    if (question?.multiSelect && isOwnGiven) return answerWith(question, { ...answer, own: '', isOwn: false });
    if (question && isClickEnough && answer.picked.length > 0) answerWith(question, choosingOwn(question, answer, true));
    answerInField(threadId);
  }

  useFieldCard(threadId, isShown && question && isWritten(question) ? { id: cardId, kind: 'question', allow: null, isForm } : null, async (text) => {
    if (!question) return 'failed';
    return await goOnWith({ step, answers: { ...draft.answers, [question.id]: inWords(question, answer, text) } }) ? 'sent' : 'failed';
  });

  function onKey(e: KeyboardEvent, card: HTMLElement, isNew: boolean): boolean {
    const target = e.target as Element;
    if (e.key === 'Enter') {
      if (target.closest('button, a')) return false;
      void goOn();
      return true;
    }
    if (isTextField(target)) return false;
    if (!question) return false;
    // The card takes the focus by itself, so an Escape may be meant for anything else: it throws no question away.
    if (e.key === 'Escape') {
      composerField()?.focus();
      return true;
    }
    const digit = digitPick(question, e.key);
    if (digit === null) return false;
    if (isNew) return true;
    if (digit === 'own') {
      const field = card.querySelector<HTMLElement>(`.${SECRET_FIELD}`);
      if (field) field.focus();
      else write();
    } else {
      pick(digit.choice, false);
      card.querySelectorAll('.chat-question__choice')[Number(e.key) - 1]?.scrollIntoView?.({ block: 'nearest' });
    }
    return true;
  }

  function submit(e: FormEvent): void {
    e.preventDefault();
    void goOn();
  }

  function clear(e: MouseEvent<HTMLButtonElement>): void {
    // The button goes away with the answer.
    (e.currentTarget.closest('form')?.querySelector<HTMLElement>(CHOICE) ?? composerField())?.focus();
    if (question) answerWith(question, NO_ANSWER);
  }

  const isSubmitShown = question !== undefined && (questions.length > 1 || question.multiSelect === true || takesSecret(question) || isHeld && isReady);
  // Neither a radio button nor an answer in words can be switched off by itself; of several choices each one can.
  const canClear = questions.length > 1 && question !== undefined && !question.multiSelect
    && (isOwnGiven || question.optional === true && hasChoices(question) && (answer.picked.length > 0 || answer.isOwn));
  const title = visibleText(question?.text || summary);
  return (
    <RequestCard
      request={{ requestId: id, options: [...options] }} onPick={onPick} onKey={onKey} title={title}
      from={server ? tr('Pytanie od {server}', { server: visibleText(server) }) : undefined}
    >
      <form ref={form} className="chat-question__form" onSubmit={submit}>
        <div className="chat-request__body ui-scroll-edges">
          {server && question && summary && <div className="chat-request__text">{visibleText(summary)}</div>}
          {question && (
            <Question
              key={question.id} question={question} draft={answer} disabled={sending} onDraft={(next) => answerWith(question, next)} onPick={pick} onWrite={write}
            />
          )}
        </div>
        <div className="chat-request__options">
          {(questions.length > 1 || question?.multiSelect) && (
            <span className="chat-question__step">
              {questions.length > 1 && <span role="status">{tr('Pytanie {n} z {count}', { n: step + 1, count: questions.length })}</span>}
              {question?.multiSelect && <span>{tr('Możesz zaznaczyć kilka.')}</span>}
              {canClear && <Button variant="link" size="sm" testId={`question-clear-${question.id}`} onClick={clear}>{tr('Wyczyść')}</Button>}
            </span>
          )}
          {step > 0 && <Button variant="ghost" disabled={sending} testId={`question-back-${id}`} onClick={goBack}>{tr('Wstecz')}</Button>}
          {children}
          {question && onSkip && <Button disabled={sending} testId={skipId} onClick={() => void skip()}>{tr(isForm && questions.length > 1 ? 'Pomiń wszystkie' : 'Pomiń')}</Button>}
          {isSubmitShown && (
            <Button key={isLast ? 'send' : 'next'} type="submit" variant="primary" disabled={!isReady || sending} testId={isLast ? `question-submit-${id}` : `question-next-${id}`}>
              {tr(isLast ? 'Odpowiedz' : 'Dalej')}
            </Button>
          )}
        </div>
      </form>
    </RequestCard>
  );
}

/** The server that asks through the agent (Codex passes such forms on). */
function serverOf(details: unknown): string | undefined {
  const server = typeof details === 'object' && details !== null && 'server' in details ? details.server : undefined;
  return typeof server === 'string' && server !== '' ? server : undefined;
}

interface ShownProps {
  isShown: boolean;
}

/** Questions the agent waits to have answered. */
export function QuestionCard({ request, isShown, lostFocus }: RequestProps & ShownProps & Pick<CardProps, 'lostFocus'>) {
  const { sending, respond } = useRespond(request.requestId);
  const threadId = useRowThread();
  const { options, questions = [] } = request;
  const skip = defaultDeny(options);
  // A question without any choice or field is a yes or no: its options are the answers.
  const shown = questions.length === 0 ? options.filter((o) => o.kind !== 'answer' && (o.kind !== 'cancel' || o === skip)) : [];
  const server = serverOf(request.details);
  // Every option but the answer turns the questions down.
  const pick = (optionId: string) => void respond({ optionId }).then((isOut) => { if (isOut) dropDraft(draftKey(threadId, questions)); });
  return (
    <QuestionsCard
      id={request.requestId} options={options} questions={questions} summary={request.summary} server={server} isShown={isShown} sending={sending} onPick={pick}
      onSkip={skip ? () => pick(skip.id) : undefined} skipId={skip ? `approval-option-${skip.id}` : undefined} isForm={server !== undefined}
      lostFocus={lostFocus} onAnswer={(answers) => respond(questionDecision(request, answers))}
    >
      {shown.map((o) => <OptionButton key={o.id} option={o} options={options} disabled={sending} onPick={pick} />)}
    </QuestionsCard>
  );
}

/** Questions the agent did not wait for: they stay until the user answers, writes something else or skips them. */
export function OpenQuestionCard({ item, isShown }: ShownProps & { item: OpenQuestion }) {
  const threadId = useRowThread();
  const { sending, send } = useSendAnswer();
  // The answer may have to start the agent, like any message.
  const answer = (answers: Answers | null) => send(() => chatHost().withFolderTrust(() => window.mc.chat.answerQuestion(threadId, item.id, answers)));
  const dismiss = async () => { if (await answer(null)) dropDraft(draftKey(threadId, item.questions)); };
  return (
    <QuestionsCard id={item.id} options={[]} questions={item.questions} summary="" isShown={isShown} sending={sending} onAnswer={answer} onPick={() => undefined} onSkip={() => void dismiss()} skipId={`question-dismiss-${item.id}`} />
  );
}
