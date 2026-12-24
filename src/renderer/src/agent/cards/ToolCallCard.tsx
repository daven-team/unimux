import { useContext } from 'react';
import { useI18n } from '../../i18n';
import { Badge } from '../../ui/Badge';
import { cx } from '../../ui/cx';
import { Spinner } from '../../ui/Spinner';
import { AnsweredQuestions, questionsOfCall } from './AnsweredQuestions';
import type { CardProps } from './entries';
import { StepPictures } from './StepPictures';
import { RefusedSteps } from './threadContext';

export function ToolCallCard({ entry: { item, streaming } }: CardProps<'toolCall'>) {
  const { tr } = useI18n();
  const { server, name, inputSummary, resultSummary, media = [] } = item;
  const isRefused = useContext(RefusedSteps).has(item);
  const isError = item.isError && !isRefused;
  const asked = questionsOfCall(item);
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
