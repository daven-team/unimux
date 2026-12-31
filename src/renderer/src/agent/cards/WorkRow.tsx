/** The steps of a finished turn in one row: how long they took. */
import { usedSites } from '../../../../shared/browserSteps';
import { usedPrograms } from '../../../../shared/control';
import { visibleText } from '../../dashboard/scriptText';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { turnTime } from '../chatText';
import type { Entry, WorkOf } from '../threadModel';
import { setTurnOpen } from '../turnFolds';
import { StepPictures } from './StepPictures';

/** `entries`: the steps, the requests between them and the end of the turn. An open one has its steps in the rows after it. */
export function WorkRow({ turnId, isOpen, entries }: WorkOf & { entries: readonly Entry[] }) {
  const { tr } = useI18n();
  const end = entries.find((e) => e.kind === 'turnEnd');
  const time = end?.kind === 'turnEnd' ? turnTime(end) : null;
  const items = entries.flatMap((e) => (e.kind === 'item' ? [e.item] : []));
  const used = [...usedPrograms(items), ...usedSites(items)];
  const label = tr(isOpen ? 'Ukryj kroki' : 'Pokaż kroki');
  return (
    <div className="chat-work">
      {/* The list keeps the row in its place by the class (`onClickCapture`). */}
      <Button
        className="chat-work__toggle" variant="ghost" size="sm" inline iconRight={isOpen ? 'chevron-down' : 'chevron-right'}
        aria-expanded={isOpen} title={time === null ? undefined : label} testId="chat-work-toggle" onClick={() => setTurnOpen(turnId, !isOpen)}
      >
        {visibleText([time === null ? label : tr('Zajęło {time}', { time }), ...used].join(' · '))}
      </Button>
      {!isOpen && <StepPictures items={entries.flatMap((e) => (e.kind === 'item' && 'media' in e.item && e.item.media) || [])} />}
    </div>
  );
}
