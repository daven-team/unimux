// The Usage page (rail page `usage`, a lazy chunk): what is left on the accounts, and what was used. It reads the ledger and
// hands the report to UsagePageView. It reads on opening, on a changed choice and after a `ledger:changed`, one read at a time;
// only while the history is still being read does it also ask for the progress. Nothing runs once the page is closed
// (RailViewHost unmounts it).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { providerDisplayName } from '../../../shared/providers';
import type { LedgerStatus, ReportQuery, UsageReport } from '../../../shared/usageLedger';
import { hasUsageFilter, isSameUsageQuery, usageFilterOptions, type UsageDim, type UsageFilterDim, type UsageFilterOptions, type UsageMetric } from '../../../shared/usageView';
import { nameOfAgent } from '../agent/agentDirectory';
import { openSettings } from '../settings/openSettings';
import { useStore } from '../store';
import { useUiText } from '../ui/text';
import { LimitsSection } from './LimitsSection';
import { forgetUsageWish, useUsageWish } from './openUsagePage';
import { readAgain, type Reader } from './readAgain';
import { UsagePageView } from './UsagePageView';

/** How often the progress of the history is read, and only while it is being read. */
const PROGRESS_MS = 2000;
const NO_STATUS: LedgerStatus = { historyFrom: null, backfill: { running: false, filesDone: 0, filesTotal: 0 }, readOnly: false };
const NO_OPTIONS: UsageFilterOptions = { providers: [], projects: [], agents: [] };

/** `unfiltered` is the report of the same period without filters: it names what can be chosen. */
interface Answer { query: ReportQuery; report: UsageReport; unfiltered: UsageReport }

const openSource = (url: string) => { void window.mc.openExternal(url); };

export default function UsagePage() {
  const tr = useUiText();
  const settings = useStore((st) => st.s.settings);
  const projects = useStore((st) => st.s.projects);
  const wish = useUsageWish();
  const [query, setQuery] = useState<ReportQuery>({ days: 30, ...wish });
  const [metric, setMetric] = useState<UsageMetric>('cost');
  /** The last answer of every query asked while the page is open, the newest last. A choice made before shows its numbers at once. */
  const [answers, setAnswers] = useState<readonly Answer[]>([]);
  const [status, setStatus] = useState<LedgerStatus>(NO_STATUS);
  /** The last read of the query failed. */
  const [isFailed, setFailed] = useState(false);
  const reader = useRef<Reader | null>(null);

  useEffect(() => {
    const read = async () => {
      const wanted = window.mc.ledger.report(query);
      const [report, unfiltered, now] = await Promise.all([wanted, hasUsageFilter(query) ? window.mc.ledger.report({ days: query.days }) : wanted, window.mc.ledger.status()]);
      return { answer: { query, report, unfiltered }, now };
    };
    const current = readAgain(read, ({ answer: next, now }) => {
      setAnswers((old) => [...old.filter((a) => !isSameUsageQuery(a.query, next.query)), next]);
      setStatus(now);
      setFailed(false);
    }, () => setFailed(true));
    reader.current = current;
    const off = window.mc.on('ledger:changed', () => current.again());
    return () => { current.stop(); off(); };
  }, [query]);

  // Somebody came for one agent: at once with its numbers, also when the page was open already.
  useEffect(() => {
    if (!wish) return;
    setQuery((now) => (isSameUsageQuery(now, { days: 30, ...wish }) ? now : { days: 30, ...wish }));
    forgetUsageWish();
  }, [wish]);

  const own = answers.find((a) => isSameUsageQuery(a.query, query));
  // Under a query not read yet the newest answer only holds the place: its numbers are not shown.
  const answer = own ?? answers.at(-1) ?? null;
  const hasFailed = isFailed && !own;
  const ask = (next: ReportQuery) => { setFailed(false); setQuery(next); };
  // The message goes with the press, so a second failure is seen and read out again.
  const retry = () => { setFailed(false); reader.current?.again(); };

  // The end of the history does not always change a record, so no event tells about it: follow the progress until then.
  useEffect(() => {
    if (!status.backfill.running) return;
    let closed = false;
    const timer = setTimeout(() => {
      window.mc.ledger.status().then(
        (now) => {
          if (closed) return;
          setStatus(now);
          if (!now.backfill.running) reader.current?.again();
        },
        () => { if (!closed) setStatus((s) => ({ ...s })); },
      );
    }, PROGRESS_MS);
    return () => { closed = true; clearTimeout(timer); };
  }, [status]);

  const providerName = useCallback((id: string) => providerDisplayName(id, settings), [settings]);

  // The report knows accounts only by their keys. Their names come from the signed-in accounts.
  const [accounts, setAccounts] = useState<ReadonlyMap<string, { provider: string; email: string }>>(new Map());
  const accountKeys = answer?.report.byAccount.map((row) => row.key).join(' ') ?? '';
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
    if (!answer) return NO_OPTIONS;
    const label = (dim: UsageFilterDim, key: string): string | null => {
      if (dim === 'provider') return providerName(key);
      if (dim === 'project') return projects.find((p) => p.id === key)?.name ?? null;
      return answer.unfiltered.byAgent.find((row) => row.key === key)?.label ?? nameOfAgent(key);
    };
    return usageFilterOptions(answer.unfiltered, query, label);
  }, [answer, query, projects, providerName]);

  return (
    <UsagePageView
      limits={<LimitsSection />}
      report={hasFailed ? null : answer?.report ?? null}
      isWaiting={answer !== null && !own && !hasFailed}
      onRetry={hasFailed ? retry : undefined}
      status={status}
      query={query}
      metric={metric}
      onQuery={ask}
      onChoosePlan={() => openSettings('usage', { row: 'plans' })}
      onMetric={setMetric}
      filterOptions={filterOptions}
      providerName={providerName}
      rowLabel={rowLabel}
      onOpenSource={openSource}
    />
  );
}
