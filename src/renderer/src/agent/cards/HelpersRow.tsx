/** The agents a turn started, in one row: who they are and what each of them does now. A click opens its chat. */
import { Fragment, useState } from 'react';
import type { ChatThread } from '../../../../shared/chat';
import { useI18n } from '../../i18n';
import { useStore } from '../../store';
import { Button } from '../../ui/Button';
import { AgentAvatarRow } from '../AgentAvatar';
import { agentStatus, moodOf, unlistedAgent, useDirectory, type AgentStatus, type AgentSummary } from '../agentDirectory';
import { openThread } from '../agentUi';
import { useDoing } from '../helpers';
import { getThread, useThread, useThreadsValue } from '../threadIndex';
import { StatusMark } from '../threadMarks';

/** The others wait behind one word. */
const SHOWN = 3;

const FIRST: readonly AgentStatus[] = ['needsYou', 'working'];

/** Of many, first those that wait for the user, then those at work; a few keep their places. */
function ordered(threads: readonly ChatThread[]): readonly ChatThread[] {
  if (threads.length <= SHOWN) return threads;
  const rank = (thread: ChatThread): number => (FIRST.indexOf(agentStatus([thread])) + FIRST.length + 1) % (FIRST.length + 1);
  return [...threads].sort((a, b) => rank(a) - rank(b));
}

/** The agents of `threads`, in their order. */
function useAgentsOf(threads: readonly ChatThread[]): readonly AgentSummary[] {
  const { all } = useDirectory();
  const settings = useStore((st) => st.s.settings);
  const activeProjectId = useStore((st) => st.s.activeProjectId);
  return threads.map(({ agentRef, provider }) => all.find((a) => a.agentRef === agentRef) ?? unlistedAgent(agentRef, provider, settings, activeProjectId));
}

function Helper({ id, name }: { id: string; name: string }) {
  const { tr } = useI18n();
  const thread = useThread(id);
  const { status, word } = useDoing(thread);
  if (!thread) return null;
  return (
    <Button className="chat-helper" variant="ghost" size="md" testId={`chat-helper-${id}`} onClick={() => openThread(id)}>
      <span className="chat-helper__name">{name}:</span>
      <span className="chat-helper__doing">{'text' in word ? word.text : tr(word.key, word.params)}</span>
      <StatusMark status={status} threads={[thread]} isSaid />
    </Button>
  );
}

export function HelpersRow({ threads: ids }: { threads: readonly string[] }) {
  const { tr } = useI18n();
  const [isWhole, setWhole] = useState(false);
  // Drawn again when the state of one changes, not with every count of its tokens.
  useThreadsValue(() => ids.map((id) => { const thread = getThread(id); return thread ? `${agentStatus([thread])}${thread.unread > 0}` : ''; }).join());
  const threads = ordered(ids.flatMap((id) => getThread(id) ?? []));
  const agents = useAgentsOf(threads);
  if (threads.length === 0) return null;
  const shown = isWhole ? threads.length : SHOWN;
  const hidden = threads.length - shown;
  return (
    <div className="chat-helpers" data-testid="chat-helpers">
      <AgentAvatarRow agents={agents.slice(0, shown).map((agent, i) => ({ ...agent, mood: moodOf([threads[i]], agent) }))} />
      <div className="chat-helpers__list">
        {threads.slice(0, shown).map(({ id }, i) => (
          <Fragment key={id}>
            {i > 0 && <span className="chat-helpers__dot" aria-hidden="true">·</span>}
            <Helper id={id} name={agents[i].name} />
          </Fragment>
        ))}
        {hidden > 0 && <Button className="chat-helper" variant="ghost" size="md" testId="chat-helpers-more" onClick={() => setWhole(true)}>{tr('i jeszcze {count}', { count: hidden })}</Button>}
      </div>
    </div>
  );
}
