import { describe, expect, it } from 'vitest';
import type { MessageKey, MessageParams } from '../src/shared/i18n';
import type { RoutineView } from '../src/shared/routines';
import { clockText, describeSchedule, runReason, runStatusTone, timeAt, weekStrip } from '../src/shared/scheduleText';

const tr = (key: MessageKey, params?: MessageParams) => key.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name]));
const views = (...rows: Array<[string, ...number[]]>) => rows.map(([id, ...nextRuns]) => ({ id, nextRuns }) as unknown as RoutineView);

describe('schedule text', () => {
  it('describes schedules', () => {
    const says = (schedule: Parameters<typeof describeSchedule>[0], language = 'pl') => describeSchedule(schedule, tr, language);
    expect(says({ kind: 'daily', time: '09:00' })).toBe('Codziennie o 09:00');
    expect(says({ kind: 'interval', minutes: 90, anchor: 0 })).toBe('Co 90 min');
    expect(says({ kind: 'cron', expr: '0 9 * * 1' })).toBe('Cron: 0 9 * * 1');
    expect(says({ kind: 'cron', expr: '*/15 9-17 * * 1-5' })).toBe('Cron: */15 9-17 * * 1-5');
    expect(says({ kind: 'hourly', minute: 5 })).toBe('Co godzinę o xx:05');
    expect(says({ kind: 'weekdays', time: '07:30' })).toBe('W dni robocze o 07:30');
    expect(says({ kind: 'weekly', day: 0, time: '08:00' })).toBe('Co tydzień: niedziela, 08:00');
    expect(says({ kind: 'weekly', day: 1, time: '08:00' }, 'en')).toBe('Co tydzień: Monday, 08:00');
    expect(says({ kind: 'monthly', day: 31, time: '08:00' })).toBe('Co miesiąc: dzień 31, 08:00');
    expect(says({ kind: 'once', at: new Date(2027, 0, 4, 9).getTime() })).toMatch(/^Raz: .*2027.*09:00$/);
  });

  it('puts next runs into seven day columns', () => {
    const now = Date.UTC(2027, 0, 4, 8);
    const cols = weekStrip(views(['r', Date.UTC(2027, 0, 4, 9), Date.UTC(2027, 0, 6, 9)]), now, 'UTC');
    expect(cols.map((c) => c.runs.length)).toEqual([1, 0, 1, 0, 0, 0, 0]);
    expect(cols.map((c) => c.day)).toEqual(['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08', '2027-01-09', '2027-01-10']);
  });

  it('takes the days of the time zone, sorts a day and leaves out what is past the week', () => {
    const now = Date.UTC(2027, 0, 4, 20);
    const later = Date.UTC(2027, 0, 4, 23, 30);
    const cols = weekStrip(views(['a', later, Date.UTC(2027, 0, 12)], ['b', Date.UTC(2027, 0, 4, 23, 10)]), now, 'Europe/Warsaw');
    expect(cols[0]).toEqual({ day: '2027-01-04', runs: [] });
    expect(cols[1].runs).toEqual([{ routineId: 'b', at: Date.UTC(2027, 0, 4, 23, 10) }, { routineId: 'a', at: later }]);
    expect(cols.flatMap((c) => c.runs)).toHaveLength(2);
    // A week with a clock change still has seven different days.
    const spring = weekStrip([], Date.UTC(2027, 2, 26, 23, 30), 'Europe/Warsaw').map((c) => c.day);
    expect(spring).toEqual(['2027-03-27', '2027-03-28', '2027-03-29', '2027-03-30', '2027-03-31', '2027-04-01', '2027-04-02']);
  });

  it('gives a state its tone and a reason its words', () => {
    expect((['queued', 'waitingForReset', 'running', 'sent', 'completed', 'noUpdate', 'skipped', 'failed'] as const).map(runStatusTone))
      .toEqual(['neutral', 'neutral', 'warning', 'ok', 'ok', 'neutral', 'neutral', 'danger']);
    expect(runReason({ status: 'skipped', reason: 'overlap' })).toBe('Poprzednie uruchomienie jeszcze trwało.');
    expect(runReason({ status: 'failed', reason: 'Agent mode is off.' })).toBe('Tryb Agent jest wyłączony.');
    expect(runReason({ status: 'failed', reason: 'spawn EIO' })).toBe('spawn EIO');
    expect(runReason({ status: 'failed' })).toBe('Tura agenta nie powiodła się.');
    expect(runReason({ status: 'completed' })).toBeNull();
  });
});

describe('the clock of a time zone', () => {
  it('reads what it writes', () => {
    const at = Date.UTC(2027, 6, 4, 7, 5);
    expect(clockText(at, 'Europe/Warsaw')).toBe('2027-07-04T09:05');
    expect(clockText(at, 'UTC')).toBe('2027-07-04T07:05');
    for (const zone of ['UTC', 'local', 'Europe/Warsaw', 'America/New_York', 'Asia/Kolkata']) expect(timeAt(clockText(at, zone), zone)).toBe(at);
  });

  it('follows the clock changes like the timer does', () => {
    // 02:30 does not exist: an hour later. 02:30 comes twice: the first one.
    expect(timeAt('2027-03-28T02:30', 'Europe/Warsaw')).toBe(Date.UTC(2027, 2, 28, 1, 30));
    expect(timeAt('2027-10-31T02:30', 'Europe/Warsaw')).toBe(Date.UTC(2027, 9, 31, 0, 30));
  });

  it('answers null for what is no time', () => {
    expect(timeAt('', 'UTC')).toBeNull();
    expect(timeAt('2027-13-40T09:00', 'UTC')).toBeNull();
    expect(timeAt('2027-01-04T09:00', 'Nowhere/Town')).toBeNull();
  });
});
