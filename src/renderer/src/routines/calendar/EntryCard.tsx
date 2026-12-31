/** What a press on the calendar opens: all of one day, or one entry with what can be done with it. */
import type { ReactNode } from 'react';
import type { CalendarEntry, RoutineView } from '../../../../shared/routines';
import type { AvatarAgent } from '../../agent/AgentAvatar';
import { useI18n } from '../../i18n';
import { Button, IconButton } from '../../ui';
import { runRoutine, showRunThread, useRoutineData } from '../routineActions';
import { routineRunNote, runTime } from '../runText';
import { openWorkflowRun } from '../openRuns';
import { EntryFace, EntryMark } from './EntryButton';
import { dayTitle, stateWord, whenText } from './entryText';
import type { Day } from './monthGrid';

/** `onNew`: absent for a day that is over. */
export function DayCard({ day, entries, draw, onNew }: { day: Day; entries: readonly CalendarEntry[]; draw: (entry: CalendarEntry) => ReactNode; onNew?: () => void }) {
  const { tr, language } = useI18n();
  return (
    <div className="calendar-card" data-testid="calendar-day-card">
      <h3 className="calendar-card__title">{dayTitle(day, language)}</h3>
      <div className="calendar-card__list">{entries.map(draw)}</div>
      {onNew && <Button icon="plus" size="sm" variant="ghost" testId="calendar-new-here" onClick={onNew}>{tr('Nowa automatyzacja')}</Button>}
    </div>
  );
}

/** Why the run did not go through; the calendar itself does not tell. */
function RunNote({ routineId, runId }: { routineId: string; runId: string }) {
  const { errorText } = useI18n();
  const { data } = useRoutineData(() => window.mc.routines.history(routineId), routineId);
  const run = data?.find(({ id }) => id === runId);
  const note = run && routineRunNote(run);
  return note ? <p className="automation-quiet" data-testid="calendar-card-note">{errorText(note)}</p> : null;
}

/** `onBack`: to the day it was opened from. */
export function EntryCard({ entry, routine, agent, who, onBack, onEdit, onDone }: {
  entry: CalendarEntry; routine: RoutineView; agent: AvatarAgent | null; who: string; onBack?: () => void; onEdit: () => void; onDone: () => void;
}) {
  const { tr, language } = useI18n();
  const { at, count, failed, state, runId, threadId, workflowRunId } = entry;
  const { target } = routine;
  return (
    <div className="calendar-card" data-testid="calendar-entry-card">
      <div className="calendar-card__head">
        {onBack && <IconButton icon="chevron-left" size="sm" label={tr('Wróć')} testId="calendar-card-back" onClick={onBack} />}
        <EntryFace routine={routine} agent={agent} />
        <h3 className="calendar-card__title">{routine.name}</h3>
      </div>
      <p className="calendar-card__state"><EntryMark entry={entry} />{[stateWord(entry, tr), count === undefined ? runTime(at, language) : whenText(entry, routine, tr, language)].filter(Boolean).join(' \u00b7 ')}</p>
      {failed !== undefined && <p className="automation-quiet">{tr('Nieudane: {count}', { count: failed })}</p>}
      {runId !== undefined && (state === 'failed' || state === 'skipped' || state === 'noUpdate') && <RunNote routineId={routine.id} runId={runId} />}
      {who !== routine.name && <p className="automation-quiet">{who}</p>}
      <div className="calendar-card__buttons">
        {threadId !== undefined && <Button size="sm" testId="calendar-open-thread" onClick={() => { onDone(); void showRunThread(threadId); }}>{tr('Otwórz wątek')}</Button>}
        {workflowRunId !== undefined && target.kind === 'workflow' && (
          <Button size="sm" testId="calendar-open-steps" onClick={() => { onDone(); openWorkflowRun({ projectId: target.projectId, workflowId: target.workflowId, runId: workflowRunId }); }}>{tr('Pokaż kroki')}</Button>
        )}
        <Button size="sm" testId="calendar-run" onClick={() => { onDone(); void runRoutine(routine.id); }}>{tr('Uruchom teraz')}</Button>
        <Button size="sm" testId="calendar-edit" onClick={() => { onDone(); onEdit(); }}>{tr('Edytuj')}</Button>
      </div>
    </div>
  );
}
