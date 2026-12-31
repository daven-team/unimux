/** The month where there is no room for a grid: only the days with something on them, one under another. */
import { useEffect, useRef, type ReactNode } from 'react';
import type { CalendarEntry } from '../../../../shared/routines';
import { useI18n } from '../../i18n';
import { cx } from '../../ui/cx';
import { dayTitle } from './entryText';
import { isSameMonth, type Day } from './monthGrid';

export function DayList({ month, days, today, byDay, draw }: {
  month: Day; days: readonly Day[]; today: Day; byDay: ReadonlyMap<Day, readonly CalendarEntry[]>; draw: (entry: CalendarEntry) => ReactNode;
}) {
  const { tr, language } = useI18n();
  const shown = days.filter((day) => isSameMonth(day, month) && byDay.has(day));
  // The month opens where it is now, with what ran before it and what comes after.
  const now = isSameMonth(today, month) ? shown.find((day) => day >= today) ?? shown.at(-1) : undefined;
  const nowRef = useRef<HTMLLIElement>(null);
  // By the day and not the month: the entries of a month come after it.
  // In braces: a new WebView answers with a promise, which is no way to end an effect.
  useEffect(() => { void nowRef.current?.scrollIntoView({ block: 'center' }); }, [now]);
  if (shown.length === 0) return <p className="automation-quiet" data-testid="calendar-nothing">{tr('W tym miesiącu nic nie jest zaplanowane.')}</p>;
  return (
    <ul className="calendar-days" data-testid="calendar-days">
      {shown.map((day) => (
        <li key={day} ref={day === now ? nowRef : undefined} className={cx('calendar-days__day', day === today && 'is-today')} aria-current={day === today ? 'date' : undefined}>
          <h3 className="calendar-days__title">{dayTitle(day, language)}</h3>
          {(byDay.get(day) ?? []).map(draw)}
        </li>
      ))}
    </ul>
  );
}
