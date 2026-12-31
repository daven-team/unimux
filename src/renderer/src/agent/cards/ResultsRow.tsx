/** What the threads ended with, a line for each: which one, the first words of its answer, and what can be done with it. */
import { useState } from 'react';
import type { ChatThread } from '../../../../shared/chat';
import { lineOf } from '../../../../shared/chatList';
import { limitTimeText } from '../../../../shared/limitReset';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { chatHost } from '../chatHost';
import { passOn } from '../passOn';
import { useThread } from '../threadIndex';
import { useThreadTitle } from '../threadMarks';

/** The last ones say it; the others wait behind one word. */
const SHOWN = 3;

function Result({ thread }: { thread: ChatThread }) {
  const { tr, language } = useI18n();
  const title = useThreadTitle()(thread);
  const line = lineOf(thread, { timeOf: (at) => limitTimeText(at, Date.now(), language) });
  const text = !line ? '' : 'key' in line ? tr(line.key, line.params) : line.text;
  const words = tr(thread.status === 'error' || thread.unseenFailure ? 'Wątek „{title}” nie skończył: {text}' : 'Wątek „{title}” skończył: {text}', { title, text });
  return (
    <div className="chat-result" data-testid={`chat-result-${thread.id}`}>
      <p className="chat-result__words">{words}</p>
      <Button variant="ghost" size="sm" testId={`chat-result-open-${thread.id}`} aria-label={`${tr('Otwórz')}: ${title}`} onClick={() => chatHost().openThread(thread.id)}>{tr('Otwórz')}</Button>
      {thread.lastMessage?.from === 'agent' && (
        <Button variant="ghost" size="sm" testId={`chat-result-pass-${thread.id}`} aria-label={`${tr('Przekaż dalej')}: ${title}`} onClick={() => void passOn(thread.id)}>{tr('Przekaż dalej')}</Button>
      )}
    </div>
  );
}

function ResultOf({ id }: { id: string }) {
  const thread = useThread(id);
  return thread ? <Result thread={thread} /> : null;
}

export function ResultsRow({ threads }: { threads: readonly string[] }) {
  const { tr } = useI18n();
  const [isWhole, setWhole] = useState(false);
  const shown = isWhole ? threads : threads.slice(-SHOWN);
  const hidden = threads.length - shown.length;
  return (
    <div className="chat-results" data-testid="chat-results">
      {hidden > 0 && <Button className="chat-helper" variant="ghost" inline testId="chat-results-more" onClick={() => setWhole(true)}>{tr('i jeszcze {count}', { count: hidden })}</Button>}
      {shown.map((id) => <ResultOf key={id} id={id} />)}
    </div>
  );
}
