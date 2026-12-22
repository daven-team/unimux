/** The dialog of one routine: a new one, or one of the schedule. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentEntry } from '../../../shared/catalog';
import type { MessageKey } from '../../../shared/i18n';
import { providerDisplayName, type ProviderNameSource } from '../../../shared/providers';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import { ROUTINE_LIMITS, type LimitPolicy, type Routine } from '../../../shared/routines';
import { LOCAL_ZONE, weekdayName } from '../../../shared/scheduleText';
import { agentName } from '../catalog/agentForm';
import { useI18n } from '../i18n';
import { getS, useStore } from '../store';
import { Button, Callout, Checkbox, Dialog, Field, Input, NumberField, SegmentedControl, Select, Textarea, useConfirm } from '../ui';
import { saveRoutine } from './routineActions';
import { accountSwitching, formFromRoutine, providerOf, routineFromForm, timeZones, type RoutineForm, type ScheduleKind } from './routineForm';
import './routines.css';

const KINDS: readonly { value: ScheduleKind; label: MessageKey }[] = [
  { value: 'hourly', label: 'Co godzinę' },
  { value: 'daily', label: 'Codziennie' },
  { value: 'weekdays', label: 'Dni robocze' },
  { value: 'weekly', label: 'Co tydzień' },
  { value: 'monthly', label: 'Co miesiąc' },
  { value: 'interval', label: 'Co pewien czas' },
  { value: 'once', label: 'Raz' },
  { value: 'cron', label: 'Cron' },
];
/** Monday first. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];

/** The agents a thread can start with in the project; `null` until they were read. */
function useAgents(projectId: string): readonly AgentEntry[] | null {
  const [read, setRead] = useState<{ projectId: string; entries: readonly AgentEntry[] } | null>(null);
  useEffect(() => {
    if (!projectId) return;
    let lastRead = 0;
    const refresh = () => {
      const id = ++lastRead;
      window.mc.catalog.list(projectId).then((entries) => { if (id === lastRead) setRead({ projectId, entries }); }, () => undefined);
    };
    refresh();
    const off = window.mc.on('catalog:changed', refresh);
    return () => { lastRead++; off(); };
  }, [projectId]);
  return useMemo(() => {
    if (read?.projectId !== projectId) return null;
    const canChat = (entry: AgentEntry) => PROVIDER_REGISTRY.some((p) => p.id === providerOf(entry) && p.agentTransport);
    return read.entries.filter((entry) => (entry.scope === 'builtin' ? canChat(entry) : entry.editable));
  }, [read, projectId]);
}

