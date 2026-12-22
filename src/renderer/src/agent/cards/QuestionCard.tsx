/** Questions an agent waits to have answered: one of the given choices, or free text. */
import { useId, useState, type FormEvent } from 'react';
import type { ApprovalQuestion } from '../../../../shared/chatEvents';
import { visibleText } from '../../dashboard/scriptText';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Field';
import { Input } from '../../ui/Input';
import { questionDecision } from '../approvalKeys';
import { OptionButton, RequestCard, useRespond, type RequestProps } from './RequestCard';

interface QuestionProps {
  question: ApprovalQuestion;
  answer: string;
  onAnswer: (text: string) => void;
}

function Question({ question: { id, text, choices, choiceDescriptions = {} }, answer, onAnswer }: QuestionProps) {
  const name = useId();
  if (!choices?.length) return <Field label={visibleText(text)}><Input value={answer} onChange={onAnswer} /></Field>;
  return (
    <fieldset className="chat-question">
      <legend className="chat-question__text">{visibleText(text)}</legend>
      {choices.map((choice, i) => (
        <label key={i} className="chat-question__choice">
          <input
            type="radio" name={name} checked={answer === choice} data-testid={`question-choice-${id}-${i}`} onChange={() => onAnswer(choice)}
            aria-labelledby={`${name}-${i}`} aria-describedby={Object.hasOwn(choiceDescriptions, choice) ? `${name}-${i}-about` : undefined}
          />
          <span className="chat-question__words">
            <span id={`${name}-${i}`}>{visibleText(choice)}</span>
            {Object.hasOwn(choiceDescriptions, choice) && <span id={`${name}-${i}-about`} className="chat-question__about">{visibleText(choiceDescriptions[choice])}</span>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export function QuestionCard({ request }: RequestProps) {
  const { tr } = useI18n();
  const { sending, respond } = useRespond(request.requestId);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const questions = request.questions ?? [];
  const given = Object.entries(answers).filter(([, text]) => text.trim() !== '');
  const ready = questions.every((q) => !q.choices?.length || answers[q.id] !== undefined) && (given.length > 0 || questions.length === 0);

  const pick = (optionId: string) => void respond({ optionId });
  function submit(e: FormEvent): void {
    e.preventDefault();
    if (ready) void respond(questionDecision(request, Object.fromEntries(given)));
  }

  return (
    <RequestCard request={request} title="Pytanie agenta" onPick={pick}>
      <form className="chat-question__form" onSubmit={submit}>
        {questions.length === 0 && <div className="chat-request__text">{visibleText(request.summary)}</div>}
        {questions.map((q) => <Question key={q.id} question={q} answer={answers[q.id] ?? ''} onAnswer={(text) => setAnswers((all) => ({ ...all, [q.id]: text }))} />)}
        <div className="chat-request__options">
          <Button type="submit" variant="primary" disabled={!ready || sending} testId={`question-submit-${request.requestId}`}>{tr('Wyślij odpowiedź')}</Button>
          {request.options.filter((o) => o.kind !== 'answer').map((o) => <OptionButton key={o.id} option={o} options={request.options} disabled={sending} onPick={pick} />)}
        </div>
      </form>
    </RequestCard>
  );
}
