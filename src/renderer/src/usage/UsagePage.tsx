// The Usage page (rail page `usage`, a lazy chunk): reads the ledger and hands the report to UsagePageView. It reads on
// opening, on a changed choice and once per `ledger:changed`; only while the history is still being read does it also ask
// for the progress. Nothing runs once the page is closed (RailViewHost unmounts it).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { providerDisplayName } from '../../../shared/providers';
import type { LedgerStatus, ReportQuery, UsageReport } from '../../../shared/usageLedger';
import { hasUsageFilter, usageFilterOptions, type UsageDim, type UsageFilterDim, type UsageFilterOptions, type UsageMetric } from '../../../shared/usageView';
import { openSettings } from '../settings/openSettings';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { useUiText } from '../ui/text';
import { UsagePageView } from './UsagePageView';

/** How often the progress of the history is read, and only while it is being read. */
const PROGRESS_MS = 2000;
const NO_STATUS: LedgerStatus = { historyFrom: null, backfill: { running: false, filesDone: 0, filesTotal: 0 }, readOnly: false };
const NO_OPTIONS: UsageFilterOptions = { providers: [], projects: [], agents: [] };

const openSource = (url: string) => { void window.mc.openExternal(url); };

export default function UsagePage() {
  const tr = useUiText();
  const settings = useStore((st) => st.s.settings);
  const projects = useStore((st) => st.s.projects);
  const [query, setQuery] = useState<ReportQuery>({ days: 30 });
  const [metric, setMetric] = useState<UsageMetric>('cost');
  /** The report of the chosen filters, and the one of the same period without filters that names what can be chosen. */
  const [loaded, setLoaded] = useState<{ report: UsageReport; unfiltered: UsageReport } | null>(null);
  const [status, setStatus] = useState<LedgerStatus>(NO_STATUS);
  const [failed, setFailed] = useState(false);
  /** The number of the last read: an older answer that comes late is dropped. */
  const lastRead = useRef(0);

  const load = useCallback(async () => {
    const read = ++lastRead.current;
    try {
      const wanted = window.mc.ledger.report(query);
      const [report, unfiltered, now] = await Promise.all([wanted, hasUsageFilter(query) ? window.mc.ledger.report({ days: query.days }) : wanted, window.mc.ledger.status()]);
      if (read !== lastRead.current) return;
      setLoaded({ report, unfiltered });
      setStatus(now);
      setFailed(false);
    } catch {
      if (read !== lastRead.current) return;
      // The old numbers would stand under the new choices: say that they could not be read instead.
      setLoaded(null);
      setFailed(true);
    }
  }, [query]);

  useEffect(() => {
    void load();
    const off = window.mc.on('ledger:changed', () => { void load(); });
    return () => { lastRead.current++; off(); };
  }, [load]);

  // The end of the history does not always change a record, so no event tells about it: follow the progress until then.
  useEffect(() => {
    if (!status.backfill.running) return;
    let closed = false;
    const timer = setTimeout(() => {
      window.mc.ledger.status().then(
        (now) => {
          if (closed) return;
          setStatus(now);
          if (!now.backfill.running) void load();
        },
        () => { if (!closed) setStatus((s) => ({ ...s })); },
      );
    }, PROGRESS_MS);
    return () => { closed = true; clearTimeout(timer); };
  }, [status, load]);

  const providerName = useCallback((id: string) => providerDisplayName(id, settings), [settings]);

  // The report knows accounts only by their keys. Their names come from the signed-in accounts.
  const [accounts, setAccounts] = useState<ReadonlyMap<string, { provider: string; email: string }>>(new Map());
  const accountKeys = loaded?.report.byAccount.map((row) => row.key).join(' ') ?? '';
  useEffect(() => {
    if (!accountKeys) return;
    let closed = false;
    const read = async () => {
      const [plans, usage] = await Promise.all([window.mc.ledger.plans(), window.mc.getUsage()]);
      if (closed) return;
      setAccounts(new Map(plans.flatMap((plan) => {
        const email = usage.providers.find((u) => u.accountId === plan.accountId)?.email;
        return email ? [[plan.accountKey, { provider: plan.provider, email }] as const] : [];
      })));
    };
    // Without the names the table shows the keys.
    read().catch(() => undefined);
    return () => { closed = true; };
  }, [accountKeys]);

  const rowLabel = useCallback((dim: UsageDim, key: string): string | null => {
    if (dim === 'project') return projects.find((p) => p.id === key)?.name ?? tr('Usunięty projekt');
    if (dim !== 'account') return null;
    const account = accounts.get(key);
    return account ? `${providerName(account.provider)} \u00b7 ${account.email}` : null;
  }, [projects, accounts, providerName, tr]);
  const filterOptions = useMemo(() => {
    if (!loaded) return NO_OPTIONS;
    const label = (dim: UsageFilterDim, key: string): string | null => {
      if (dim === 'provider') return providerName(key);
      if (dim === 'project') return projects.find((p) => p.id === key)?.name ?? null;
      return loaded.unfiltered.byAgent.find((row) => row.key === key)?.label ?? key;
    };
    return usageFilterOptions(loaded.unfiltered, query, label);
  }, [loaded, query, projects, providerName]);

  if (failed && !loaded) {
    return (
      <EmptyState
        icon="warning"
        title={tr('Nie udało się wczytać tego widoku.')}
        actions={<Button testId="usage-retry" onClick={() => { void load(); }}>{tr('Spróbuj ponownie')}</Button>}
        testId="usage-failed"
      />
    );
  }
  return (
    <UsagePageView
      report={loaded?.report ?? null}
      status={status}
      query={query}
      metric={metric}
      onQuery={setQuery}
      onChoosePlan={() => openSettings('usage', { row: 'plans' })}
      onMetric={setMetric}
      filterOptions={filterOptions}
      providerName={providerName}
      rowLabel={rowLabel}
      onOpenSource={openSource}
    />
  );
}
