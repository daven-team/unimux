// What the cells of a grid or a project say together: one mark, the most important state, and how many cells are in each. The
// waits come from `ui.waits` (waiting.ts), so a cell that asks counts as one that needs you and what was read counts no more.
import type { AppState } from './stateMarks';
import type { CellStatus } from './status';
import { stateOfWait, type WaitMark } from './waiting';

interface TabLike { id: string; cells: ReadonlyArray<{ id: string }> }
interface ProjectLike { id: string; tabs: ReadonlyArray<TabLike> }

/** The most important first. */
export const GROUP_STATES = ['needsYou', 'failed', 'limit', 'unread', 'working'] as const;
type GroupState = (typeof GROUP_STATES)[number];
export type GroupMark = GroupState | null;
export type GroupCounts = Readonly<Record<GroupState, number>>;

export const NO_COUNTS: GroupCounts = Object.freeze({ needsYou: 0, failed: 0, limit: 0, unread: 0, working: 0 });

const GROUP_OF: Readonly<Record<AppState, GroupMark>> = {
  question: 'needsYou', permission: 'needsYou', missed: 'needsYou', cutOff: 'needsYou',
  failed: 'failed', limit: 'limit', done: 'unread', working: 'working', rest: null,
};

/** The one mark of a grid, a project or a folder; null when no cell has anything to say. */
export const markOf = (counts: GroupCounts): GroupMark => GROUP_STATES.find((state) => counts[state] > 0) ?? null;

export function sumCounts(list: Iterable<GroupCounts>): GroupCounts {
  const sum = { ...NO_COUNTS };
  for (const counts of list) for (const state of GROUP_STATES) sum[state] += counts[state];
  return sum;
}

/** Key of the project entries in the result of statusCountsOf (tab ids are used as they are). */
export const projectCountsKey = (projectId: string): string => `project:${projectId}`;

/** Counts per tab id and per project (projectCountsKey); groups without a mark are left out. */
export function statusCountsOf(
  projects: ReadonlyArray<ProjectLike>, statuses: Readonly<Record<string, CellStatus>>, waits: Readonly<Record<string, WaitMark>>,
): Record<string, GroupCounts> {
  const out: Record<string, GroupCounts> = {};
  for (const p of projects) {
    const tabs = p.tabs.map((t) => {
      const counts = { ...NO_COUNTS };
      for (const { id } of t.cells) {
        const state = GROUP_OF[statuses[id] === 'working' ? 'working' : stateOfWait(waits[id])];
        if (state) counts[state]++;
      }
      if (markOf(counts)) out[t.id] = counts;
      return counts;
    });
    const all = sumCounts(tabs);
    if (markOf(all)) out[projectCountsKey(p.id)] = all;
  }
  return out;
}

/** statusCountsOf as a string: equal strings mean equal marks and numbers everywhere, so nothing is drawn again. */
export const statusCountsKey = (...args: Parameters<typeof statusCountsOf>): string => JSON.stringify(statusCountsOf(...args));
