/** Questions of an agent, one at a time: choices by click or digit, and a field for an answer of one's own. */
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import type { Answers, ApprovalOption, ApprovalQuestion } from '../../../../shared/chatEvents';
import type { MessageKey, MessageParams } from '../../../../shared/i18n';
import type { ProviderId } from '../../../../shared/providers';
import { visibleText } from '../../dashboard/scriptText';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { Checkbox } from '../../ui/Checkbox';
import { Field } from '../../ui/Field';
import { Input } from '../../ui/Input';
import { Kbd } from '../../ui/Kbd';
import { useAgent } from '../agentUi';
import { questionDecision } from '../approvalKeys';
import { withFolderTrust } from '../folderTrust';
import {
  answersOf, choosingOwn, digitPick, draftFor, draftKey, dropDraft, hasChoices, isDone, keepDraft, NO_ANSWER, picking, takesOwn,
  type AnswerDraft, type QuestionsDraft,
} from '../questionDraft';
import { useThread } from '../threadIndex';
import type { OpenQuestion } from '../threadStore';
import { isTextField, OptionButton, RequestCard, TWICE_MS, useRespond, useSendAnswer, type RequestProps } from './RequestCard';
import { useRowThread } from './threadContext';

interface QuestionProps {
  question: ApprovalQuestion;
  draft: AnswerDraft;
  onDraft: (draft: AnswerDraft) => void;
}

/** The field for the user's own words. */
const OWN_FIELD = 'chat-question__own';
const CHOICE = 'input, [role="checkbox"]';
const PICKED = 'input:checked, [aria-checked="true"]';

interface ChoiceProps {
  isPicked: boolean;
  onPick: (isPicked: boolean) => void;
  testId: string;
  words: ReactNode;
  about?: string;
}

function Question({ question, draft, onDraft }: QuestionProps) {
  const { tr } = useI18n();
  const name = useId();
  const { id, text, header, choices = [], choiceDescriptions = {}, multiSelect = false, optional = false } = question;
  const own = {
    className: OWN_FIELD, value: draft.own, type: question.secret ? 'password' as const : 'text' as const, autoComplete: 'off', testId: `question-own-${id}`,
    placeholder: tr('Wpisz odpowiedź'),
  };
  const title = visibleText(text);
  if (!hasChoices(question)) {
    const skip = optional ? tr('Możesz to pominąć.') : undefined;
    return (
      <div className="chat-question">
        {header && <div className="chat-question__header">{visibleText(header)}</div>}
        <Field label={title} hint={question.secret ? tr('Odpowiedź trafi tylko do agenta. Nie zapisze się w rozmowie.') : skip}>
          <Input {...own} onChange={(words) => onDraft({ ...draft, own: words })} />
        </Field>
      </div>
    );
  }
  // A radio button cannot be switched off by itself.
  const canClear = optional && !multiSelect && (draft.picked.length > 0 || draft.isOwn);
  function clear(e: MouseEvent<HTMLButtonElement>): void {
    // The button goes away with the answer.
    e.currentTarget.closest('fieldset')?.querySelector<HTMLElement>(CHOICE)?.focus();
    onDraft(NO_ANSWER);
  }
  const choice = (key: number, { isPicked, onPick, testId, words, about }: ChoiceProps) => {
    const named = { 'aria-labelledby': `${name}-${key}`, 'aria-describedby': about === undefined ? undefined : `${name}-${key}-about` };
    return (
      <label key={key} className="chat-question__choice">
        {multiSelect
          ? <Checkbox {...named} checked={isPicked} testId={testId} onChange={onPick} />
          : <input {...named} type="radio" name={name} checked={isPicked} data-testid={testId} onChange={(e) => onPick(e.target.checked)} />}
        <span className="chat-question__words">
          <span id={`${name}-${key}`}>{words}</span>
          {about !== undefined && <span id={`${name}-${key}-about`} className="chat-question__about">{visibleText(about)}</span>}
        </span>
        {key < 9 && <Kbd className="chat-question__digit" combo={String(key + 1)} aria-hidden="true" />}
      </label>
    );
  };
  return (
    <fieldset className="chat-question">
      <legend className="chat-question__text">
        {header && <span className="chat-question__header">{visibleText(header)}</span>}
        {title}
        {multiSelect && <span className="chat-question__about">{tr('Możesz zaznaczyć kilka.')}</span>}
        {optional && (
          <span className="chat-question__about">
            {tr('Możesz to pominąć.')}
            {canClear && <> <Button variant="link" size="sm" testId={`question-clear-${id}`} onClick={clear}>{tr('Wyczyść')}</Button></>}
          </span>
        )}
      </legend>
      {choices.map((label, i) => choice(i, {
        isPicked: draft.picked.includes(label), onPick: () => onDraft(picking(question, draft, label)), testId: `question-choice-${id}-${i}`,
        words: visibleText(label), about: Object.hasOwn(choiceDescriptions, label) ? choiceDescriptions[label] : undefined,
      }))}
      {takesOwn(question) && <>
        {choice(choices.length, {
          isPicked: draft.isOwn, onPick: (isOwn) => onDraft(choosingOwn(question, draft, isOwn)), testId: `question-other-${id}`, words: tr('Inna odpowiedź'),
        })}
        <Input {...own} aria-labelledby={`${name}-${choices.length}`} onChange={(words) => onDraft({ ...choosingOwn(question, draft, words.trim() !== '' || draft.isOwn), own: words })} />
      </>}
    </fieldset>
  );
}

