import { useI18n } from '../i18n';
import type { MessageKey } from '../../../shared/i18n';
import { markOf as markOfState, wordOf, type AppState } from '../../../shared/stateMarks';
import { GROUP_STATES, markOf, type GroupCounts, type GroupMark } from '../../../shared/statusCounts';
import { StatusMark } from './StatusMark';

const STATES: Readonly<Record<NonNullable<GroupMark>, AppState>> = { needsYou: 'question', failed: 'failed', limit: 'limit', unread: 'done', working: 'working' };
const word = (state: NonNullable<GroupMark>): MessageKey => (state === 'needsYou' ? 'Potrzebują Cię' : wordOf(STATES[state])!.key);

/** The one mark of a tab, a project or a folder: its most important state. How many cells are in each state is in the tooltip. */
export function StatusBadges({ counts }: { counts: GroupCounts }) {
  const { tr } = useI18n();
  const mark = markOf(counts);
  if (!mark) return null;
  const numbers = GROUP_STATES.filter((state) => counts[state] > 0).map((state) => tr('{state}: {count}', { state: tr(word(state)), count: counts[state] }));
  return (
    <span data-testid={`badge-${mark}`} className="status-badges">
      <StatusMark kind={markOfState(STATES[mark], 'cell')!} label={numbers.join(', ')} />
    </span>
  );
}
