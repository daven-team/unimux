/** The state of a run or of one step of it: its mark, its word and, where it is told, the time. */
import { markOf, wordOf } from '../../../shared/stateMarks';
import { StatusMark } from '../components/StatusMark';
import { useI18n } from '../i18n';
import { shortTime, type RunLook } from './runText';

interface Props {
  look: RunLook;
  /** What the program calls it, for scripts and tests (`data-status`). */
  status: string;
  /** When the run began or was due; its place is before the word. */
  at?: number;
  testId?: string;
}

/** Nothing at rest without a word of its own: a word that says nothing is only noise. */
export function RunState({ look: { state, until, word: own }, status, at, testId }: Props) {
  const { tr, language } = useI18n();
  const word = own ? { key: own, params: undefined } : wordOf(state, { time: until !== undefined && until > Date.now() ? shortTime(until, language) : undefined });
  const mark = markOf(state, 'cell');
  const time = at === undefined ? '' : shortTime(at, language);
  return (
    <span className="automation-state" data-status={status} data-testid={testId}>
      {time && <span className="automation-state__time">{time}</span>}
      {mark && <StatusMark kind={mark} />}
      {word && <span>{tr(word.key, word.params)}</span>}
    </span>
  );
}
