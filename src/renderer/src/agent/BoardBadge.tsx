import { useEffect } from 'react';
import { useI18n } from '../i18n';
import { Badge } from '../ui/Badge';
import { useBoardFeed } from './boardFeed';
import { boardSections } from './boardSections';
import { initThreadIndex } from './threadIndex';

/** The count of the first section of the threads board, on the tile of its page; nothing at zero. */
export function BoardBadge() {
  const { tr } = useI18n();
  const { threads, cells, runs } = useBoardFeed();
  // The page says when they cannot be read.
  useEffect(() => { initThreadIndex().catch(() => undefined); }, []);
  const count = boardSections({ threads, cells, runs, now: Date.now() }).needsYou.length;
  if (!count) return null;
  return <Badge testId="rail-badge" className="rail-badge" role="img" aria-label={`${tr('Potrzebuje Ciebie')}: ${count}`}>{count > 99 ? '99+' : count}</Badge>;
}
