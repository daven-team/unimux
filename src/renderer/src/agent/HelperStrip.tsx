/** The agents that work for a chat, over every level, in one line above the message field: what each does now, and the way to stop them. */
import { useMemo, useRef, useState } from 'react';
import { busyHelpers, isQueuedFor } from '../../../shared/helperTree';
import { errorText, useI18n } from '../i18n';
import { toast } from '../ui/Toast';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { IconButton } from '../ui/IconButton';
import { ItemButton } from '../ui/Item';
import { AgentAvatar, AgentAvatarRow } from './AgentAvatar';
import { moodOf, type AgentSummary } from './agentDirectory';
import { useAgentsOf } from './cards/HelpersRow';
import { chatHost } from './chatHost';
import { composerField } from './composerField';
import { useDoing } from './helpers';
import { getThread, listThreads, useThread, useThreadsValue } from './threadIndex';
import { StatusMark, useThreadTitle } from './threadMarks';
import './helperStrip.css';

type Row = [id: string, isQueued: boolean];

function useBusy(threadId: string): readonly Row[] {
  // Drawn again when somebody comes or goes, not with every count of their tokens.
  const told = useThreadsValue(() => JSON.stringify(busyHelpers(threadId, listThreads()).map((helper): Row => [helper.thread.id, isQueuedFor(helper)])));
  return useMemo(() => JSON.parse(told) as Row[], [told]);
}

/** `isTwice`: the same agent has another line, so the task tells them apart. */
function HelperLine({ id, isQueued, isTwice, agent, onStop }: { id: string; isQueued: boolean; isTwice: boolean; agent: AgentSummary; onStop: () => void }) {
  const { tr } = useI18n();
  const titleOf = useThreadTitle();
  const thread = useThread(id);
  const { status, word } = useDoing(thread);
  if (!thread) return null;
  const doing = isQueued ? tr('Czeka w kolejce') : thread.waitsForPlace ? tr('Czeka na wolne miejsce') : 'text' in word ? word.text : tr(word.key, word.params);
  const name = isTwice ? `${agent.name}: ${titleOf(thread)}` : agent.name;
  return (
    <li className="helper-strip__item">
      <ItemButton
        density="line" iconRight={null} media={<AgentAvatar agent={agent} mood={isQueued ? undefined : moodOf([thread], agent)} />} title={name} value={doing}
        meta={<StatusMark status={status} threads={[thread]} isSaid />} aria-label={`${tr('Otwórz')}: ${name}, ${doing}`} testId={`helper-strip-open-${id}`} onClick={() => chatHost().openThread(id)}
      />
      <IconButton icon="stop" size="sm" label={tr('Zatrzymaj: {name}', { name })} testId={`helper-strip-stop-${id}`} onClick={onStop} />
    </li>
  );
}

function Strip({ threadId, rows }: { threadId: string; rows: readonly Row[] }) {
  const { tr } = useI18n();
  const [isOpen, setOpen] = useState(false);
  const [isStopping, setStopping] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const threads = rows.flatMap(([id]) => getThread(id) ?? []);
  const agents = useAgentsOf(threads);
  const { toMain } = chatHost();
  const title = tr('Pracują dla tego czatu: {n}', { n: rows.length });

  async function stop(only?: string): Promise<void> {
    setStopping(true);
    try {
      await window.mc.chat.stopHelpers(threadId, only);
      // The row or the whole strip goes with the button that has the focus.
      if (document.activeElement === document.body || list.current?.contains(document.activeElement)) composerField()?.focus();
    } catch (e) {
      toast({ tone: 'danger', text: tr('Nie udało się zatrzymać agentów: {error}', { error: errorText(e instanceof Error ? e.message : String(e)) }) });
    } finally {
      setStopping(false);
    }
  }

  return (
    <section className={isOpen ? 'helper-strip is-open' : 'helper-strip'} aria-label={title} data-testid="helper-strip">
      <div className="helper-strip__head">
        <Button
          variant="ghost" size="sm" className="helper-strip__toggle" iconRight={isOpen ? 'chevron-down' : 'chevron-right'} testId="helper-strip-toggle"
          aria-expanded={toMain ? undefined : isOpen} onClick={() => (toMain ? toMain(threadId).onClick() : setOpen(!isOpen))}
        >
          {!isOpen && <AgentAvatarRow agents={agents.map((agent, i) => ({ ...agent, mood: moodOf([threads[i]], agent) }))} />}
          <span>{title}</span>
        </Button>
        {isOpen && <Button variant="ghost" size="sm" loading={isStopping} testId="helper-strip-stop-all" onClick={() => void stop()}>{tr('Zatrzymaj wszystkich')}</Button>}
      </div>
      {isOpen && (
        <Card padding="none" className="helper-strip__card">
          <ul ref={list} className="helper-strip__list">
            {rows.map(([id, isQueued], i) => agents[i] && <HelperLine key={id} id={id} isQueued={isQueued} isTwice={agents.filter((agent) => agent.agentRef === agents[i].agentRef).length > 1} agent={agents[i]} onStop={() => void stop(id)} />)}
          </ul>
        </Card>
      )}
    </section>
  );
}

export function HelperStrip({ threadId }: { threadId: string }) {
  const rows = useBusy(threadId);
  return rows.length > 0 ? <Strip key={threadId} threadId={threadId} rows={rows} /> : null;
}
