/** The conductor channels: their list under the agents, and the head of the lead's chat with the members, who works on what and their answers. */
import { useEffect, useLayoutEffect, useRef, useState, type JSX, type RefObject } from 'react';
import type { AgentTask } from '../../../shared/automation';
import { agentRefSlug } from '../../../shared/catalog';
import type { ChatThread } from '../../../shared/chat';
import { taskReason, type ConductorChannel, type ConductorRequestView } from '../../../shared/conductor';
import type { MessageKey } from '../../../shared/i18n';
import { openPrerequisites, TASK_LABELS, TASK_TONES } from '../../../shared/teamPanel';
import { AgentAvatar } from '../agent/AgentAvatar';
import { agentStatus, moodOf, nameOfAgent, useAgentDirectory, useIsListComplete, type AgentStatus } from '../agent/agentDirectory';
import { openThread, useAgentUi } from '../agent/agentUi';
import { StatusMark } from '../agent/threadMarks';
import { useI18n } from '../i18n';
import { toast, useStore } from '../store';
import { Badge, Button, Card, Checkbox, IconButton, Input, Item, openMenu, PanelHeader, PanelList, Popover, useConfirm, type Tone } from '../ui';
import { ChannelDialog } from './ChannelDialog';
import {
  openChannel, removeChannel, replyToMember, requestMembers, reroute, routingLine, stopTask, useChannel, useChannels, useChannelThreads, useMemberAgent, useMemberName, useRequests,
} from './conductorStore';
import './routines.css';

// ---- the list ----

function ChannelRow({ channel, onEdit }: { channel: ConductorChannel; onEdit: () => void }) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const threads = useChannelThreads(channel);
  const isShown = useAgentUi((ui) => threads.some((t) => t.id === ui.visibleThreadId));
  const agents = useAgentDirectory();
  const isComplete = useIsListComplete();
  const { leadAgentRef } = channel;
  const lost = isComplete ? [...new Set([leadAgentRef, ...channel.memberAgentRefs])].filter((ref) => !agents.some((a) => a.agentRef === ref && !a.broken)) : [];
  const lostNames = lost.length > 0 ? tr('Niedostępni agenci: {names}', { names: lost.map(nameOfAgent).join(', ') }) : undefined;

  function open(): void {
    // Nobody can start its chat: the user picks another lead.
    if (lost.includes(leadAgentRef) && !threads.some((t) => t.agentRef === leadAgentRef)) {
      toast(tr('Prowadzący tego kanału jest niedostępny. Wybierz innego.'));
      onEdit();
    } else void openChannel(channel);
  }

  async function remove(): Promise<void> {
    const isSure = await confirm({
      title: tr('Usuń kanał'),
      message: tr('Wątki kanału „{name}” trafią do archiwum.', { name: channel.name }),
      confirmLabel: tr('Usuń'),
      tone: 'danger',
    });
    if (isSure) await removeChannel(channel);
  }

  return (
    <Item
      testId={`channel-item-${channel.id}`}
      title={<span title={channel.name}>{channel.name}</span>}
      description={lostNames && <span title={lostNames}>{lostNames}</span>}
      meta={<StatusMark status={agentStatus(threads)} />}
      selected={isShown}
      onClick={open}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, [
          { id: 'edit', label: tr('Edytuj kanał'), icon: 'edit', testId: 'channel-menu-edit', onSelect: onEdit },
          { id: 'remove', label: tr('Usuń kanał'), icon: 'trash', danger: true, testId: 'channel-menu-remove', onSelect: () => void remove() },
        ]);
      }}
    />
  );
}

export function ConductorChannelsSection({ projectId }: { projectId: string }): JSX.Element {
  const { tr } = useI18n();
  const channels = useChannels(projectId);
  const [dialog, setDialog] = useState<{ channel?: ConductorChannel } | null>(null);
  return (
    <section className="conductor-channels" data-testid="conductor-channels">
      <PanelHeader
        title={tr('Dyrygent')}
        actions={<Button variant="ghost" size="sm" testId="conductor-new" onClick={() => setDialog({})}>{tr('+ Nowy kanał')}</Button>}
      />
      {channels.length > 0 && (
        <PanelList ariaLabel={tr('Dyrygent')} className="conductor-channels__list">
          {channels.map((channel) => <ChannelRow key={channel.id} channel={channel} onEdit={() => setDialog({ channel })} />)}
        </PanelList>
      )}
      {dialog && <ChannelDialog projectId={projectId} channel={dialog.channel} onClose={() => setDialog(null)} />}
    </section>
  );
}

