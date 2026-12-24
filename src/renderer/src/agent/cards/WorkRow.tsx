/** The steps of a finished turn in one row: how long they took, how many there were and how many failed. */
import type { ChatItem } from '../../../../shared/chatEvents';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { formatDuration } from '../chatText';
import type { Entry, WorkOf } from '../threadModel';
import { setTurnOpen } from '../turnFolds';
import { StepPictures } from './StepPictures';

function hasFailed(item: ChatItem): boolean {
  switch (item.kind) {
    case 'toolCall': return item.isError;
    case 'command': return !!item.isError || item.exitCode !== null && item.exitCode !== 0;
    case 'subagent': return item.status === 'failed';
    default: return false;
  }
}

/**
 * `entries`: the steps, the requests between them and the end of the turn. An open one has its steps in the rows after it. While
 * the first steps of a long turn are not loaded, nobody knows how many there were.
 */
export function WorkRow({ turnId, isOpen, isCut, entries }: WorkOf & { entries: readonly Entry[] }) {
  const { tr } = useI18n();
  const steps = entries.flatMap((e) => (e.kind === 'item' ? [e.item] : []));
  const end = entries.find((e) => e.kind === 'turnEnd');
  const failed = steps.filter(hasFailed).length;
  return (
    <div className="chat-steps chat-work">
      {/* The list keeps the row in its place by the class (`onClickCapture`). */}
      <Button
        className="chat-steps__toggle chat-work__toggle" variant="ghost" size="sm" icon={isOpen ? 'chevron-down' : 'chevron-right'}
        aria-expanded={isOpen} testId="chat-work-toggle" onClick={() => setTurnOpen(turnId, !isOpen)}
      >
        {end?.kind === 'turnEnd' && tr('Zajęło {time}', { time: formatDuration(end.durationMs) })}
        {!isCut && ` · ${tr('kroki: {count}', { count: steps.length })}`}
        {failed > 0 && <span className="chat-work__failed"> · {tr(isCut ? 'nieudane: co najmniej {count}' : 'nieudane: {count}', { count: failed })}</span>}
      </Button>
      {!isOpen && <StepPictures items={steps.flatMap((item) => ('media' in item && item.media) || [])} />}
    </div>
  );
}
