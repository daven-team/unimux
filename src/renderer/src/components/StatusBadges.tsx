import { useI18n } from '../i18n';
import type { MessageKey } from '../../../shared/i18n';
import { markOf as markOfState, wordOf, type AppState } from '../../../shared/stateMarks';
import { GROUP_STATES, markOf, type GroupCounts, type GroupMark } from '../../../shared/statusCounts';
import { StatusMark } from './StatusMark';

const STATES: Readonly<Record<NonNullable<GroupMark>, AppState>> = { needsYou: 'question', failed: 'failed', limit: 'limit', unread: 'done', working: 'working' };
const word = (state: NonNullable<GroupMark>, count: number): MessageKey => (state !== 'needsYou' ? wordOf(STATES[state])!.key : count === 1 ? 'Czeka na Ciebie' : 'Potrzebują Cię');

/**
 * The one mark of a tab, a project or a folder: its most important state. The tooltip names every state, with the number of its
 * cells when there are several: "Błąd: 1" would read as the number of an error. `isPlaceKept`: what stands beside it does not
 * move when the mark comes and goes.
 */
export function StatusBadges({ counts, isPlaceKept }: { counts: GroupCounts; isPlaceKept?: boolean }) {
  const { tr } = useI18n();
  const mark = markOf(counts);
  if (!mark) return isPlaceKept ? <span className="status-badges" aria-hidden="true" /> : null;
  const states = GROUP_STATES.filter((state) => counts[state] > 0).map((state) => {
    const [text, count] = [tr(word(state, counts[state])), counts[state]];
    return count === 1 ? text : tr('{state} (komórki: {count})', { state: text, count });
  });
  return (
    <span data-testid={`badge-${mark}`} className="status-badges">
      <StatusMark kind={markOfState(STATES[mark], 'cell')!} label={states.join(', ')} />
    </span>
  );
}
