/** The dialog of one task with a clock: what to do, who does it and when; the rest waits under "Więcej". */
import { useEffect, useMemo, useRef, useState } from 'react';
import { homeOf } from '../../../shared/agentGroups';
import type { MessageKey } from '../../../shared/i18n';
import { ROUTINE_LIMITS, type CellMode, type LimitPolicy, type Routine } from '../../../shared/routines';
import { LOCAL_ZONE, weekdayName } from '../../../shared/scheduleText';
import { useFeatureFlags } from '../features';
import { useI18n } from '../i18n';
import { setBehaviour, useBehaviour } from '../settings/behaviour';
import { serviceShown } from '../settings/services';
import { useUnsavedEdits } from '../shell/unsavedEdits';
import { getS, useStore } from '../store';
import { Button, Callout, Checkbox, Dialog, Field, Input, NumberField, Select, Textarea, useConfirm } from '../ui';
import { FormMore } from '../ui/DetailForm';
import { ModelLine, useAgents, usualAgent, usualProfile, WhoSelect } from './agentChoice';
import { useWakes } from './automations';
import { showError } from './formErrors';
import { pageWords } from './pageWords';
import { saveRoutine, setRoutinesOn } from './routineActions';
import {
  accountSwitching, formFromRoutine, isAtNight, isMoreUnusual, missedOf, nameFromPrompt, providerOf, quietOf, routineFromForm, timeZones, type FormError, type RoutineForm, type ScheduleKind,
} from './routineForm';
import { WakesNote } from './WakesNote';
import './automations.css';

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

