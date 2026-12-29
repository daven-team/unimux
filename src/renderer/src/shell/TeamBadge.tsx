import { openTaskCount } from '../../../shared/teamPanel';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Badge } from '../ui/Badge';

/** The open tasks of the project, on the icon that shows them; nothing at zero. */
export function TeamBadge() {
  const { tr } = useI18n();
  const count = useStore((st) => openTaskCount(st.s.automation.tasks, st.s.activeProjectId));
  if (!count) return null;
  return <Badge solid testId="team-count" className="tool-strip__count" role="img" aria-label={tr('Otwarte zadania: {n}', { n: count })}>{count > 99 ? '99+' : count}</Badge>;
}
