/** Who works on a request of a group and what came of it: rows in the conversation of the lead, where the request was handed on. */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type JSX, type ReactNode } from 'react';
import type { AgentTask, TaskStatus } from '../../../shared/automation';
import { agentRefSlug } from '../../../shared/catalog';
import type { ChatThread } from '../../../shared/chat';
import { taskReason, type ConductorChannel, type ConductorRequestView } from '../../../shared/conductor';
import type { MessageKey } from '../../../shared/i18n';
import type { MarkKind } from '../../../shared/stateMarks';
import { openPrerequisites } from '../../../shared/teamPanel';
import { AgentAvatar } from '../agent/AgentAvatar';
import { agentStatus, moodOf } from '../agent/agentDirectory';
import { openThread } from '../agent/agentUi';
import { AssistantMarkdown } from '../agent/AssistantMarkdown';
import { useExpanded } from '../agent/cards/entries';
import { RoutedRequests } from '../agent/cards/threadContext';
import { composerField } from '../agent/composerField';
import { plainAnswer } from '../agent/plainAnswer';
import { ownWords } from '../agent/quotes';
import { statusWord } from '../agent/threadMarks';
import { StatusMark as StateMark } from '../components/StatusMark';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Button, Checkbox, IconButton, Popover } from '../ui';
import { requestMembers, reroute, stopTask, useChannel, useChannelThreads, useMemberAgent, useMemberName, useRequests } from './conductorStore';
import './routines.css';

interface GroupOf { channel: ConductorChannel; requests: readonly ConductorRequestView[]; threads: readonly ChatThread[] }

const Group = createContext<GroupOf | null>(null);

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
    onClose();
    // The rows of a request that went to others stand further down now.
    (anchor.isConnected ? anchor : composerField())?.focus();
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

interface RequestProps {
  channel: ConductorChannel;
  request: ConductorRequestView;
  threadOf: (ref: string) => ChatThread | undefined;
}

/** What a member does for a request, as every state of the app is said. */
interface Doing { key: MessageKey; mark: MarkKind | null }

const TASK_DOING: Readonly<Record<TaskStatus, Doing>> = {
  queued: { key: 'W kolejce', mark: null }, in_progress: { key: 'Pracuje', mark: 'working' }, blocked: { key: 'Zablokowane', mark: 'ask' },
  completed: { key: 'Gotowe', mark: 'done' }, cancelled: { key: 'Anulowane', mark: null },
};
const STARTING: Doing = { key: 'Uruchamianie', mark: 'working' };

/** An answer longer than this is folded: the start of it, as plain text. */
const OUTCOME_CHARS = 160;

function Outcome({ id, text, isAnswer }: { id: string; text: string; isAnswer: boolean }) {
  const { tr } = useI18n();
  const [isOpen, toggle] = useExpanded(`outcome:${id}`);
  const plain = isAnswer ? plainAnswer(text) || text : text;
  const isLong = plain.length > OUTCOME_CHARS || plain.trim().includes('\n');
  return (
    <div className="conductor-work__result">
      {isOpen ? <AssistantMarkdown text={text} streaming={false} /> : <p className="conductor-work__outcome">{plain}</p>}
      {isLong && <Button className="conductor-work__more" variant="ghost" size="sm" aria-expanded={isOpen} testId={`conductor-more-${id}`} onClick={toggle}>{tr(isOpen ? 'Zwiń' : 'Pokaż całość')}</Button>}
    </div>
  );
}

/** `isNext`: of the tasks its member has not begun, this one comes first. */
function MemberWork({ member, task, isNext, channel, request, threadOf }: RequestProps & { member: string; task: AgentTask | undefined; isNext: boolean }) {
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
  const doing: Doing | undefined = waitsForUser ? { key: statusWord('needsYou', [thread])!, mark: 'ask' } : isStarting ? STARTING : status && TASK_DOING[status];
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
          {doing && <span className="conductor-work__doing" data-testid={`conductor-task-${slug}`}>{doing.mark && <StateMark kind={doing.mark} />}{tr(doing.key)}</span>}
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
      {status !== 'queued' && outcome && <Outcome id={`${request.id}/${slug}`} text={outcome} isAnswer={task?.result !== undefined} />}
    </li>
  );
}

