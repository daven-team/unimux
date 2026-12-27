// The Usage page as a pure view: a report, the ledger's status and the choices come in as props, every change goes out
// through a callback. No bridge and no store here (UsagePage reads the ledger and brings the limits). What is needed once a
// day is in the "..." of its head.
import { useState, type ReactNode } from 'react';
import { providerDisplayName } from '../../../shared/providers';
import type { LedgerStatus, ReportQuery, UsageReport } from '../../../shared/usageLedger';
import {
  formatDay, hasUsageFilter, historyNote, withUsageFilter,
  type UsageDim, type UsageFilterDim, type UsageFilterOption, type UsageFilterOptions, type UsageMetric,
} from '../../../shared/usageView';
import type { MessageKey } from '../../../shared/i18n';
import { Callout } from '../ui/Callout';
import { PageArt } from '../ui/PageArt';
import { PageFrame } from '../ui/PageFrame';
import { Problem } from '../ui/Problem';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Select } from '../ui/Select';
import { Skeleton } from '../ui/Skeleton';
import { uiLanguage, useUiText } from '../ui/text';
import type { MenuItem } from '../ui/types';
import { UsageAbout } from './UsageAbout';
import { UsageChart } from './UsageChart';
import { UsageSum } from './UsageSum';
import { UsageTables } from './UsageTables';
import './usage.css';

export interface UsagePageViewProps {
  /** What is left on the accounts, above everything else. */
  limits?: ReactNode;
  /** `null` while the first report loads. */
  report: UsageReport | null;
  /** The report is still the one of the choice before: its numbers are not shown, only their place is held. */
  isWaiting?: boolean;
  /** The report could not be read; the page then offers to try again. */
  onRetry?: () => void;
  status: LedgerStatus;
  query: ReportQuery;
  metric: UsageMetric;
  onQuery: (q: ReportQuery) => void;
  onMetric: (m: UsageMetric) => void;
  /** What the filters offer; a filter with nothing to choose is not shown. */
  filterOptions: UsageFilterOptions;
  /** The name of a provider (the user's name of a custom one); built-in names when absent. */
  providerName?: (id: string) => string;
  /** The name of a project, an agent or an account in the tables; `null` (or no function) shows its key. */
  rowLabel?: (dim: UsageDim, key: string) => string | null;
  /** Opens a price page in the browser. */
  onOpenSource?: (url: string) => void;
  /** Opens the choice of the plans. */
  onChoosePlan?: () => void;
}

const PERIODS: readonly { days: ReportQuery['days']; label: MessageKey }[] = [
  { days: 7, label: '7 dni' },
  { days: 30, label: '30 dni' },
  { days: 90, label: '90 dni' },
];

const builtinName = (id: string) => providerDisplayName(id, {});

/** One filter: every value first, then the ones with data. */
function UsageFilter({ dim, label, all, options, value, onChange }: { dim: UsageFilterDim; label: string; all: string; options: UsageFilterOption[]; value: string; onChange: (value: string) => void }) {
  if (options.length === 0) return null;
  return (
    <Select className="usage-filter" testId={`usage-filter-${dim}`} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{all}</option>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </Select>
  );
}

