// Where the usage went: one table per dimension (model, provider, project, agent, account, role, day) behind tabs.
import { useState } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import type { UsageReport } from '../../../shared/usageLedger';
import { formatDay, NONE, tableRows, USAGE_DIMS, usageShares, type UsageDim, type UsageMetric } from '../../../shared/usageView';
import { ProviderIcon } from '../components/ProviderIcons';
import { modelNameOf } from '../models/modelNames';
import { Card } from '../ui/Card';
import { Meter } from '../ui/Meter';
import { Tabs } from '../ui/Tabs';
import { uiLanguage, useUiText } from '../ui/text';

export interface UsageTablesProps {
  report: UsageReport;
  metric: UsageMetric;
  providerName: (id: string) => string;
  /** The name of a project, an agent or an account; `null` (or no function) shows its key. */
  rowLabel?: (dim: UsageDim, key: string) => string | null;
}

const DIM_LABELS: Record<UsageDim, MessageKey> = { model: 'Model', provider: 'Dostawca', project: 'Projekt', agent: 'Agent', account: 'Konto', role: 'Rola', day: 'Dzień' };
const NONE_LABELS: Partial<Record<UsageDim, MessageKey>> = { project: 'Bez projektu', agent: 'Bez agenta', role: 'Bez roli' };
const ROLE_LABELS: Readonly<Record<string, MessageKey>> = { coordinator: 'Prowadzi', worker: 'Wykonuje zadania' };

function UsageTable({ report, metric, dim, title, providerName, rowLabel }: UsageTablesProps & { dim: UsageDim; title: string }) {
  const tr = useUiText();
  const lang = uiLanguage();
  const label = (d: UsageDim, key: string): string => {
    const none = key === NONE ? NONE_LABELS[d] : undefined;
    if (none) return tr(none);
    if (d === 'day') return formatDay(key, lang, 'medium');
    if (d === 'provider') return providerName(key);
    if (d === 'role' && ROLE_LABELS[key]) return tr(ROLE_LABELS[key]);
    return rowLabel?.(d, key) ?? (d === 'model' ? modelNameOf(key) : key);
  };
  const rows = tableRows(report, dim, metric, label, lang);
  // Two versions of a model may have one name: then their ids tell them apart.
  const isTwice = (name: string): boolean => dim === 'model' && rows.filter((row) => row.label === name).length > 1;
  const shares = usageShares(report, dim, metric);
  // The report has no cache rate per day, so that table has no such column.
  const cache = dim !== 'day';
  const unknown = <span className="usage-unknown">{tr('nieznane')}</span>;
  if (rows.length === 0) return <p className="usage-remark">{tr('Brak danych o użyciu w tym okresie')}</p>;
  return (
    <table className="usage-grid">
      <thead>
        <tr>
          <th scope="col">{title}</th>
          <th scope="col">{tr('Koszt')}</th>
          <th scope="col">{tr('Udział')}</th>
          <th scope="col">{tr('Tokeny')}</th>
          {cache ? <th scope="col">{tr('Cache')}</th> : null}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const share = shares.get(row.key) ?? null;
          return (
            <tr key={row.key}>
              <th scope="row">
                <span className="usage-row-name" title={dim === 'model' ? row.key : undefined}>
                  {dim === 'provider' ? <ProviderIcon provider={row.key} size={16} /> : null}
                  <span>{row.label}</span>
                  {isTwice(row.label) && row.label !== row.key ? <span className="usage-unknown">{row.key}</span> : null}
                </span>
              </th>
              <td>{row.cost ?? unknown}</td>
              <td>
                {share === null ? unknown : (
                  <span className="usage-share">
                    <span className="usage-share-bar" aria-hidden="true"><Meter value={share * 100} size="sm" provider={dim === 'provider' ? row.key : undefined} /></span>
                    <span className="usage-share-text">{row.share}</span>
                  </span>
                )}
              </td>
              <td>{row.tokens}</td>
              {cache ? <td>{row.cache ?? unknown}</td> : null}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function UsageTables(props: UsageTablesProps) {
  const tr = useUiText();
  const [dim, setDim] = useState<UsageDim>('model');
  const title = (d: UsageDim) => tr(d === 'day' && props.report.bucket === 'week' ? 'Tydzień' : DIM_LABELS[d]);
  return (
    <Card padding="none" testId="usage-tables">
      <Tabs
        className="usage-breakdown-tabs"
        ariaLabel={tr('Użycie według')}
        value={dim}
        tabs={USAGE_DIMS.map((d) => ({ id: d, label: title(d), testId: `usage-tab-${d}` }))}
        onChange={(id) => { const next = USAGE_DIMS.find((d) => d === id); if (next) setDim(next); }}
      />
      {USAGE_DIMS.map((d) => (
        <div key={d} className="usage-scroll" role="tabpanel" aria-label={title(d)} tabIndex={0} hidden={d !== dim} data-testid={`usage-table-${d}`}>
          {d === dim ? (
            <>
              {/* The transcripts do not say whose account wrote them. */}
              {d === 'account' ? <p className="usage-remark">{tr('Tylko dane na żywo')}</p> : null}
              <UsageTable {...props} dim={d} title={title(d)} />
            </>
          ) : null}
        </div>
      ))}
    </Card>
  );
}
