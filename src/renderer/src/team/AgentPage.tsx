/** One agent: its open tasks, the messages with it and a field to write to it. */
import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import type { AgentMessage } from '../../../shared/automation';
import { stuckAgents, taskLists, threadMessages } from '../../../shared/teamPanel';
import { focusCell } from '../actions';
import { IconButton } from '../ui/IconButton';
import { MoreButton } from '../ui/MoreButton';
import { Textarea } from '../ui/Textarea';
import type { MenuItem } from '../ui/types';
import { clock, DeafAgent, Direction, DownAgent, Mark, Page } from './parts';
import { TaskRows } from './TaskList';
import { dropReplyDraft, setReplyDraft, useTeamStore } from './teamStore';
import type { Team } from './useTeam';

function Message({ team, message }: { team: Team; message: AgentMessage }) {
  const { tr, busy, paused } = team;
  const { id, text, readAt } = message;
  const items: MenuItem[] = [
    { id: 'copy', label: tr('Kopiuj treść'), onSelect: () => team.copy(`[Unimux message ${id}]\n${text}\nUse read_inbox with acknowledge:true to mark it read.`, 'Skopiowano. Wklej do wybranego agenta.') },
    ...(!readAt && message.delivery === 'pending' ? [{ id: 'deliver', label: tr('Wyślij ponownie'), disabled: busy || paused, onSelect: () => void team.run('deliver_message', { messageId: id }) }] : []),
    readAt
      ? { id: 'remove', label: tr('Usuń'), danger: true, disabled: busy, onSelect: () => void team.remove('message', [id]) }
      : { id: 'read', label: tr('Oznacz jako przeczytane'), disabled: busy, onSelect: () => void team.run('acknowledge_message', { messageId: id }) },
  ];
  return (
    <article className="team-msg" data-testid={`team-message-${id}`}>
      <header>
        <Direction team={team} from={message.fromCellId} to={message.toCellId} />
        <time className="team-age" title={new Date(message.createdAt).toLocaleString(team.language)}>{clock(message.createdAt, team.language)}</time>
        <MoreButton size="sm" items={items} label={`${tr('Więcej')}: ${clock(message.createdAt, team.language)}`} />
      </header>
      <p className="team-text">{text}</p>
    </article>
  );
}

function Reply({ team, cellId }: { team: Team; cellId: string }) {
  const { tr, busy, paused } = team;
  const text = useTeamStore((st) => st.replies[cellId] ?? '');
  const label = tr('Wiadomość do {name}', { name: team.name(cellId) });
  const canSend = !!text.trim() && !busy && !paused;
  const send = () => { if (canSend) void team.run('send_message', { toCellId: cellId, text: text.trim() }).then((ok) => { if (ok) dropReplyDraft(cellId, text); }); };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    send();
  };
  return (
    <form data-testid="team-reply" className="team-reply" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <Textarea testId="team-reply-text" className="team-reply-text" rows={1} autoGrow maxRows={6} aria-label={label} placeholder={label} readOnly={busy} maxLength={32000} value={text} onChange={(next) => setReplyDraft(cellId, next)} onKeyDown={onKeyDown} />
      <IconButton icon="send" testId="team-reply-send" label={tr('Wyślij wiadomość')} disabled={!canSend} onClick={send} />
    </form>
  );
}

export function AgentPage({ team, cellId, onBack, onOpenTask }: { team: Team; cellId: string; onBack(): void; onOpenTask(taskId: string): void }) {
  const { tr, tasks, messages } = team;
  const isHere = team.agentOf.has(cellId);
  const open = useMemo(() => taskLists(tasks.filter((t) => t.cellId === cellId)).open, [tasks, cellId]);
  const shown = useMemo(() => threadMessages(messages, cellId), [messages, cellId]);
  const down = stuckAgents(open, team.stuck);
  const read = shown.filter((message) => message.readAt).map((message) => message.id);
  const log = useRef<HTMLDivElement>(null);
  // To the newest message, by the box that scrolls alone: scrollIntoView would move every box around it.
  useEffect(() => { const box = log.current; if (box && shown.length > 0) box.scrollTop = box.scrollHeight; }, [cellId, shown.length]);
  return (
    <Page title={team.name(cellId)} media={<Mark team={team} cellId={cellId} size={16} />} testId="team-agent-page" onBack={onBack}
      actions={isHere && <IconButton icon="external" size="sm" testId="team-show-agent" label={tr('Pokaż agenta')} onClick={() => focusCell(cellId)} />}
      more={read.length > 0 ? [{ id: 'remove-read', label: tr('Usuń przeczytane'), testId: 'team-remove-read', danger: true, disabled: team.busy, onSelect: () => void team.remove('message', read) }] : undefined}>
      <div ref={log} className="team-scroll" data-testid="team-messages">
        {down.map((agent) => <DownAgent key={agent.cellId} team={team} agent={agent} isOwnPage />)}
        {down.length === 0 && team.needsRestart(cellId) && <DeafAgent team={team} cellId={cellId} />}
        {open.length > 0 && <TaskRows team={team} label={tr('Zadania')} tasks={open} isOfOne onOpen={onOpenTask} />}
        {shown.length > 0 && <div className="team-log" role="log" aria-label={tr('Wiadomości')}>{shown.map((message) => <Message key={message.id} team={team} message={message} />)}</div>}
      </div>
      {team.recipients.some((agent) => agent.cell.id === cellId) && <Reply key={cellId} team={team} cellId={cellId} />}
    </Page>
  );
}