export function RoutineEditor({ routine, onClose }: { routine: Routine | null; onClose: () => void }) {
  const { tr, language, errorText } = useI18n();
  const confirm = useConfirm();
  const projects = useStore((st) => st.s.projects);
  const allProfiles = useStore((st) => st.s.profiles);
  const settings = useStore((st) => st.s.settings);
  const profiles = allProfiles.filter((p) => p.cli !== 'shell');
  const [start] = useState(() => {
    const { activeProjectId, settings: { lastProfileId } } = getS();
    const profileId = (profiles.find((p) => p.id === lastProfileId) ?? profiles[0])?.id ?? '';
    return formFromRoutine(routine, { projectId: activeProjectId ?? projects[0]?.id ?? '', profileId, now: Date.now() });
  });
  const [form, setForm] = useState(start);
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setBusy] = useState(false);
  const fields = useRef<HTMLFormElement>(null);
  const agents = useAgents(form.projectId);
  const zones = useMemo(() => timeZones(start.timezone), [start]);

  // The save button is always on screen, the message may be above it.
  useEffect(() => { if (error !== null) fields.current?.querySelector('[role="alert"]')?.scrollIntoView({ block: 'nearest' }); }, [error]);

  const change = (part: Partial<RoutineForm>) => {
    setForm((now) => ({ ...now, ...part }));
    setError(null);
  };

  // A new routine starts with Claude.
  const agentRef = form.agentRef || ((agents?.find((a) => a.agentRef === 'builtin:claude') ?? agents?.[0])?.agentRef ?? '');
  const agent = agents?.find((a) => a.agentRef === agentRef);
  const provider = form.target === 'agent' ? agent && providerOf(agent) : profiles.find((p) => p.id === form.profileId)?.cli;
  const switching = accountSwitching(provider ?? null, settings.accountSwitch);
  // Until the agents were read, a saved choice is not doubted.
  const isLimitKnown = form.target === 'cell' || agents !== null;
  const limitPolicy: LimitPolicy = form.limitPolicy === 'otherAccount' && isLimitKnown && switching === 'never' ? 'waitForReset' : form.limitPolicy;

  const agentLabel = (entry: AgentEntry): string => {
    const name = agentName(entry);
    if (entry.scope === 'builtin') return providerDisplayName(name, settings as ProviderNameSource);
    const isDouble = (agents ?? []).filter((other) => other.scope !== 'builtin' && agentName(other) === name).length > 1;
    if (!isDouble) return name;
    return `${name} (${entry.scope === 'unimux' ? 'unimux' : tr(entry.scope === 'user' ? 'Dla mnie' : 'Projekt')})`;
  };
  const limitHint = () => {
    if (!isLimitKnown) return undefined;
    if (switching === 'never') return tr('Ten dostawca nie pozwala na automatyczną zmianę konta.');
    if (limitPolicy === 'otherAccount' && switching === 'off') return tr('Automatyczne przełączanie kont jest wyłączone w ustawieniach, więc zadanie poczeka na reset.');
    return undefined;
  };

  async function save(): Promise<void> {
    if (isBusy) return;
    const made = routineFromForm({ ...form, agentRef, limitPolicy }, routine, Date.now());
    if ('error' in made) {
      setError(made.error);
      return;
    }
    setBusy(true);
    const failure = await saveRoutine(made.routine);
    if (failure === null) {
      onClose();
      return;
    }
    setBusy(false);
    setError(failure);
  }

  async function close(): Promise<void> {
    const isChanged = JSON.stringify(form) !== JSON.stringify(start);
    if (!isChanged || await confirm({
      title: tr('Odrzucić niezapisane zmiany?'),
      message: tr('Zmiany w tym zadaniu nie zostały zapisane.'),
      confirmLabel: tr('Odrzuć zmiany'),
      tone: 'danger',
    })) onClose();
  }

  const timeField = (
    <Field label={tr('Godzina')}>
      <Input type="time" value={form.time} testId="routine-time" onChange={(time) => change({ time })} />
    </Field>
  );

  return (
    <Dialog
      open
      size="lg"
      onClose={() => void close()}
      dismissable={!isBusy}
      title={tr(routine ? 'Edytuj zadanie harmonogramu' : 'Nowe zadanie harmonogramu')}
      testId="dialog-routine"
      footer={(
        <>
          <Button disabled={isBusy} testId="routine-cancel" onClick={() => void close()}>{tr('Anuluj')}</Button>
          <Button variant="primary" type="submit" form="routine-form" loading={isBusy} testId="routine-save">{tr('Zapisz')}</Button>
        </>
      )}
    >
      <form ref={fields} id="routine-form" className="routine-form" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {error !== null && <Callout tone="danger" testId="routine-error">{errorText(error)}</Callout>}
        <Field label={tr('Nazwa')}>
          <Input value={form.name} maxLength={120} testId="routine-name" onChange={(name) => change({ name })} />
        </Field>

        <section className="routine-form__part">
          <h3 className="routine-form__label">{tr('Kto to robi')}</h3>
          <SegmentedControl
            ariaLabel={tr('Kto to robi')}
            value={form.target}
            options={[{ value: 'agent', label: tr('Agent'), testId: 'routine-target-agent' }, { value: 'cell', label: tr('Profil CLI'), testId: 'routine-target-cell' }]}
            onChange={(target) => change({ target })}
          />
          <div className="routine-form__row">
            <Field label={tr('Projekt')}>
              <Select
                value={form.projectId}
                testId="routine-project"
                onChange={(e) => change({ projectId: e.target.value, agentRef: form.agentRef.startsWith('project:') ? '' : form.agentRef })}
              >
                {!projects.some((p) => p.id === form.projectId) && <option value={form.projectId}>{form.projectId ? tr('Usunięty projekt') : tr('Najpierw dodaj projekt')}</option>}
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            {form.target === 'agent' ? (
              <Field label={tr('Agent')}>
                <Select value={agentRef} testId="routine-agent" onChange={(e) => change({ agentRef: e.target.value })}>
                  {/* Not read yet, or its file is gone: the choice stays until the user makes another one. */}
                  {!agent && <option value={agentRef}>{agentRef ? agentRef.slice(agentRef.lastIndexOf(':') + 1) : tr('Wybierz agenta')}</option>}
                  {agents?.map((entry) => <option key={entry.agentRef} value={entry.agentRef}>{agentLabel(entry)}</option>)}
                </Select>
              </Field>
            ) : (
              <Field label={tr('Profil CLI')}>
                <Select value={form.profileId} testId="routine-profile" onChange={(e) => change({ profileId: e.target.value })}>
                  {!profiles.some((p) => p.id === form.profileId) && (
                    <option value={form.profileId}>{allProfiles.find((p) => p.id === form.profileId)?.name ?? tr(form.profileId ? 'Usunięty profil' : 'Wybierz profil')}</option>
                  )}
                  {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              </Field>
            )}
          </div>
          {form.target === 'cell' && (
            <SegmentedControl
              ariaLabel={tr('Komórka CLI')}
              value={form.cellMode}
              options={[{ value: 'reuse', label: tr('Ta sama komórka'), testId: 'routine-cell-reuse' }, { value: 'new', label: tr('Za każdym razem nowa komórka'), testId: 'routine-cell-new' }]}
              onChange={(cellMode) => change({ cellMode })}
            />
          )}
        </section>

        <Field label={tr('Polecenie dla agenta')}>
          <Textarea value={form.prompt} rows={4} autoGrow maxRows={10} testId="routine-prompt" onChange={(prompt) => change({ prompt })} />
        </Field>

        <section className="routine-form__part">
          <h3 className="routine-form__label">{tr('Kiedy')}</h3>
          <SegmentedControl
            className="routine-form__kinds"
            ariaLabel={tr('Kiedy')}
            value={form.kind}
            options={KINDS.map(({ value, label }) => ({ value, label: tr(label), testId: `routine-kind-${value}` }))}
            onChange={(kind) => change({ kind })}
          />
          <div className="routine-form__row">
            {form.kind === 'hourly' && (
              <Field label={tr('Minuta')}>
                <NumberField value={form.minute} min={0} max={59} testId="routine-minute" onChange={(minute) => change({ minute })} />
              </Field>
            )}
            {(form.kind === 'daily' || form.kind === 'weekdays') && timeField}
            {form.kind === 'weekly' && (
              <>
                <Field label={tr('Dzień tygodnia')}>
                  <Select value={String(form.weekday)} testId="routine-weekday" onChange={(e) => change({ weekday: Number(e.target.value) })}>
                    {WEEK.map((day) => <option key={day} value={day}>{weekdayName(day, language)}</option>)}
                  </Select>
                </Field>
                {timeField}
              </>
            )}
            {form.kind === 'monthly' && (
              <>
                <Field label={tr('Dzień miesiąca')} hint={tr('W krótszym miesiącu: jego ostatni dzień.')}>
                  <NumberField value={form.monthDay} min={1} max={31} testId="routine-month-day" onChange={(monthDay) => change({ monthDay })} />
                </Field>
                {timeField}
              </>
            )}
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
              <Field label={tr('Data i godzina')}>
                <Input type="datetime-local" value={form.at} testId="routine-at" onChange={(at) => change({ at })} />
              </Field>
            )}
            {form.kind === 'cron' && (
              <Field label={tr('Wyrażenie cron')} hint={tr('Pięć pól: minuta, godzina, dzień miesiąca, miesiąc, dzień tygodnia.')}>
                <Input className="routine-form__mono" value={form.cron} maxLength={200} testId="routine-cron" onChange={(cron) => change({ cron })} />
              </Field>
            )}
            {form.kind !== 'interval' && (
              <Field label={tr('Strefa czasowa')}>
                <Select value={form.timezone} testId="routine-timezone" onChange={(e) => change({ timezone: e.target.value })}>
                  <option value={LOCAL_ZONE}>{tr('Czas komputera ({zone})', { zone: Intl.DateTimeFormat().resolvedOptions().timeZone })}</option>
                  {zones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
                </Select>
              </Field>
            )}
          </div>
        </section>

        <div className="routine-form__row">
          <Field label={tr('Gdy termin minie, a unimux nie działa')}>
            <Select value={form.missedPolicy} testId="routine-missed" onChange={(e) => change({ missedPolicy: e.target.value === 'runOnce' ? 'runOnce' : 'skip' })}>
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
        </div>

        <Field
          label={tr('Skrypt sprawdzający (opcjonalny)')}
          hint={tr('Program i jego argumenty, każdy w osobnym wierszu. Działa w folderze projektu przed uruchomieniem, za Twoją zgodą. Gdy w ostatnim wierszu wypisze {answer}, agent się nie uruchomi.', { answer: '{"wake": false}' })}
        >
          <Textarea className="routine-form__mono" value={form.script} rows={2} autoGrow spellCheck={false} placeholder={'node\ncheck.mjs'} testId="routine-script" onChange={(script) => change({ script })} />
        </Field>
        {form.target === 'agent' && (
          <Checkbox checked={form.quiet} label={tr('Agent może skończyć bez odpowiedzi, gdy nie ma nic nowego')} testId="routine-quiet" onChange={(quiet) => change({ quiet })} />
        )}
      </form>
    </Dialog>
  );
}
