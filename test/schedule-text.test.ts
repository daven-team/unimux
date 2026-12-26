import { describe, expect, it } from 'vitest';
import type { MessageKey, MessageParams } from '../src/shared/i18n';
import { clockText, describeSchedule, runReason, timeAt } from '../src/shared/scheduleText';

const tr = (key: MessageKey, params?: MessageParams) => key.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name]));

describe('schedule text', () => {
  it('describes schedules', () => {
    const says = (schedule: Parameters<typeof describeSchedule>[0], language = 'pl') => describeSchedule(schedule, tr, language);
    expect(says({ kind: 'daily', time: '09:00' })).toBe('Codziennie o 09:00');
    expect(says({ kind: 'interval', minutes: 90, anchor: 0 })).toBe('Co 90 min');
    expect([60, 120, 1440, 2880, 10_080].map((minutes) => says({ kind: 'interval', minutes, anchor: 0 }))).toEqual(['Co godzinę', 'Co 2 godziny', 'Co 24 godziny', 'Co 2 dni', 'Co 7 dni']);
    expect(says({ kind: 'cron', expr: '0 9 * * 1' })).toBe('Cron: 0 9 * * 1');
    expect(says({ kind: 'cron', expr: '*/15 9-17 * * 1-5' })).toBe('Cron: */15 9-17 * * 1-5');
    expect([0, 5].map((minute) => says({ kind: 'hourly', minute }))).toEqual(['Co godzinę', 'Co godzinę, 5 min po pełnej']);
    expect(says({ kind: 'weekdays', time: '07:30' })).toBe('W dni robocze o 07:30');
    expect(says({ kind: 'weekly', day: 0, time: '08:00' })).toBe('Co tydzień: niedziela, 08:00');
    expect(says({ kind: 'weekly', day: 1, time: '08:00' }, 'en')).toBe('Co tydzień: Monday, 08:00');
    expect(says({ kind: 'monthly', day: 31, time: '08:00' })).toBe('Co miesiąc: dzień 31, 08:00');
    expect(says({ kind: 'once', at: new Date(2027, 0, 4, 9).getTime() })).toMatch(/^Raz: .*2027.*09:00$/);
  });

  it('gives a reason its words', () => {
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
