/** What the calendar says of its entries. */
import type { CalendarEntry, RoutineView } from '../../../../shared/routines';
import { describeSchedule } from '../../../../shared/scheduleText';
import { wordOf, type AppState as WorkState } from '../../../../shared/stateMarks';
import type { tr as translator } from '../../i18n';
import { routineRunLook, type RunLook } from '../runText';
import { dayStart, type Day } from './monthGrid';

type Tr = typeof translator;

export const clockTime = (at: number, language: string): string => new Date(at).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });
export const dayTitle = (day: Day, language: string): string => new Date(dayStart(day)).toLocaleDateString(language, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const monthTitle = (day: Day, language: string): string => new Date(dayStart(day)).toLocaleDateString(language, { month: 'long', year: 'numeric' });

/** The same entry again after the data was read once more. */
export const keyOf = ({ routineId, at, runId }: CalendarEntry): string => runId ?? `${routineId}:${at}`;

/** How the run looks; a time to come has no look of a run. */
export const lookOf = ({ state }: CalendarEntry): RunLook | null => (state === 'planned' ? null : routineRunLook({ status: state }));

export function stateWord(entry: CalendarEntry, tr: Tr): string {
  const look = lookOf(entry);
  if (!look) return tr('Zaplanowane');
  if (look.word) return tr(look.word);
  const word = wordOf(look.state as WorkState, {});
  return word ? tr(word.key, word.params) : '';
}

/** When it ran or runs: the time, or how often for the many of one day. */
export function whenText({ at, count }: CalendarEntry, routine: RoutineView, tr: Tr, language: string): string {
  return count === undefined ? clockTime(at, language) : tr('{schedule}, {count} razy', { schedule: describeSchedule(routine.schedule, tr, language), count });
}