interface CardProps {
  /** Of the request or the item. */
  id: string;
  options: readonly ApprovalOption[];
  questions: readonly ApprovalQuestion[];
  /** Shown when there is no question at all, and above those of an MCP server. */
  summary: string;
  /** The MCP server whose form the agent passes on. */
  server?: string;
  sending: boolean;
  /** True when the answers went out. */
  onAnswer: (answers: Answers) => Promise<boolean>;
  onPick: (optionId: string) => void;
  /** Gets the key of the draft when the card goes away with the focus in it. */
  lostFocus?: RefObject<string | null>;
  /** Below the question. */
  note?: string;
  /** Next to the button that sends. */
  children: ReactNode;
}

function QuestionsCard({ id, options, questions, summary, server, sending, onAnswer, onPick, lostFocus, note, children }: CardProps) {
  const { tr } = useI18n();
  const threadId = useRowThread();
  const thread = useThread(threadId);
  const agent = useAgent(thread?.agentRef ?? '', thread?.provider ?? ('' as ProviderId));
  const key = draftKey(threadId, questions);
  const [draft, setDraft] = useState(() => draftFor(key));
  const form = useRef<HTMLFormElement>(null);
  const shownStep = useRef(draft.step);
  /** When the user went on or back to this question, until they answer it. */
  const turnedAt = useRef(-Infinity);
  const step = Math.min(draft.step, Math.max(questions.length - 1, 0));
  const question: ApprovalQuestion | undefined = questions[step];
  const isLast = step >= questions.length - 1;
  const answers = answersOf(questions, draft);
  const isReady = isLast
    ? questions.every((q) => isDone(q, draft.answers[q.id])) && (Object.keys(answers).length > 0 || questions.every((q) => q.optional))
    : isDone(question, draft.answers[question.id]);

  // The control that had the focus is gone with the question before. The new one starts with its text, not with that control.
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    const answer = question && draft.answers[question.id];
    const isOwn = answer?.isOwn === true && answer.picked.length === 0;
    const at = form.current?.querySelector<HTMLElement>(isOwn ? `.${OWN_FIELD}` : PICKED) ?? form.current?.querySelector<HTMLElement>(CHOICE);
    at?.focus({ preventScroll: true });
    // Not scrollIntoView: it moves every box around.
    const start = form.current?.querySelector('.chat-question__step');
    const box = start?.parentElement;
    if (box && start) box.scrollTop += start.getBoundingClientRect().top - box.getBoundingClientRect().top;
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
  function answerWith(q: ApprovalQuestion, answer: AnswerDraft): void {
    turnedAt.current = -Infinity;
    change({ step, answers: { ...draft.answers, [q.id]: answer } });
  }
  /** Whether a click or an Enter still belongs to the "Next" or "Back" before: another button stands in its place now. */
  const isSecondOfTwo = () => performance.now() - turnedAt.current < TWICE_MS;

  async function goOn(): Promise<void> {
    if (!isReady || sending || isSecondOfTwo()) return;
    if (!isLast) {
      turnedAt.current = performance.now();
      change({ ...draft, step: step + 1 });
    } else if (await onAnswer(answers)) {
      dropDraft(key);
    }
  }

  function goBack(): void {
    if (isSecondOfTwo()) return;
    turnedAt.current = performance.now();
    change({ ...draft, step: step - 1 });
  }

  function onKey(e: KeyboardEvent, card: HTMLElement, isNew: boolean): boolean {
    const target = e.target as Element;
    if (e.key === 'Enter') {
      if (target.closest('button:not([role="checkbox"]), a')) return false;
      void goOn();
      return true;
    }
    if (isTextField(target) || !question) return false;
    const pick = digitPick(question, e.key);
    if (pick === null) return false;
    if (isNew) return true;
    const answer = draft.answers[question.id] ?? NO_ANSWER;
    if (pick === 'own') {
      answerWith(question, choosingOwn(question, answer, true));
      card.querySelector<HTMLElement>(`.${OWN_FIELD}`)?.focus();
    } else {
      answerWith(question, picking(question, answer, pick.choice));
      card.querySelectorAll('.chat-question__choice')[Number(e.key) - 1]?.scrollIntoView({ block: 'nearest' });
    }
    return true;
  }

  function submit(e: FormEvent): void {
    e.preventDefault();
    void goOn();
  }

  function titleOf(): { title: MessageKey; titleParams?: MessageParams } {
    if (server) return { title: 'Pytanie od serwera MCP {server}', titleParams: { server: visibleText(server) } };
    return thread ? { title: 'Pytanie od agenta {agent}', titleParams: { agent: visibleText(agent.name) } } : { title: 'Pytanie agenta' };
  }

  return (
    <RequestCard
      request={{ requestId: id, options: [...options] }} onPick={onPick} onKey={onKey}
      {...titleOf()}
    >
      <form ref={form} className="chat-question__form" onSubmit={submit}>
        <div className="chat-request__body chat-question__body">
          {server && question && summary && <div className="chat-request__text">{visibleText(summary)}</div>}
          {questions.length > 1 && <div className="chat-question__step" role="status">{tr('Pytanie {n} z {count}', { n: step + 1, count: questions.length })}</div>}
          {question
            ? <Question key={question.id} question={question} draft={draft.answers[question.id] ?? NO_ANSWER} onDraft={(answer) => answerWith(question, answer)} />
            : <div className="chat-request__text">{visibleText(summary)}</div>}
          {note && <div className="chat-question__note">{note}</div>}
        </div>
        <div className="chat-request__options">
          {step > 0 && <Button disabled={sending} testId={`question-back-${id}`} onClick={goBack}>{tr('Wstecz')}</Button>}
          <Button key={isLast ? 'send' : 'next'} type="submit" variant="primary" disabled={!isReady || sending} testId={isLast ? `question-submit-${id}` : `question-next-${id}`}>
            {tr(isLast ? 'Wyślij odpowiedź' : 'Dalej')}
          </Button>
          {children}
        </div>
      </form>
    </RequestCard>
  );
}

