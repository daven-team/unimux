/** When a task with a clock runs: the fields of its form that say so. */
import type { MessageKey } from '../../../shared/i18n';
import { ROUTINE_LIMITS } from '../../../shared/routines';
import { weekdayName } from '../../../shared/scheduleText';
import { useFeatureFlags } from '../features';
import { useI18n } from '../i18n';
import { useBehaviour } from '../settings/behaviour';
import { serviceShown } from '../settings/services';
import { Checkbox, Field, Input, NumberField, Select } from '../ui';
import { isAtNight, type RoutineForm, type ScheduleKind } from './routineForm';

const KINDS: readonly { value: ScheduleKind; label: MessageKey }[] = [
  { value: 'daily', label: 'Codziennie' },
  { value: 'weekdays', label: 'Dni robocze' },
  { value: 'weekly', label: 'Co tydzień' },
  { value: 'monthly', label: 'Co miesiąc' },
  { value: 'hourly', label: 'Co godzinę' },
  { value: 'once', label: 'Raz' },
  { value: 'interval', label: 'Co pewien czas' },
  { value: 'cron', label: 'Cron' },
];
/** Monday first. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];

/** Beside a time at night; nothing when the computer stays awake already. */
function KeepAwake({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  const { tr } = useI18n();
  const { now } = useBehaviour();
  return now && now.keepAwake !== 'always' ? <Checkbox checked={checked} label={tr('Nie usypiaj')} testId="routine-keep-awake" onChange={onChange} /> : null;
}

/** `openedAt`: when the form was opened, for what counts as the night. */
export function ScheduleFields({ form, change, openedAt, atError, keepsAwake, onKeepsAwake }: {
  form: RoutineForm; change: (part: Partial<RoutineForm>) => void; openedAt: number; atError: string | undefined; keepsAwake: boolean; onKeepsAwake: (keeps: boolean) => void;
}) {
  const { tr, language } = useI18n();
  const flags = useFeatureFlags();
  const { kind } = form;
  return (
    <>
      <div className="automation-form__row">
        <Field label={tr('Kiedy')}>
          <Select value={kind} testId="routine-kind" onChange={(e) => change({ kind: e.target.value as ScheduleKind })}>
            {KINDS.map(({ value, label }) => <option key={value} value={value}>{tr(label)}</option>)}
          </Select>
        </Field>
        {kind === 'hourly' && (
          <Field label={tr('Minuta')}>
            <NumberField value={form.minute} min={0} max={59} testId="routine-minute" onChange={(minute) => change({ minute })} />
          </Field>
        )}
        {kind === 'weekly' && (
          <Field label={tr('Dzień tygodnia')}>
            <Select value={String(form.weekday)} testId="routine-weekday" onChange={(e) => change({ weekday: Number(e.target.value) })}>
              {WEEK.map((day) => <option key={day} value={day}>{weekdayName(day, language)}</option>)}
            </Select>
          </Field>
        )}
        {kind === 'monthly' && (
          <Field label={tr('Dzień miesiąca')} hint={form.monthDay > 28 ? tr('W krótszym miesiącu: jego ostatni dzień.') : undefined}>
            <NumberField value={form.monthDay} min={1} max={31} testId="routine-month-day" onChange={(monthDay) => change({ monthDay })} />
          </Field>
        )}
        {(kind === 'daily' || kind === 'weekdays' || kind === 'weekly' || kind === 'monthly') && (
          <Field label={tr('Godzina')}>
            <Input type="time" value={form.time} testId="routine-time" onChange={(time) => change({ time })} />
          </Field>
        )}
        {kind === 'interval' && (
          <Field label={tr('Odstęp w minutach')} hint={tr('Od 10 minut do 7 dni.')}>
            <NumberField
              value={form.interval}
              min={ROUTINE_LIMITS.minIntervalMinutes}
              max={ROUTINE_LIMITS.maxIntervalMinutes}
              testId="routine-interval"
              onChange={(interval) => change({ interval })}
            />
          </Field>
        )}
        {kind === 'once' && (
          <Field label={tr('Data i godzina')} error={atError}>
            <Input type="datetime-local" value={form.at} testId="routine-at" onChange={(at) => change({ at })} />
          </Field>
        )}
        {kind === 'cron' && (
          <Field label={tr('Wyrażenie cron')} hint={tr('Pięć pól: minuta, godzina, dzień miesiąca, miesiąc, dzień tygodnia.')}>
            <Input className="automation-form__mono" value={form.cron} maxLength={200} testId="routine-cron" onChange={(cron) => change({ cron })} />
          </Field>
        )}
      </div>
      {isAtNight(form, openedAt) && (
        <div className="automation-night" data-testid="routine-night">
          <span className="automation-quiet">{tr('Komputer musi wtedy działać.')}</span>
          {serviceShown('keepAwake', flags) && <KeepAwake checked={keepsAwake} onChange={onKeepsAwake} />}
        </div>
      )}
    </>
  );
}
