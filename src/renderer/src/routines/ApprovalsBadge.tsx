import { useI18n } from '../i18n';
import { Badge } from '../ui/Badge';
import { useWaitingRuns } from './approvals';

/** The count of the workflow runs that wait for a decision, on the tiles of the pages that show them; nothing at zero. */
export function ApprovalsBadge() {
  const { tr } = useI18n();
  const count = useWaitingRuns().length;
  if (!count) return null;
  return <Badge testId="rail-badge" className="rail-badge" role="img" aria-label={tr('Przepływy pracy czekające na zatwierdzenie: {n}', { n: count })}>{count > 99 ? '99+' : count}</Badge>;
}
