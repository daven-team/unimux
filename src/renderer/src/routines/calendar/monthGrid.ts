/**
 * The days of the calendar, without the screen: which days a month shows, in which weeks, and what stands on each of them. A day
 * is written "2027-01-04" and has no time zone; only `dayOf` and `dayStart` know the clock of the computer.
 */
import type { CalendarEntry } from '../../../../shared/routines';

/** "2027-01-04". */
export type Day = string;

const DAY_MS = 86_400_000;
/** So many entries stand on a day; the rest waits behind "+{n}". */
export const SHOWN_PER_DAY = 3;

const two = (n: number): string => String(n).padStart(2, '0');
const utc = (day: Day): number => Date.parse(`${day}T00:00:00Z`);
const fromUtc = (at: number): Day => new Date(at).toISOString().slice(0, 10);

export const addDays = (day: Day, count: number): Day => fromUtc(utc(day) + count * DAY_MS);
/** 0 is Sunday. */
export const weekdayOf = (day: Day): number => new Date(utc(day)).getUTCDay();
export const firstOfMonth = (day: Day): Day => `${day.slice(0, 7)}-01`;
export const isSameMonth = (a: Day, b: Day): boolean => a.slice(0, 7) === b.slice(0, 7);
export const dayNumber = (day: Day): number => Number(day.slice(8));

/** The same day of another month; one that month does not have is its last day. */
export function addMonths(day: Day, count: number): Day {
  const [year, month] = [Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1 + count];
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return fromUtc(Date.UTC(year, month, Math.min(dayNumber(day), last)));
}

/** The day a time falls on by the clock of the computer. */
export function dayOf(at: number): Day {
  const date = new Date(at);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** When a day begins by the clock of the computer. */
export const dayStart = (day: Day): number => new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, dayNumber(day)).getTime();

type WeekInfo = { firstDay: number };
/** The first day of a week, 0 is Sunday: what the language of the computer says when it is the one of the app, else the usual one of that language. */
export function firstWeekday(language: string, preferred: readonly string[] = []): number {
  try {
    const locale = new Intl.Locale(preferred.find((own) => own === language || own.startsWith(`${language}-`)) ?? language) as Intl.Locale & { getWeekInfo?: () => WeekInfo; weekInfo?: WeekInfo };
    const first = (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay;
    return first === undefined ? 1 : first % 7;
  } catch {
    return 1;
  }
}

/** The weeks that hold a month, with the days of its neighbours that fill the first and the last one: 28 to 42 days. */
export function monthDays(month: Day, firstDay: number): Day[] {
  const first = firstOfMonth(month);
  const last = addDays(addMonths(first, 1), -1);
  const before = (weekdayOf(first) - firstDay + 7) % 7;
  const count = Math.ceil((before + dayNumber(last)) / 7) * 7;
  return Array.from({ length: count }, (_, i) => addDays(first, i - before));
}

/** From the start of the first day up to the start of the one after the last. */
export const rangeOf = (days: readonly Day[]): { from: number; to: number } => ({ from: dayStart(days[0]), to: dayStart(addDays(days[days.length - 1], 1)) });

/** What stands on each day, in the order of the clock. */
export function entriesByDay(entries: readonly CalendarEntry[]): Map<Day, CalendarEntry[]> {
  const days = new Map<Day, CalendarEntry[]>();
  for (const entry of [...entries].sort((a, b) => a.at - b.at)) {
    const day = dayOf(entry.at);
    const own = days.get(day);
    if (own) own.push(entry);
    else days.set(day, [entry]);
  }
  return days;
}

/** The day the arrows, Home and End, or a page key lead to; null for any other key. */
export function dayByKey(key: string, day: Day, firstDay: number): Day | null {
  const inWeek = (weekdayOf(day) - firstDay + 7) % 7;
  switch (key) {
    case 'ArrowLeft': return addDays(day, -1);
    case 'ArrowRight': return addDays(day, 1);
    case 'ArrowUp': return addDays(day, -7);
    case 'ArrowDown': return addDays(day, 7);
    case 'Home': return addDays(day, -inWeek);
    case 'End': return addDays(day, 6 - inWeek);
    case 'PageUp': return addMonths(day, -1);
    case 'PageDown': return addMonths(day, 1);
    default: return null;
  }
}
