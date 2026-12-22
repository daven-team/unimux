// Settings, section "Użycie" (1.3.0, plan 07): what each account's plan costs a month (`settings.usagePlans`), where the
// usage history starts and the reset of the usage log. The row ids are declared in settings/registry.ts.
import { useCallback, useEffect, useState } from 'react';
import { ProviderIcon } from '../../components/ProviderIcons';
import { SettingRow, SettingsCard, SettingsGroup, SettingsRowSection } from '../../components/SettingRow';
import { useI18n } from '../../i18n';
import { update, useStore } from '../../store';
import { Button, NumberField, Select, Skeleton, toast, useConfirm } from '../../ui';
import { useUsage } from '../../usage';
import { providerDisplayName } from '../../../../shared/providers';
import { updateSettings } from '../../../../shared/state';
import type { ProviderUsage } from '../../../../shared/usage';
import { MAX_MONTHLY_USD, type LedgerStatus, type PlanInfo } from '../../../../shared/usageLedger';
import { applyPlanChoice, automaticPlan, formatDay, formatUsd, planChoiceOf, PLAN_OPTIONS, type PlanChoice } from '../../../../shared/usageView';

/** How often the progress of the history is read, and only while it is being read. */
const PROGRESS_MS = 2000;
/** Right after a reset: the history is about to be read, its files are not counted yet. */
const RESTARTED: LedgerStatus = { historyFrom: null, backfill: { running: true, filesDone: 0, filesTotal: 0 }, readOnly: false };

/** The select's values besides the plan ids. */
const AUTO = 'auto';
const AMOUNT = 'amount';

/** One account: its plan as the app reads it, a plan of the table, or an own monthly amount. */
function PlanRow({ info, account }: { info: PlanInfo; account: ProviderUsage | undefined }) {
  const { tr, language } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const choice = planChoiceOf(info, settings.usagePlans);
  const automatic = automaticPlan(info, account?.plan);
  const options = PLAN_OPTIONS.filter((p) => p.provider === info.provider);
  const save = (next: PlanChoice) => update((st) => updateSettings(st, { usagePlans: applyPlanChoice(st.settings.usagePlans, info.accountKey, next) }));
  const pick = (value: string) => {
    if (value === AUTO) return save({ kind: 'auto' });
    if (value !== AMOUNT) return save({ kind: 'plan', planId: value });
    if (choice.kind === 'amount') return;
    // The own amount starts at the price that counted so far.
    const current = choice.kind === 'plan' ? options.find((p) => p.id === choice.planId) : automatic;
    save({ kind: 'amount', monthlyUsd: current?.monthlyUsd ?? 0 });
  };
  const provider = providerDisplayName(info.provider, settings);
  const name = account?.email ? `${provider} \u00b7 ${account.email}` : provider;
  const id = `settings-usage-plan-${info.accountId}`;
  return (
    <SettingRow
      rowId={`plan-${info.accountKey}`}
      title={<span className="usage-plan-account"><ProviderIcon provider={info.provider} size={20} /><span>{name}</span></span>}
      htmlFor={id}
      hint={info.counted ? undefined : tr('Nie liczy się (wygasła, nieopłacona lub klucz API)')}
    >
      <Select id={id} value={choice.kind === 'plan' ? choice.planId : choice.kind} onChange={(e) => pick(e.target.value)}>
        <option value={AUTO}>{automatic ? tr('Automatycznie ({plan})', { plan: automatic.name }) : tr('Automatycznie (nieznany)')}</option>
        {options.map((p) => <option key={p.id} value={p.id}>{`${p.name} (${formatUsd(p.monthlyUsd, language)})`}</option>)}
        <option value={AMOUNT}>{tr('Własna kwota miesięcznie')}</option>
      </Select>
      {choice.kind === 'amount' ? (
        <NumberField className="usage-plan-amount" aria-label={`${tr('Własna kwota miesięcznie')}: ${name}`} value={choice.monthlyUsd} min={0} max={MAX_MONTHLY_USD} step={0.01} unit="USD"
          onChange={(monthlyUsd) => save({ kind: 'amount', monthlyUsd })} />
      ) : null}
    </SettingRow>
  );
}