export function UsagePageView({ limits, report, isWaiting = false, onRetry, status, query, metric, onQuery, onMetric, filterOptions, providerName = builtinName, rowLabel, onOpenSource, onChoosePlan }: UsagePageViewProps) {
  const tr = useUiText();
  const [isData, setData] = useState(false);
  const [hasMore, setMore] = useState(false);
  const [isFiltering, setFiltering] = useState(false);
  const [isAbout, setAbout] = useState(false);
  const reading = historyNote(status);
  const historyFrom = status.historyFrom ?? report?.historyFrom;
  const isFiltered = hasUsageFilter(query);
  // Some agents (OpenCode, endpoints) report what a turn cost without its tokens.
  const isEmpty = report !== null && report.totals.tokens === 0 && report.totals.apiUsd === null;
  // Nothing was ever counted: no period and no filter would change that.
  const isNew = !onRetry && isEmpty && !historyFrom && !isFiltered;
  const canFilter = isFiltered || Object.values(filterOptions).some((options) => options.length > 0);
  const filter = (dim: UsageFilterDim) => (value: string) => onQuery(withUsageFilter(query, dim, value));

  const more: MenuItem[] = !report || isNew ? [] : [
    ...(isEmpty ? [] : [
      { id: 'metric', label: tr('Tokeny zamiast kosztu'), checked: metric === 'tokens', testId: 'usage-metric', onSelect: () => onMetric(metric === 'tokens' ? 'cost' : 'tokens') },
      { id: 'data', label: tr('Pokaż dane'), checked: isData, testId: 'usage-chart-toggle', onSelect: () => setData(!isData) },
      { id: 'more', label: tr('Więcej podziałów'), checked: hasMore, testId: 'usage-more-tabs', onSelect: () => setMore(!hasMore) },
    ]),
    // A filter that is on is never hidden, so there is nothing to turn off then.
    ...(canFilter && !isFiltered ? [{ id: 'filter', label: tr('Filtruj'), checked: isFiltering, testId: 'usage-filter', onSelect: () => setFiltering(!isFiltering) }] : []),
    // Off while its numbers are on their way: a press then would open it later, by itself.
    { id: 'about', label: tr('O tych kwotach'), testId: 'usage-about-open', disabled: isWaiting, onSelect: () => setAbout(true) },
  ];

  const body = () => {
    if (onRetry) return <Problem action={{ label: tr('Spróbuj ponownie'), testId: 'usage-retry', onClick: onRetry }}>{tr('Nie udało się wczytać tego widoku.')}</Problem>;
    if (!report) return <><Skeleton height={64} radius="lg" testId="usage-loading" /><div aria-hidden="true"><Skeleton height={300} radius="lg" /></div></>;
    if (isNew) {
      return (
        <div className="usage-none" data-testid="usage-page-empty">
          <PageArt name="usage" />
          <h2 id="usage-spent-title" className="usage-none-title">{tr('Tu zobaczysz, ile zużywają agenci')}</h2>
          <p className="usage-none-text">{tr('Liczymy rozmowy z tego komputera.')}</p>
        </div>
      );
    }
    if (isEmpty) return <p className="usage-none" data-testid="usage-page-empty">{tr('Brak danych o użyciu w tym okresie')}</p>;
    return <>
      <UsageSum report={report} metric={metric} onChoosePlan={onChoosePlan} onAbout={() => setAbout(true)} />
      <UsageChart report={report} metric={metric} providerName={providerName} isData={isData} />
      <UsageTables report={report} metric={metric} providerName={providerName} rowLabel={rowLabel} hasMore={hasMore} />
    </>;
  };

  return (
    <PageFrame title={tr('Użycie')} testId="usage-page" className="usage-page" more={more} moreTestId="usage-more"
      readOnly={status.readOnly ? tr('Dziennik użycia zapisała nowsza wersja unimux; pokazuję go bez zmian.') : null}>
      {limits}
      <section className="usage-part" aria-labelledby="usage-spent-title">
        {isNew ? null : (
          <div className="usage-part-head">
            <h2 id="usage-spent-title" className="usage-part-title">{tr('Zużycie')}</h2>
            <div title={historyFrom ? tr('Historia od {date}', { date: formatDay(historyFrom, uiLanguage()) }) : undefined} data-testid="usage-history">
              <SegmentedControl
                ariaLabel={tr('Okres')}
                testId="usage-period"
                value={String(query.days)}
                options={PERIODS.map((p) => ({ value: String(p.days), label: tr(p.label), testId: `usage-period-${p.days}` }))}
                onChange={(v) => { const period = PERIODS.find((p) => String(p.days) === v); if (period) onQuery({ ...query, days: period.days }); }}
              />
            </div>
          </div>
        )}
        {reading ? <Callout tone="info">{tr(reading.key, reading.params)}</Callout> : null}
        {(isFiltering || isFiltered) && canFilter ? (
          <div className="usage-filters">
            <UsageFilter dim="provider" label={tr('Dostawca')} all={tr('Wszyscy dostawcy')} options={filterOptions.providers} value={query.providers?.[0] ?? ''} onChange={filter('provider')} />
            <UsageFilter dim="project" label={tr('Projekt')} all={tr('Wszystkie projekty')} options={filterOptions.projects} value={query.projectId ?? ''} onChange={filter('project')} />
            <UsageFilter dim="agent" label={tr('Agent')} all={tr('Wszyscy agenci')} options={filterOptions.agents} value={query.agentRef ?? ''} onChange={filter('agent')} />
          </div>
        ) : null}
        <div className="usage-figures" data-testid="usage-figures" aria-busy={isWaiting || undefined} data-waiting={isWaiting ? '' : undefined}>
          {body()}
          {isWaiting ? <div className="usage-wait"><Skeleton height={64} width={220} radius="lg" testId="usage-waiting" /></div> : null}
        </div>
      </section>
      {isAbout && report ? <UsageAbout report={report} historyFrom={historyFrom} providerName={providerName} onOpenSource={onOpenSource} onClose={() => setAbout(false)} /> : null}
    </PageFrame>
  );
}