/** `hasText`: beside others the words of the request tell them apart. */
function RequestCard({ hasText, isLast, ...props }: RequestProps & { hasText: boolean; isLast: boolean }) {
  const { request, channel } = props;
  const { tr } = useI18n();
  const tasks = useStore((st) => st.s.automation.tasks);
  /** The button that opened the correction. */
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  // Nobody tells the member now: other tasks come first, or the notice failed. It does not start for that one.
  const isUntold = (task: AgentTask) => task.delivery === 'pending' && (task.deliveryError !== undefined || openPrerequisites(task, tasks).length > 0);
  // The oldest one comes first in the state.
  const isNext = (task: AgentTask | undefined) => task !== undefined && tasks.find((t) => t.cellId === task.cellId && t.status === 'queued' && !isUntold(t)) === task;
  const canCorrect = isLast && !request.done;
  if (anchor && !canCorrect) setAnchor(null);
  return (
    <div className="conductor-request" data-testid={`conductor-request-${request.id}`}>
      {hasText && <p className="conductor-request__text" title={request.text}>{ownWords(request.text)}</p>}
      <ul className="conductor-request__members">
        {requestMembers(request).map((member) => {
          const task = tasks.find((t) => t.id === request.tasks[member]);
          return <MemberWork key={member} {...props} member={member} task={task} isNext={isNext(task)} />;
        })}
      </ul>
      {request.held && !request.done && <p className="conductor-request__held" data-testid="conductor-held">{tr('unimux został zamknięty, zanim ta prośba się skończyła. Napisz w tej grupie, a praca ruszy dalej.')}</p>}
      {canCorrect && (
        <Button className="conductor-request__correct" variant="ghost" size="sm" aria-haspopup="dialog" aria-expanded={anchor !== null} testId="conductor-correct" onClick={(e) => setAnchor(e.currentTarget)}>
          {tr('Popraw')}
        </Button>
      )}
      {canCorrect && anchor && <ReroutePopover channel={channel} request={request} anchor={anchor} onClose={() => setAnchor(null)} />}
    </div>
  );
}

/** In the place of the line that says to whom the requests `ids` went; the line stays for those unimux keeps no longer. */
export function RequestRows({ ids, children }: { ids: readonly string[]; children: ReactNode }) {
  const group = useContext(Group);
  const shown = group?.requests.filter((r) => ids.includes(r.id)) ?? [];
  if (!group || shown.length === 0) return children;
  const { channel, requests, threads } = group;
  const threadOf = (ref: string) => threads.find((t) => t.agentRef === ref);
  return (
    <div className="conductor-requests">
      {shown.map((request) => <RequestCard key={request.id} channel={channel} request={request} threadOf={threadOf} hasText={shown.length > 1} isLast={request === requests.at(-1)} />)}
    </div>
  );
}

const NO_CHANNEL = { id: '', projectId: '' };

/** Around the conversation of `thread`: in the chat of a lead the requests have their rows. */
export function GroupChat({ thread, children }: { thread: ChatThread | null; children: ReactNode }): JSX.Element {
  const known = useChannel(thread?.channelId);
  const channel = thread?.agentRef === known?.leadAgentRef ? known : null;
  const requests = useRequests(channel?.id);
  const threads = useChannelThreads(channel ?? NO_CHANNEL);
  const group = useMemo(() => channel && { channel, requests, threads }, [channel, requests, threads]);
  // The same tree without a group: the conversation stays as it is while the groups are read.
  return <RoutedRequests.Provider value={group ? RequestRows : null}><Group.Provider value={group}>{children}</Group.Provider></RoutedRequests.Provider>;
}
