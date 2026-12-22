// "1,84 $" next to the context meter of a cell and at each agent of the team panel: what the conversation has cost so far,
// explained in the tooltip. Hidden while the cost is not known (never a made-up zero).
import { providerDisplayName } from '../../../shared/providers';
import type { Cell } from '../../../shared/types';
import { cellCostTitle, formatUsd } from '../../../shared/usageView';
import { useFeature } from '../features';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Badge } from '../ui/Badge';
import { useSessionCost } from './costStore';
import './cellCost.css';

/** `compact`: a Badge at the end of an agent's row (the team panel) instead of a detail of the cell header. */
export function CellCost({ cell, compact }: { cell: Cell; compact?: boolean }) {
  const { tr, language } = useI18n();
  const on = useFeature('usageLedger');
  const cost = useSessionCost(on ? cell.session?.id : undefined);
  const provider = useStore((st) => (cell.session ? providerDisplayName(cell.session.cli, st.s.settings) : ''));
  const usd = cost ? formatUsd(cost.usd, language) : null;
  if (!cost || usd === null) return null;
  const props = { title: cellCostTitle(cost, tr, language, provider), children: usd };
  return compact
    ? <Badge {...props} testId={`cell-cost-${cell.id}`} className="usage-cell-cost" />
    : <span {...props} data-testid={`cell-cost-${cell.id}`} className="cell-meta-item usage-cell-cost" />;
}
