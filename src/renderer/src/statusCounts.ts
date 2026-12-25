import { useMemo } from 'react';
import { NO_COUNTS, statusCountsKey, type GroupCounts } from '../../shared/statusCounts';
import { useStore } from './store';

/** Counts by tab id and projectCountsKey(project id); re-renders only when a count changes, not on every status flip. */
export function useStatusCounts(): (key: string) => GroupCounts {
  const key = useStore((st) => statusCountsKey(st.s.projects, st.ui.statuses, st.ui.waits));
  return useMemo(() => {
    const counts = JSON.parse(key) as Record<string, GroupCounts>;
    return (id: string) => counts[id] ?? NO_COUNTS;
  }, [key]);
}
