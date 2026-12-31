import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CalendarEntry } from '../src/shared/routines';
import { addDays, addMonths, dayByKey, dayOf, dayStart, entriesByDay, firstWeekday, monthDays, rangeOf } from '../src/renderer/src/routines/calendar/monthGrid';

const HOUR = 3_600_000;
const zone = process.env.TZ;
beforeAll(() => { process.env.TZ = 'Europe/Warsaw'; });
afterAll(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

describe('the days of a month', () => {
  it('fills whole weeks from Monday or from Sunday', () => {
    // January 2027 begins on a Friday.
    const monday = monthDays('2027-01-15', 1);
    expect([monday[0], monday.at(-1), monday.length]).toEqual(['2026-12-28', '2027-01-31', 35]);
    const sunday = monthDays('2027-01-15', 0);
    expect([sunday[0], sunday.at(-1), sunday.length]).toEqual(['2026-12-27', '2027-02-06', 42]);
  });

  it('takes 28 to 31 days, every day once', () => {
    // February 2027 begins on a Monday: four weeks and nothing else.
    expect(monthDays('2027-02-10', 1)).toHaveLength(28);
    for (const [month, days] of [['2027-02', 28], ['2028-02', 29], ['2027-04', 30], ['2027-03', 31]] as const) {
      const shown = monthDays(`${month}-01`, 1);
      expect(shown.filter((day) => day.startsWith(month)), month).toHaveLength(days);
      expect(new Set(shown).size, month).toBe(shown.length);
      expect(shown.length % 7, month).toBe(0);
    }
  });

  it('counts days and months over a change of the clock and the end of a year', () => {
    expect([addDays('2027-03-27', 1), addDays('2027-03-28', 1), addDays('2027-12-31', 1)]).toEqual(['2027-03-28', '2027-03-29', '2028-01-01']);
    expect([addMonths('2027-01-31', 1), addMonths('2027-03-31', -1), addMonths('2027-12-05', 1), addMonths('2027-01-05', -1)]).toEqual(['2027-02-28', '2027-02-28', '2028-01-05', '2026-12-05']);
  });

  it('asks for the hours of the days as they are, also when a day has 23 or 25', () => {
    expect(new Date(2027, 2, 28).getTimezoneOffset()).not.toBe(new Date(2027, 2, 29).getTimezoneOffset());
    expect(dayStart('2027-03-29') - dayStart('2027-03-28')).toBe(23 * HOUR);
    expect(dayStart('2027-11-01') - dayStart('2027-10-31')).toBe(25 * HOUR);
    const { from, to } = rangeOf(monthDays('2027-10-01', 1));
    expect([dayOf(from), dayOf(to - 1), dayOf(to)]).toEqual(['2027-09-27', '2027-10-31', '2027-11-01']);
    expect((to - from) / HOUR).toBe(35 * 24 + 1);
    // The longest question stays under the 45 days that the app answers.
    expect(monthDays('2027-08-01', 1)).toHaveLength(42);
  });

  it('knows on which day a week begins', () => {
    expect([firstWeekday('pl'), firstWeekday('de'), firstWeekday('en'), firstWeekday('pt')]).toEqual([1, 1, 0, 0]);
    // English on a British computer, Portuguese in Portugal.
    expect([firstWeekday('en', ['en-GB', 'en-US']), firstWeekday('pt', ['pt-PT'])]).toEqual([1, 0]);
    expect(firstWeekday('en', ['pl-PL'])).toBe(0);
    expect(firstWeekday('?')).toBe(1);
  });
});

describe('what stands on a day', () => {
  const entry = (at: number, routineId = 'r'): CalendarEntry => ({ routineId, at, state: 'planned' });

  it('puts each entry on its day by the clock of the computer, the earliest first', () => {
    const midnight = dayStart('2027-03-28');
    const days = entriesByDay([entry(midnight + HOUR, 'b'), entry(midnight - 1), entry(midnight, 'a')]);
    expect([...days].map(([day, all]) => [day, all.map(({ routineId }) => routineId)])).toEqual([['2027-03-27', ['r']], ['2027-03-28', ['a', 'b']]]);
  });

  it('goes by day, week and month with the keyboard', () => {
    const from = '2027-01-06';
    const to = (key: string, firstDay = 1) => dayByKey(key, from, firstDay);
    expect([to('ArrowLeft'), to('ArrowRight'), to('ArrowUp'), to('ArrowDown')]).toEqual(['2027-01-05', '2027-01-07', '2026-12-30', '2027-01-13']);
    expect([to('Home'), to('End'), to('Home', 0), to('End', 0)]).toEqual(['2027-01-04', '2027-01-10', '2027-01-03', '2027-01-09']);
    expect([to('PageUp'), to('PageDown'), to('Enter')]).toEqual(['2026-12-06', '2027-02-06', null]);
  });
});