/** The plans of the signed-in accounts, read again when the accounts change; `null` until the first answer. */
function usePlans(accounts: ProviderUsage[]): { plans: PlanInfo[] | null; failed: boolean } {
  const [state, setState] = useState<{ plans: PlanInfo[] | null; failed: boolean }>({ plans: null, failed: false });
  useEffect(() => {
    let closed = false;
    window.mc.ledger.plans().then(
      (plans) => { if (!closed) setState({ plans, failed: false }); },
      () => { if (!closed) setState((st) => ({ ...st, failed: true })); },
    );
    return () => { closed = true; };
  }, [accounts]);
  return state;
}

/** The status of the ledger: read on opening, on every change of the ledger and, while the history is being read, for its progress. */
function useLedgerStatus() {
  const [status, setStatus] = useState<LedgerStatus | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let closed = false;
    const read = () => {
      window.mc.ledger.status().then(
        (now) => { if (!closed) { setStatus(now); setFailed(false); } },
        () => { if (!closed) setFailed(true); },
      );
    };
    read();
    const off = window.mc.on('ledger:changed', read);
    return () => { closed = true; off(); };
  }, []);
  useEffect(() => {
    if (!status?.backfill.running) return;
    let closed = false;
    const timer = setTimeout(() => {
      window.mc.ledger.status().then(
        (now) => { if (!closed) setStatus(now); },
        // Asked again after the next pause.
        () => { if (!closed) setStatus({ ...status }); },
      );
    }, PROGRESS_MS);
    return () => { closed = true; clearTimeout(timer); };
  }, [status]);
  const restarted = useCallback(() => setStatus(RESTARTED), []);
  return { status, failed, restarted };
}

export function UsageSection() {
  const { tr, language } = useI18n();
  const confirm = useConfirm();
  const accounts = useUsage().providers;
  const { plans, failed: plansFailed } = usePlans(accounts);
  const { status, failed: statusFailed, restarted } = useLedgerStatus();
  const [resetting, setResetting] = useState(false);

  const history = (): string => {
    if (!status) return tr(statusFailed ? 'nieznane' : 'Wczytywanie…');
    const { running, filesDone, filesTotal } = status.backfill;
    if (running && filesTotal > 0) return tr('Wczytywanie historii: {done} z {total} plików', { done: filesDone, total: filesTotal });
    if (status.historyFrom) return tr('Historia od {date}', { date: formatDay(status.historyFrom, language) });
    return tr(running ? 'Wczytywanie…' : 'Brak danych');
  };

  const reset = async () => {
    const confirmed = await confirm({
      title: tr('Wyczyść dziennik i wczytaj od nowa'),
      message: tr('Dziennik użycia zostanie wyczyszczony i wczytany ponownie z rozmów na dysku. Dane trybu Agent sprzed tej chwili znikną.'),
      confirmLabel: tr('Wyczyść'),
      tone: 'danger',
    });
    if (!confirmed) return;
    setResetting(true);
    const { ok } = await window.mc.ledger.reset().catch(() => ({ ok: false }));
    setResetting(false);
    if (ok) restarted();
    else toast({ tone: 'danger', text: tr('Nie udało się wyczyścić dziennika użycia.') });
  };

  return <>
    <SettingsRowSection rowId="plans" className="settings-group">
      <h3 className="settings-group-title">{tr('Plany i koszty')}</h3>
      <SettingsCard>
        {plans === null
          ? (plansFailed ? <p className="settings-note">{tr('Nie udało się wczytać tego widoku.')}</p> : <Skeleton lines={2} />)
          : plans.length === 0
            ? <p className="settings-note">{tr('Brak zalogowanych kont')}</p>
            : plans.map((info) => <PlanRow key={info.accountId} info={info} account={accounts.find((a) => a.accountId === info.accountId)} />)}
      </SettingsCard>
    </SettingsRowSection>
    <SettingsGroup>
      <SettingRow rowId="history" title={tr('Historia użycia')} hint={status?.readOnly ? tr('Dziennik użycia zapisała nowsza wersja unimux; pokazuję go bez zmian.') : undefined}>
        <span className="usage-history-from">{history()}</span>
      </SettingRow>
      <SettingRow rowId="reset" title={tr('Dziennik użycia zostanie wyczyszczony i wczytany ponownie z rozmów na dysku. Dane trybu Agent sprzed tej chwili znikną.')}>
        <Button variant="danger" icon="refresh" loading={resetting} disabled={status?.readOnly} onClick={() => { void reset(); }}>{tr('Wyczyść dziennik i wczytaj od nowa')}</Button>
      </SettingRow>
    </SettingsGroup>
  </>;
}