/** The MCP server that asks through the agent (Codex passes such forms on). */
function serverOf(details: unknown): string | undefined {
  const server = typeof details === 'object' && details !== null && 'server' in details ? details.server : undefined;
  return typeof server === 'string' && server !== '' ? server : undefined;
}

/** Questions the agent waits to have answered. */
export function QuestionCard({ request, lostFocus }: RequestProps & Pick<CardProps, 'lostFocus'>) {
  const { sending, respond } = useRespond(request.requestId);
  const threadId = useRowThread();
  const questions = request.questions ?? [];
  // Every option but the answer turns the questions down.
  const pick = (optionId: string) => void respond({ optionId }).then((isOut) => { if (isOut) dropDraft(draftKey(threadId, questions)); });
  return (
    <QuestionsCard
      id={request.requestId} options={request.options} questions={questions} summary={request.summary} server={serverOf(request.details)} sending={sending} onPick={pick} lostFocus={lostFocus}
      onAnswer={(answers) => respond(questionDecision(request, answers))}
    >
      {request.options.filter((o) => o.kind !== 'answer').map((o) => <OptionButton key={o.id} option={o} options={request.options} disabled={sending} onPick={pick} />)}
    </QuestionsCard>
  );
}

/** Questions the agent did not wait for: they stay until the user answers, writes something else or closes them. */
export function OpenQuestionCard({ item }: { item: OpenQuestion }) {
  const { tr } = useI18n();
  const threadId = useRowThread();
  const { sending, send } = useSendAnswer();
  // The answer may have to start the agent, like any message.
  const answer = (answers: Answers | null) => send(() => withFolderTrust(() => window.mc.chat.answerQuestion(threadId, item.id, answers)));
  const dismiss = async () => { if (await answer(null)) dropDraft(draftKey(threadId, item.questions)); };
  return (
    <QuestionsCard
      id={item.id} options={[]} questions={item.questions} summary="" sending={sending} onAnswer={answer} onPick={() => undefined}
      note={tr('Agent nie czeka z pracą. Twoja odpowiedź trafi do niego jako następna wiadomość.')}
    >
      <Button variant="ghost" disabled={sending} testId={`question-dismiss-${item.id}`} onClick={() => void dismiss()}>{tr('Zamknij bez odpowiedzi')}</Button>
    </QuestionsCard>
  );
}
