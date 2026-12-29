import { useI18n } from '../i18n';
import { Badge } from '../ui/Badge';
import { useNeeds } from './needsFeed';

/** How many chats, cells and runs need the user, on the tile of the first panel of either mode; nothing at zero. */
export function NeedsBadge() {
  const { tr } = useI18n();
  const { count } = useNeeds();
  if (!count) return null;
  return <Badge solid tone="accent" testId="rail-badge" className="rail-badge" role="img" aria-label={`${tr('Potrzebują Cię')}: ${count}`}>{count > 99 ? '99+' : count}</Badge>;
}
