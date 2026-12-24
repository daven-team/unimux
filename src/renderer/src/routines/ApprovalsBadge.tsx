import { useI18n } from '../i18n';
import { Badge } from '../ui/Badge';
import { useWaitingRuns } from './approvals';

/** The count on the Workflows tile: the runs that wait for a decision; nothing at zero. */
export function ApprovalsBadge() {
  const { tr } = useI18n();
  const count = useWaitingRuns().length;
  if (!count) return null;
  return <Badge testId="rail-badge" className="rail-badge" aria-label={tr('Czeka na Ciebie: {n}', { n: count })}>{count > 99 ? '99+' : count}</Badge>;
}
