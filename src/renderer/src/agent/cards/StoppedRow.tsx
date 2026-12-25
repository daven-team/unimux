import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import type { Entry } from '../threadModel';
import { useRowThread } from './threadContext';
import { useGoOn } from './useGoOn';

export type TurnEndEntry = Extract<Entry, { kind: 'turnEnd' }>;

/** The end of a turn that was stopped, by the user or by the end of unimux, with the way to go on while it is the last one. */
export function StoppedRow({ entry: { turnId, isCutOff } }: { entry: TurnEndEntry }) {
  const { tr } = useI18n();
  const { step, isSending, run } = useGoOn(useRowThread(), turnId);
  return (
    <div className="chat-stopped" data-testid={isCutOff ? 'chat-cut-off' : 'chat-stopped'}>
      <span>{tr('Przerwane')}</span>
      {step && <Button size="sm" variant="secondary" loading={isSending} testId={`chat-next-${turnId}`} onClick={run}>{tr('Kontynuuj')}</Button>}
    </div>
  );
}
