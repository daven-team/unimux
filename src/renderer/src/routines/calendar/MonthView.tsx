/** The month as a grid: the keys go by days, Enter opens one, a press on an entry opens that entry. */
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import type { CalendarEntry } from '../../../../shared/routines';
import { weekdayName } from '../../../../shared/scheduleText';
import { useI18n } from '../../i18n';
import { cx } from '../../ui/cx';
import { dayTitle } from './entryText';
import { dayByKey, dayNumber, isSameMonth, SHOWN_PER_DAY, weekdayOf, type Day } from './monthGrid';

export function MonthView({ title, month, days, today, chosen, firstDay, byDay, draw, onChoose, onOpen }: {
  title: string;
  month: Day;
  days: readonly Day[];
  today: Day;
  /** The day the keys are on. */
  chosen: Day;
  firstDay: number;
  byDay: ReadonlyMap<Day, readonly CalendarEntry[]>;
  draw: (entry: CalendarEntry) => ReactNode;
  onChoose: (day: Day) => void;
  onOpen: (day: Day, el: HTMLElement) => void;
}) {
  const { tr, language } = useI18n();
  const grid = useRef<HTMLDivElement>(null);
  /** The keys moved: the day they came to gets the focus, also when it is in another month. */
  const isMoving = useRef(false);
  useEffect(() => {
    if (!isMoving.current) return;
    isMoving.current = false;
    grid.current?.querySelector<HTMLElement>(`[data-day="${chosen}"]`)?.focus();
  }, [chosen]);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>, day: Day) => {
    if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpen(day, e.currentTarget);
      return;
    }
    const next = dayByKey(e.key, day, firstDay);
    if (next === null) return;
    e.preventDefault();
    isMoving.current = true;
    onChoose(next);
  };
  const weeks = Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));
  return (
    <div ref={grid} role="grid" aria-label={title} className="calendar-grid" data-testid="calendar-grid">
      <div role="row" className="calendar-grid__names">
        {days.slice(0, 7).map((day) => <span key={day} role="columnheader" aria-label={weekdayName(weekdayOf(day), language)}>{weekdayName(weekdayOf(day), language, 'short')}</span>)}
      </div>
      {weeks.map((week) => (
        <div key={week[0]} role="row" className="calendar-grid__week">
          {week.map((day) => {
            const all = byDay.get(day) ?? [];
            const rest = all.length - SHOWN_PER_DAY;
            return (
              <div
                key={day}
                role="gridcell"
                className={cx('calendar-day', !isSameMonth(day, month) && 'is-outside', day === today && 'is-today')}
                aria-label={all.length > 0 ? tr('{day}, automatyzacje: {count}', { day: dayTitle(day, language), count: all.length }) : dayTitle(day, language)}
                aria-current={day === today ? 'date' : undefined}
                tabIndex={day === chosen ? 0 : -1}
                data-day={day}
                data-testid={`calendar-day-${day}`}
                onKeyDown={(e) => onKeyDown(e, day)}
                onClick={(e) => { onChoose(day); onOpen(day, e.currentTarget); }}
              >
                <span className="calendar-day__number">{dayNumber(day)}</span>
                {all.slice(0, SHOWN_PER_DAY).map(draw)}
                {rest > 0 && <span className="calendar-day__more">{`+${rest}`}</span>}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
