import type { Answers } from '../../../../shared/chatEvents';
import { visibleText } from '../../dashboard/scriptText';
import { useI18n } from '../../i18n';

export interface AnsweredQuestion {
  text: string;
  answer?: string;
  /** The user left this one out and answered others. */
  isSkipped?: boolean;
}

export function answersTo(questions: readonly { id: string; text: string }[], answers: Answers): AnsweredQuestion[] {
  return questions.map(({ id, text }) => {
    const answer = Object.hasOwn(answers, id) ? answers[id] : undefined;
    return answer === undefined ? { text, isSkipped: true } : { text, answer: Array.isArray(answer) ? answer.join(', ') : answer };
  });
}

/** The tool of Claude Code that asks the user. */
const ASK_TOOL = 'AskUserQuestion';

/**
 * The questions of a call of that tool, with the answers its result has as `"question"="answer"`; null for any other call, none
 * for one whose input was cut, as in older logs. `isWhole`: every question has its answer, so the result says nothing more.
 */
export function questionsOfCall({ server, name, inputSummary, resultSummary }: { server: string | null; name: string; inputSummary: string; resultSummary: string | null }): { questions: AnsweredQuestion[]; isWhole: boolean } | null {
  if (server || name !== ASK_TOOL) return null;
  let asked: unknown;
  try { asked = (JSON.parse(inputSummary) as { questions?: unknown } | null)?.questions; } catch { /* cut */ }
  const questions = (Array.isArray(asked) ? asked : []).flatMap((q): AnsweredQuestion[] => {
    const text = (q as { question?: unknown } | null)?.question;
    if (typeof text !== 'string' || !text) return [];
    const [, rest] = (resultSummary ?? '').split(`"${text}"="`, 2);
    return [{ text, answer: rest === undefined ? undefined : /^[^]*?(?="(?:, "|\.|\s*$))/.exec(rest)?.[0] }];
  });
  return { questions, isWhole: questions.length > 0 && questions.every((q) => q.answer !== undefined) };
}

export function AnsweredQuestions({ questions }: { questions: readonly AnsweredQuestion[] }) {
  const { tr } = useI18n();
  if (questions.length === 0) return null;
  return (
    <div className="chat-answers" data-testid="chat-answers">
      {questions.map(({ text, answer, isSkipped }, i) => (
        <div key={i}>{visibleText(text)}{answer !== undefined && <> <span className="chat-answers__answer">{visibleText(answer)}</span></>}{isSkipped && ` ${tr('(pominięte)')}`}</div>
      ))}
    </div>
  );
}
