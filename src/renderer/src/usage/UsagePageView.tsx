// The Usage page as a pure view: a report, the ledger's status and the choices come in as props, every change goes out
// through a callback. No bridge and no store here (UsagePage reads the ledger).
import { providerDisplayName } from '../../../shared/providers';
import type { LedgerStatus, ReportQuery, UsageReport } from '../../../shared/usageLedger';
import {
  formatDay, usageBanners, withUsageFilter,
  type UsageDim, type UsageFilterDim, type UsageFilterOption, type UsageFilterOptions, type UsageMetric,
} from '../../../shared/usageView';
import type { MessageKey } from '../../../shared/i18n';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
import { EmptyState } from '../ui/EmptyState';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Select } from '../ui/Select';
import { Skeleton } from '../ui/Skeleton';
import { uiLanguage, useUiText } from '../ui/text';
import { modelNameOf } from '../models/modelNames';
import { UsageAbout } from './UsageAbout';
import { UsageChart } from './UsageChart';
import { UsageHero } from './UsageHero';
import { UsageTables } from './UsageTables';
import './usage.css';

export interface UsagePageViewProps {
  /** `null` while the first report loads. */
  report: UsageReport | null;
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

export function UsagePageView({ report, status, query, metric, onQuery, onMetric, filterOptions, providerName = builtinName, rowLabel, onOpenSource, onChoosePlan }: UsagePageViewProps) {
  const tr = useUiText();
  const lang = uiLanguage();
  const banners = report ? usageBanners(report, status, providerName, modelNameOf) : [];
  const history = banners.find((b) => b.key === 'Historia od {date}');
  const filter = (dim: UsageFilterDim) => (value: string) => onQuery(withUsageFilter(query, dim, value));
  // Some agents (OpenCode, endpoints) report what a turn cost without its tokens.
  const empty = report !== null && report.totals.tokens === 0 && report.totals.apiUsd === null;
  return (
    <div className="usage-page" data-testid="usage-page">
      <header className="usage-page-head">
        <div className="usage-heading">
          <h1 className="usage-page-title">{tr('Użycie')}</h1>
          {history ? <div className="usage-since" data-testid="usage-history">{tr(history.key, { date: formatDay(history.params.date, lang) })}</div> : null}
        </div>
        <div className="usage-controls">
          <SegmentedControl
            ariaLabel={tr('Okres')}
            testId="usage-period"
            value={String(query.days)}
            options={PERIODS.map((p) => ({ value: String(p.days), label: tr(p.label), testId: `usage-period-${p.days}` }))}
            onChange={(v) => { const period = PERIODS.find((p) => String(p.days) === v); if (period) onQuery({ ...query, days: period.days }); }}
          />
          <SegmentedControl<UsageMetric>
            ariaLabel={`${tr('Koszt')} / ${tr('Tokeny')}`}
            testId="usage-metric"
            value={metric}
            options={[{ value: 'cost', label: tr('Koszt'), testId: 'usage-metric-cost' }, { value: 'tokens', label: tr('Tokeny'), testId: 'usage-metric-tokens' }]}
            onChange={onMetric}
          />
          <UsageFilter dim="provider" label={tr('Dostawca')} all={tr('Wszyscy dostawcy')} options={filterOptions.providers} value={query.providers?.[0] ?? ''} onChange={filter('provider')} />
          <UsageFilter dim="project" label={tr('Projekt')} all={tr('Wszystkie projekty')} options={filterOptions.projects} value={query.projectId ?? ''} onChange={filter('project')} />
          <UsageFilter dim="agent" label={tr('Agent')} all={tr('Wszyscy agenci')} options={filterOptions.agents} value={query.agentRef ?? ''} onChange={filter('agent')} />
        </div>
      </header>
      {banners.filter((b) => b !== history).map((b) => <Callout key={b.key} tone={b.tone} actions={b.canChoosePlan && onChoosePlan ? <Button size="sm" onClick={onChoosePlan}>{tr('Wybierz plan')}</Button> : undefined}>{tr(b.key, b.params)}</Callout>)}
      {report === null ? <Skeleton height={84} radius="lg" testId="usage-loading" /> : null}
      {empty ? <EmptyState icon="usage" title={tr('Brak danych o użyciu w tym okresie')} description={tr('Dane pochodzą z rozmów agentów na tym komputerze.')} testId="usage-page-empty" /> : null}
      {report !== null && !empty ? (
        <>
          <UsageHero report={report} />
          <div className="usage-breakdown">
            <UsageChart report={report} metric={metric} providerName={providerName} />
            <UsageTables report={report} metric={metric} providerName={providerName} rowLabel={rowLabel} />
          </div>
          <UsageAbout verifiedAt={report.pricesVerifiedAt} onOpenSource={onOpenSource} />
        </>
      ) : null}
    </div>
  );
}