/** `agentRef`: who does a new one, until the user chooses somebody else. */
export function RoutineEditor({ routine, agentRef: maker, onClose }: { routine: Routine | null; agentRef?: string; onClose: () => void }) {
  const { tr, language, errorText } = useI18n();
  const confirm = useConfirm();
  const projects = useStore((st) => st.s.projects);
  const profiles = useStore((st) => st.s.profiles);
  const settings = useStore((st) => st.s.settings);
  const flags = useFeatureFlags();
  const [openedAt] = useState(() => Date.now());
  const [start] = useState(() => {
    // An agent of a project works there alone.
    const projectId = (maker && homeOf(maker)) ?? getS().activeProjectId ?? projects[0]?.id ?? '';
    const form = formFromRoutine(routine, { projectId, profileId: usualProfile(), now: openedAt });
    return maker ? { ...form, agentRef: maker } : form;
  });
  const [form, setForm] = useState(start);
  // As it was saved: a choice made now is in sight anyway, and one that is put back does not fold it.
  const [isUnusual] = useState(() => isMoreUnusual(start));
  const [keepsAwake, setKeepsAwake] = useState(false);
  const wakes = useWakes({ id: routine?.id ?? '', startsItself: routine?.enabled ?? true });
  const suggested = nameFromPrompt(form.prompt);
  const hasProject = projects.some((p) => p.id === form.projectId);
  /** `field`: the one that shows it; without one it stands above the form. */
  const [error, setError] = useState<{ error: string; field?: FormError['field'] } | null>(null);
  const [isBusy, setBusy] = useState(false);
  const fields = useRef<HTMLFormElement>(null);
  const agents = useAgents(form.projectId);
  const zones = useMemo(() => timeZones(start.timezone), [start]);

  // The save button is always on screen, the message may be above it.
  useEffect(() => { if (error) showError(fields.current); }, [error]);
  const errorOf = (field: FormError['field']) => (error?.field === field ? errorText(error.error) : undefined);

  const change = (part: Partial<RoutineForm>) => {
    setForm((now) => ({ ...now, ...part }));
    setError(null);
  };

  const agentRef = form.agentRef || usualAgent(agents);
  const agent = agents?.find((a) => a.agentRef === agentRef);
  const provider = form.target === 'agent' ? agent && providerOf(agent) : profiles.find((p) => p.id === form.profileId)?.cli;
  const switching = accountSwitching(provider ?? null, settings.accountSwitch);
  // Until the agents were read, a saved choice is not doubted.
  const isLimitKnown = form.target === 'cell' || agents !== null;
  const limitPolicy: LimitPolicy = form.limitPolicy === 'otherAccount' && isLimitKnown && switching === 'never' ? 'waitForReset' : form.limitPolicy;

  const limitHint = () => {
    if (!isLimitKnown) return undefined;
    if (switching === 'never') return tr('Ten dostawca nie pozwala na automatyczną zmianę konta.');
    if (limitPolicy === 'otherAccount' && switching === 'off') return tr('Automatyczne przełączanie kont jest wyłączone w ustawieniach, więc automatyzacja poczeka na reset.');
    return undefined;
  };

  async function save(): Promise<void> {
    if (isBusy) return;
    const made = routineFromForm({ ...form, agentRef, limitPolicy }, routine, Date.now());
    if ('error' in made) {
      setError(made);
      return;
    }
    setBusy(true);
    const failure = await saveRoutine(made.routine);
    if (failure === null) {
      if (wakes) setRoutinesOn(true);
      // Not when the time was moved out of the night afterwards.
      if (keepsAwake && isAtNight(form, Date.now())) void setBehaviour({ keepAwake: 'always' });
      onClose();
      return;
    }
    setBusy(false);
    setError({ error: pageWords(failure) });
  }

  const isChanged = JSON.stringify(form) !== JSON.stringify(start);
  useUnsavedEdits(isChanged);
  async function close(): Promise<void> {
    if (!isChanged || await confirm({
      title: tr('Odrzucić niezapisane zmiany?'),
      message: tr('Zmiany w tej automatyzacji nie zostały zapisane.'),
      confirmLabel: tr('Odrzuć zmiany'),
      tone: 'danger',
    })) onClose();
  }

  const timeField = (
    <Field label={tr('Godzina')}>
      <Input type="time" value={form.time} testId="routine-time" onChange={(time) => change({ time })} />
    </Field>
  );
  const isCell = form.target === 'cell';

  return (
    <Dialog
      open
      onClose={() => void close()}
      dismissable={!isBusy}
      title={routine?.name ?? tr('Nowa automatyzacja')}
      testId="dialog-routine"
      footer={(
        <>
          {wakes && <WakesNote />}
          <Button disabled={isBusy} testId="routine-cancel" onClick={() => void close()}>{tr('Anuluj')}</Button>
          <Button variant="primary" type="submit" form="routine-form" loading={isBusy} testId="routine-save">{tr('Zapisz')}</Button>
        </>
      )}
    >
      <form ref={fields} id="routine-form" className="automation-form" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {error && !error.field && <Callout tone="danger" testId="routine-error">{errorText(error.error)}</Callout>}
        <Field label={tr('Co ma zrobić')} error={errorOf('prompt')}>
          <Textarea value={form.prompt} rows={3} autoGrow maxRows={10} testId="routine-prompt" onChange={(prompt) => change({ prompt })} />
        </Field>

        <div className="automation-form__part">
          <Field label={tr('Kto')} error={errorOf('who')}>
            <WhoSelect
              agents={agents}
              value={isCell ? { kind: 'cell', profileId: form.profileId } : { kind: 'agent', agentRef }}
              testId="routine-agent"
              onChange={(who) => change(who.kind === 'cell' ? { target: 'cell', profileId: who.profileId } : { target: 'agent', agentRef: who.agentRef })}
            />
          </Field>
          {!isCell && <ModelLine agent={agent} testId="routine-model" />}
        </div>

        <div className="automation-form__part">
          <div className="automation-form__row">
            <Field label={tr('Kiedy')}>
              <Select value={form.kind} testId="routine-kind" onChange={(e) => change({ kind: e.target.value as ScheduleKind })}>
                {KINDS.map(({ value, label }) => <option key={value} value={value}>{tr(label)}</option>)}
              </Select>
            </Field>
            {form.kind === 'hourly' && (
              <Field label={tr('Minuta')}>
                <NumberField value={form.minute} min={0} max={59} testId="routine-minute" onChange={(minute) => change({ minute })} />
              </Field>
            )}
            {form.kind === 'weekly' && (
              <Field label={tr('Dzień tygodnia')}>
                <Select value={String(form.weekday)} testId="routine-weekday" onChange={(e) => change({ weekday: Number(e.target.value) })}>
                  {WEEK.map((day) => <option key={day} value={day}>{weekdayName(day, language)}</option>)}
                </Select>
              </Field>
            )}
            {form.kind === 'monthly' && (
              <Field label={tr('Dzień miesiąca')} hint={form.monthDay > 28 ? tr('W krótszym miesiącu: jego ostatni dzień.') : undefined}>
                <NumberField value={form.monthDay} min={1} max={31} testId="routine-month-day" onChange={(monthDay) => change({ monthDay })} />
              </Field>
            )}
            {(form.kind === 'daily' || form.kind === 'weekdays' || form.kind === 'weekly' || form.kind === 'monthly') && timeField}
            {form.kind === 'interval' && (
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
            {form.kind === 'once' && (
              <Field label={tr('Data i godzina')} error={errorOf('at')}>
                <Input type="datetime-local" value={form.at} testId="routine-at" onChange={(at) => change({ at })} />
              </Field>
            )}
            {form.kind === 'cron' && (
              <Field label={tr('Wyrażenie cron')} hint={tr('Pięć pól: minuta, godzina, dzień miesiąca, miesiąc, dzień tygodnia.')}>
                <Input className="automation-form__mono" value={form.cron} maxLength={200} testId="routine-cron" onChange={(cron) => change({ cron })} />
              </Field>
            )}
          </div>
          {isAtNight(form, openedAt) && (
            <div className="automation-night" data-testid="routine-night">
              <span className="automation-quiet">{tr('Komputer musi wtedy działać.')}</span>
              {serviceShown('keepAwake', flags) && <KeepAwake checked={keepsAwake} onChange={setKeepsAwake} />}
            </div>
          )}
        </div>

        {(projects.length > 1 || !hasProject) && (
          <Field label={tr('Projekt')} error={errorOf('project')}>
            <Select
              value={form.projectId}
              testId="routine-project"
              onChange={(e) => change({ projectId: e.target.value, agentRef: form.agentRef.startsWith('project:') ? '' : form.agentRef })}
            >
              {!hasProject && <option value={form.projectId}>{form.projectId ? tr('Usunięty projekt') : tr('Najpierw dodaj projekt')}</option>}
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
        )}

        <FormMore changed={isUnusual} testId="routine-more">
          <Field label={tr('Nazwa')}>
            <Input value={form.name} maxLength={120} placeholder={suggested} testId="routine-name" onChange={(name) => change({ name })} />
          </Field>
          {form.kind !== 'interval' && (
            <Field label={tr('Strefa czasowa')}>
              <Select value={form.timezone} testId="routine-timezone" onChange={(e) => change({ timezone: e.target.value })}>
                <option value={LOCAL_ZONE}>{tr('Czas komputera ({zone})', { zone: Intl.DateTimeFormat().resolvedOptions().timeZone })}</option>
                {zones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
              </Select>
            </Field>
          )}
          <Field label={tr('Gdy termin minie, a unimux nie działa')}>
            <Select value={missedOf(form)} testId="routine-missed" onChange={(e) => change({ missedPolicy: e.target.value === 'runOnce' ? 'runOnce' : 'skip' })}>
              <option value="skip">{tr('Pomiń')}</option>
              <option value="runOnce">{tr('Uruchom raz po starcie')}</option>
            </Select>
          </Field>
          <Field label={tr('Gdy limit użycia jest wyczerpany')} hint={limitHint()}>
            <Select value={limitPolicy} testId="routine-limit" onChange={(e) => change({ limitPolicy: e.target.value as LimitPolicy })}>
              <option value="waitForReset">{tr('Czekaj na reset')}</option>
              <option value="skip">{tr('Pomiń')}</option>
              <option value="otherAccount" disabled={switching === 'never'}>{tr('Inne konto')}</option>
            </Select>
          </Field>
          <Field label={tr('Najwięcej uruchomień na dzień')}>
            <NumberField value={form.maxRunsPerDay} min={1} max={ROUTINE_LIMITS.maxRunsPerDay} testId="routine-max-runs" onChange={(maxRunsPerDay) => change({ maxRunsPerDay })} />
          </Field>
          {isCell && (
            <Field label={tr('Komórka CLI')}>
              <Select value={form.cellMode} testId="routine-cell-mode" onChange={(e) => change({ cellMode: e.target.value as CellMode })}>
                <option value="reuse">{tr('Ta sama komórka')}</option>
                <option value="new">{tr('Za każdym razem nowa komórka')}</option>
              </Select>
            </Field>
          )}
          <Field
            label={tr('Skrypt sprawdzający (opcjonalny)')}
            hint={tr('Program i jego argumenty, każdy w osobnym wierszu. Działa w folderze projektu przed uruchomieniem, za Twoją zgodą. Gdy w ostatnim wierszu wypisze {answer}, agent się nie uruchomi.', { answer: '{"wake": false}' })}
          >
            <Textarea className="automation-form__mono" value={form.script} rows={2} autoGrow spellCheck={false} placeholder={'node\ncheck.mjs'} testId="routine-script" onChange={(script) => change({ script })} />
          </Field>
          {!isCell && (
            <Checkbox checked={quietOf(form)} label={tr('Agent może skończyć bez odpowiedzi, gdy nie ma nic nowego')} testId="routine-quiet" onChange={(quiet) => change({ quiet })} />
          )}
        </FormMore>
      </form>
    </Dialog>
  );
}
