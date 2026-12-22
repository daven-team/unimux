import type { PlanStepStatus } from '../../../../shared/chatEvents';
import type { MessageKey } from '../../../../shared/i18n';
import { useI18n } from '../../i18n';
import { Card } from '../../ui/Card';
import { cx } from '../../ui/cx';
import { Icon } from '../../ui/Icon';
import type { IconName } from '../../ui/icons/registry';
import type { CardProps } from './entries';

/** No spinner for the current step: the plan keeps it after the turn has stopped. */
const STEPS: Record<PlanStepStatus, { icon: IconName; text: MessageKey }> = {
  done: { icon: 'ok', text: 'gotowe' },
  inProgress: { icon: 'circle-dot', text: 'w toku' },
  pending: { icon: 'circle', text: 'nierozpoczęte' },
};

export function PlanCard({ entry: { item: { steps } } }: CardProps<'plan'>) {
  const { tr } = useI18n();
  const done = steps.filter((s) => s.status === 'done').length;
  return (
    <Card padding="none" className="chat-card" title={tr('Plan')} actions={<span className="chat-card__note">{tr('{current} z {total}', { current: done, total: steps.length })}</span>}>
      <ol className="chat-plan">
        {steps.map(({ text, status }, i) => {
          const { icon, text: state } = STEPS[status] ?? STEPS.pending;
          return <li key={i} className={cx('chat-plan__step', `chat-plan__step--${status}`)}><Icon name={icon} size={14} title={tr(state)} /><span>{text}</span></li>;
        })}
      </ol>
    </Card>
  );
}
