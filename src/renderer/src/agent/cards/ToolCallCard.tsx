import { useContext } from 'react';
import { browserStepOf } from '../../../../shared/browserSteps';
import { controlStepOf, screenOf } from '../../../../shared/control';
import { useI18n } from '../../i18n';
import { Badge } from '../../ui/Badge';
import { cx } from '../../ui/cx';
import { Spinner } from '../../ui/Spinner';
import { AnsweredQuestions, questionsOfCall } from './AnsweredQuestions';
import type { CardProps } from './entries';
import { visibleText } from '../../dashboard/scriptText';
import { StepPictures } from './StepPictures';
import { RefusedSteps } from './threadContext';

export function ToolCallCard({ entry: { item, streaming } }: CardProps<'toolCall'>) {
  const { tr } = useI18n();
  const { server, name, inputSummary, resultSummary, media = [] } = item;
  const isRefused = useContext(RefusedSteps).has(item);
  const isError = item.isError && !isRefused;
  const asked = questionsOfCall(item);
  const control = controlStepOf(item) ?? browserStepOf(item);
  if (control) {
    // The line above says what it did; here is all of what was typed and what the program or the page showed.
    const screen = screenOf(item);
    return (
      <div className="chat-step">
        {control.text && <div className="chat-step__input">{visibleText(control.text)}</div>}
        {screen && <div className="chat-step__result">{visibleText(screen)}</div>}
        <StepPictures items={media} />
      </div>
    );
  }
  return (
    <div className={cx('chat-step', isError && 'chat-step--danger')}>
      <div className="chat-step__head">
        <span className="chat-step__name">{asked ? tr('Pytanie agenta') : server ? `${server}/${name}` : name}</span>
        {isError && <Badge tone="danger">{tr('błąd')}</Badge>}
        {streaming && <Spinner size={12} label={tr('pracuje')} />}
      </div>
      {asked ? <AnsweredQuestions questions={asked.questions} /> : inputSummary && <div className="chat-step__input">{inputSummary}</div>}
      {resultSummary && !asked?.isWhole && <div className="chat-step__result">{resultSummary}</div>}
      <StepPictures items={media} />
    </div>
  );
}
