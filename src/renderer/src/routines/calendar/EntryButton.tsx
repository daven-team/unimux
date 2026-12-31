/** One entry of the calendar: a run, a time to come, or the many of one automation on one day. */
import type { MouseEvent } from 'react';
import type { CalendarEntry, RoutineView } from '../../../../shared/routines';
import { markOf } from '../../../../shared/stateMarks';
import { AgentAvatar, type AvatarAgent } from '../../agent/AgentAvatar';
import { StatusMark } from '../../components/StatusMark';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui';
import { cx } from '../../ui/cx';
import { clockTime, keyOf, lookOf, stateWord, whenText } from './entryText';

/** The face of the agent; a flow and a program of a terminal have the mark of what they are. */
export function EntryFace({ routine, agent }: { routine: RoutineView; agent: AvatarAgent | null }) {
  if (agent) return <AgentAvatar agent={agent} size="xs" />;
  return <span className="calendar-entry__kind"><Icon name={routine.target.kind === 'workflow' ? 'workflows' : 'terminal'} size={14} /></span>;
}

/** A dot for a time to come, a mark for a run; nothing for one that says nothing. */
export function EntryMark({ entry }: { entry: CalendarEntry }) {
  const look = lookOf(entry);
  if (!look) return <StatusMark kind="idle" />;
  const mark = markOf(look.state, 'cell');
  return mark ? <StatusMark kind={mark} /> : <span className="calendar-entry__dash" aria-hidden="true" />;
}

export function EntryButton({ entry, routine, agent, isWide = false, isOpen = false, isReached = true, onOpen }: {
  entry: CalendarEntry; routine: RoutineView; agent: AvatarAgent | null;
  /** In a list, where there is room for the words of its state. */
  isWide?: boolean;
  isOpen?: boolean;
  /** The keys come to it; in the grid they go by days. */
  isReached?: boolean;
  onOpen: (el: HTMLElement) => void;
}) {
  const { tr, language } = useI18n();
  const word = stateWord(entry, tr);
  const when = whenText(entry, routine, tr, language);
  return (
    <button
      type="button"
      className={cx('calendar-entry', isWide && 'is-wide', isOpen && 'is-open', entry.state === 'planned' && 'is-planned')}
      tabIndex={isReached ? undefined : -1}
      aria-haspopup="dialog"
      aria-label={[when, routine.name, word].filter(Boolean).join(', ')}
      data-testid={`calendar-entry-${keyOf(entry)}`}
      data-state={entry.state}
      onClick={(e: MouseEvent<HTMLButtonElement>) => { e.stopPropagation(); onOpen(e.currentTarget); }}
    >
      <EntryMark entry={entry} />
      <span className="calendar-entry__time">{entry.count === undefined ? clockTime(entry.at, language) : `${entry.count}\u00d7`}</span>
      <span className="calendar-entry__name">{routine.name}</span>
      {isWide && <span className="calendar-entry__word">{entry.count === undefined ? word : when}</span>}
      {/* A day of the grid is narrow: there the name says more than a face. */}
      {isWide && <EntryFace routine={routine} agent={agent} />}
    </button>
  );
}