// ---- the head of the chat ----

/** In the colours of the marks in the list of agents. */
const STATUS: Record<AgentStatus, { label: MessageKey; tone: Tone }> = {
  needsYou: { label: 'Potrzebuje Ciebie', tone: 'accent' },
  working: { label: 'Pracuje', tone: 'warning' },
  error: { label: 'Błąd', tone: 'danger' },
  cutOff: { label: 'Przerwane', tone: 'accent' },
  limit: { label: 'Osiągnięto limit użycia', tone: 'neutral' },
  idle: { label: 'Gotowy', tone: 'neutral' },
};

function MemberBadge({ member, name, thread }: { member: string; name: string; thread: ChatThread | undefined }) {
  const { tr } = useI18n();
  const agent = useMemberAgent(member);
  const { label, tone } = STATUS[agentStatus(thread ? [thread] : [])];
  const about = `${name}: ${tr(label)}`;
  return (
    <span className="conductor-member">
      {agent && <AgentAvatar agent={agent} mood={moodOf(thread ? [thread] : [], agent)} size="xs" />}
      <Badge dot tone={tone} role="img" aria-label={about} title={about}>{name}</Badge>
    </span>
  );
}

/** Sends the request to other members than the text or the lead chose. */
function ReroutePopover({ channel, request, anchor, onClose }: { channel: ConductorChannel; request: ConductorRequestView; anchor: HTMLElement; onClose: () => void }) {
  const { tr } = useI18n();
  const nameOf = useMemberName();
  const [members, setMembers] = useState(() => channel.memberAgentRefs.filter((ref) => request.routedTo.includes(ref)));
  const [isSending, setSending] = useState(false);
  const first = useRef<HTMLButtonElement>(null);
  // A frame later: the popover is hidden while it measures its first place, and a hidden box takes no focus.
  useEffect(() => {
    const frame = requestAnimationFrame(() => first.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  function close(): void {
    anchor.focus();
    onClose();
  }

  async function send(): Promise<void> {
    setSending(true);
    if (await reroute(channel.id, request.id, members)) close();
    else setSending(false);
  }

  return (
    <Popover open anchor={anchor} onClose={close} placement="bottom-end" ariaLabel={tr('Popraw')} testId="conductor-reroute" className="conductor-reroute">
      {channel.memberAgentRefs.map((ref, i) => (
        <Checkbox
          key={ref}
          ref={i === 0 ? first : undefined}
          testId={`conductor-pick-${agentRefSlug(ref)}`}
          label={nameOf(ref)}
          checked={members.includes(ref)}
          onChange={(checked) => setMembers(channel.memberAgentRefs.filter((m) => (m === ref ? checked : members.includes(m))))}
        />
      ))}
      <p className="conductor-reroute__note">{tr('Kto już zaczął, pracuje dalej.')}</p>
      <Button variant="primary" size="sm" testId="conductor-reroute-send" loading={isSending} disabled={members.length === 0} onClick={() => void send()}>
        {tr('Wyślij do wybranych')}
      </Button>
    </Popover>
  );
}

function ReplyField({ slug, name, onSend }: { slug: string; name: string; onSend: (text: string) => Promise<boolean> }) {
  const { tr } = useI18n();
  const [text, setText] = useState('');
  const [isSending, setSending] = useState(false);
  const label = tr('Odpowiedź dla: {name}', { name });
  const canSend = text.trim() !== '' && !isSending;

  async function send(): Promise<void> {
    if (!canSend) return;
    setSending(true);
    // A message that did not go stays in the field.
    if (await onSend(text.trim())) setText('');
    setSending(false);
  }

  return (
    <div className="conductor-reply">
      <Input
        size="sm"
        value={text}
        onChange={setText}
        readOnly={isSending}
        placeholder={label}
        aria-label={label}
        testId={`conductor-reply-${slug}`}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void send(); }}
      />
      <IconButton icon="send" size="sm" label={tr('Wyślij wiadomość')} disabled={!canSend} testId={`conductor-reply-send-${slug}`} onClick={() => void send()} />
    </div>
  );
}

interface RequestProps {
  channel: ConductorChannel;
  request: ConductorRequestView;
  lead: ChatThread;
  threadOf: (ref: string) => ChatThread | undefined;
}

const STARTING: { label: MessageKey; tone: Tone } = { label: 'Uruchamianie', tone: 'warning' };

/** `isNext`: of the tasks its member has not begun, this one comes first. */
function MemberWork({ member, task, isNext, channel, request, lead, threadOf }: RequestProps & { member: string; task: AgentTask | undefined; isNext: boolean }) {
  const { tr } = useI18n();
  const name = useMemberName()(member);
  const agent = useMemberAgent(member);
  const slug = agentRefSlug(member);
  const thread = threadOf(member);
  // The backend notes when the turn of a task begins; every other task of the member waits, whatever its thread does.
  const status = request.queued.includes(member) ? 'queued' : task?.status;
  const waitsForUser = status === 'in_progress' && thread !== undefined && agentStatus([thread]) === 'needsYou';
  // Git may still make its folder, or its session starts.
  const isStarting = status === 'queued' && isNext && (thread?.status === 'starting' || thread?.status === 'resuming');
  const badge = waitsForUser ? STATUS.needsYou : isStarting ? STARTING : status && { label: TASK_LABELS[status], tone: TASK_TONES[status] };
  const canStop = thread !== undefined && (isStarting || (status === 'in_progress' && ['working', 'needsYou'].includes(agentStatus([thread]))));
  const reason = task?.blockedReason ?? task?.cancelReason;
  const outcome = task?.result?.summary ?? (reason && taskReason(reason, tr));
  const nameButton = useRef<HTMLButtonElement>(null);
  const isStopFocused = useRef(false);
  // The Stop button goes with the task and would take the focus with it. Its going tells no blur.
  useEffect(() => {
    if (canStop || !isStopFocused.current) return;
    isStopFocused.current = false;
    if (document.activeElement === document.body) nameButton.current?.focus();
  }, [canStop]);
  return (
    <li className="conductor-work">
      <div className="conductor-work__head">
        <span className="conductor-member">
          {agent && <AgentAvatar agent={agent} mood={moodOf(thread ? [thread] : [], agent)} />}
          {thread
            ? <Button ref={nameButton} variant="ghost" size="sm" testId={`conductor-member-${slug}`} onClick={() => openThread(thread.id)}>{name}</Button>
            : <span className="conductor-work__name">{name}</span>}
        </span>
        <span className="conductor-work__state">
          {badge && <Badge dot tone={badge.tone} testId={`conductor-task-${slug}`}>{tr(badge.label)}</Badge>}
          {canStop && (
            <IconButton
              icon="stop"
              size="sm"
              label={tr('Zatrzymaj: {name}', { name })}
              testId={`conductor-stop-${slug}`}
              onFocus={() => { isStopFocused.current = true; }}
              onBlur={() => { isStopFocused.current = false; }}
              onClick={() => void stopTask(channel.id, request.id, member)}
            />
          )}
        </span>
      </div>
      {status !== 'queued' && outcome && <p className="conductor-work__outcome">{outcome}</p>}
      {channel.memberAgentRefs.includes(member) && (
        <ReplyField slug={slug} name={name} onSend={(text) => replyToMember(channel, lead, { ref: member, thread }, text)} />
      )}
    </li>
  );
}

/** `heir` gets the focus when the card goes with it: a finished request that is not the last one is not shown any more. */
function RequestCard({ heir, ...props }: RequestProps & { heir: RefObject<HTMLButtonElement | null> }) {
  const { request } = props;
  const { tr } = useI18n();
  const tasks = useStore((st) => st.s.automation.tasks);
  // Nobody tells the member now: other tasks come first, or the notice failed. It does not start for that one.
  const isUntold = (task: AgentTask) => task.delivery === 'pending' && (task.deliveryError !== undefined || openPrerequisites(task, tasks).length > 0);
  // The oldest one comes first in the state.
  const isNext = (task: AgentTask | undefined) => task !== undefined && tasks.find((t) => t.cellId === task.cellId && t.status === 'queued' && !isUntold(t)) === task;
  const members = useRef<HTMLUListElement>(null);
  // A layout effect ends while the card is still in the page and has the focus.
  useLayoutEffect(() => {
    const list = members.current;
    return () => { if (list?.contains(document.activeElement)) heir.current?.focus(); };
  }, [heir]);
  return (
    <Card testId={`conductor-request-${request.id}`} className="conductor-request" title={<span title={request.text}>{request.text}</span>}>
      {request.held && !request.done && <p className="conductor-request__held" data-testid="conductor-held">{tr('unimux został zamknięty, zanim ta prośba się skończyła. Napisz w tym kanale, a praca ruszy dalej.')}</p>}
      <ul ref={members} className="conductor-request__members">
        {requestMembers(request).map((member) => {
          const task = tasks.find((t) => t.id === request.tasks[member]);
          return <MemberWork key={member} {...props} member={member} task={task} isNext={isNext(task)} />;
        })}
      </ul>
    </Card>
  );
}

function LeadHeader({ channel, thread }: { channel: ConductorChannel; thread: ChatThread }) {
  const { tr } = useI18n();
  const nameOf = useMemberName();
  const threads = useChannelThreads(channel);
  const requests = useRequests(channel.id);
  const [isOpen, setOpen] = useState(true);
  /** The request being corrected, with the button that opened the popover. */
  const [correcting, setCorrecting] = useState<{ requestId: string; anchor: HTMLElement } | null>(null);
  const fold = useRef<HTMLButtonElement>(null);
  const threadOf = (ref: string) => threads.find((t) => t.agentRef === ref);
  const last = requests.at(-1);
  const correctable = last && !last.done ? last : null;
  // The popover is for one request: it does not come back for the next one, which has a button of its own.
  if (correcting && correcting.requestId !== correctable?.id) setCorrecting(null);
  // Those still going on and the last one, the newest first.
  const shown = requests.filter((r) => !r.done || r === last).reverse();
  return (
    <section className="conductor-head" aria-label={tr('Kanał: {name}', { name: channel.name })} data-testid={`conductor-header-${channel.id}`}>
      <ul className="conductor-head__members" aria-label={tr('Członkowie')} data-testid="conductor-members">
        {channel.memberAgentRefs.map((ref) => <li key={ref}><MemberBadge member={ref} name={nameOf(ref)} thread={threadOf(ref)} /></li>)}
      </ul>
      {last && (
        <div className="conductor-head__routing">
          <span className="conductor-head__line" data-testid="conductor-routing">{routingLine(last, nameOf)}</span>
          {correctable && (
            <Button
              size="sm"
              aria-haspopup="dialog"
              aria-expanded={correcting !== null}
              testId="conductor-correct"
              onClick={(e) => setCorrecting({ requestId: correctable.id, anchor: e.currentTarget })}
            >
              {tr('Popraw')}
            </Button>
          )}
          <IconButton
            ref={fold}
            icon={isOpen ? 'chevron-down' : 'chevron-right'}
            size="sm"
            label={tr(isOpen ? 'Zwiń prośby' : 'Rozwiń prośby')}
            aria-expanded={isOpen}
            testId="conductor-fold"
            onClick={() => setOpen(!isOpen)}
          />
        </div>
      )}
      {correctable && correcting && <ReroutePopover channel={channel} request={correctable} anchor={correcting.anchor} onClose={() => setCorrecting(null)} />}
      {isOpen && shown.map((request) => <RequestCard key={request.id} channel={channel} request={request} lead={thread} threadOf={threadOf} heir={fold} />)}
    </section>
  );
}

function MemberHeader({ channel }: { channel: ConductorChannel }) {
  const { tr } = useI18n();
  return (
    <div className="conductor-head conductor-head--member" data-testid={`conductor-header-${channel.id}`}>
      <span className="conductor-head__line">{tr('Kanał: {name}', { name: channel.name })}</span>
      <Button size="sm" variant="ghost" testId="conductor-open" onClick={() => void openChannel(channel)}>{tr('Pokaż kanał')}</Button>
    </div>
  );
}

/** For a thread with a `channelId`; nothing once the channel is gone. */
export function ConductorHeader({ thread }: { thread: ChatThread }): JSX.Element | null {
  const channel = useChannel(thread.channelId);
  if (!channel) return null;
  return thread.agentRef === channel.leadAgentRef ? <LeadHeader key={channel.id} channel={channel} thread={thread} /> : <MemberHeader channel={channel} />;
}
