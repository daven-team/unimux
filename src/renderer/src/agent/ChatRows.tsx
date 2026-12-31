/** The rows of single chats: with the face of their agent and what is going on, or as one line under their agent. */
import { useRef, useState, type MouseEvent } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { factsOfThread, hasNews, isUnseen, letters, lineOf, saidAt, timeLabel, timeWords, workingHelpers, type ListLine, type NeedRow } from '../../../shared/chatList';
import { limitTimeText } from '../../../shared/limitReset';
import { markOf } from '../../../shared/stateMarks';
import { useAgentLooks } from '../catalog/agentLooks';
import { StatusMark, type StatusKind } from '../components/StatusMark';
import { useI18n } from '../i18n';
import { chooseAppMode, useAppMode } from '../shell/appModeActions';
import { openMenu } from '../ui/ContextMenu';
import { cx } from '../ui/cx';
import { Item } from '../ui/Item';
import { BrowserMark } from '../browser/BrowserMark';
import { AgentAvatar, AgentAvatarPair } from './AgentAvatar';
import { moodOf, nameOfAgent } from './agentDirectory';
import { openThread, renameThread, useAgent, useAgentUi } from './agentUi';
import { ListRow, RowState } from './ListRow';
import { shownTitle as shownTitleOf } from './machineLine';
import { useInProject } from './NeedsGroup';
import { RenameField } from './RenameField';
import { useThreadTitle } from './threadMarks';
import { archiveItem, removeItem } from './threadMenu';

/** What a chat says in one line. `threads`: all of them, for the helpers it started; `question`: what its agent asks in a dialog. */
export function useSaid(): (thread: ChatThread, threads: readonly ChatThread[], question?: string) => ListLine & { words: string } | null {
  const { tr, language } = useI18n();
  return (thread, threads, question) => {
    const line = lineOf(thread, {
      question, helpers: workingHelpers(thread.id, threads), timeOf: (at) => limitTimeText(at, Date.now(), language),
    });
    if (!line) return null;
    const text = 'key' in line ? tr(line.key, line.params) : line.text;
    return { ...line, words: line.isMine ? tr('Ty: {text}', { text }) : text };
  };
}

/** The mark on the face: only of what the user should know. Work and answers have theirs at the right of the row. */
export function faceMark(line: ListLine | null): StatusKind | undefined {
  const mark = line && markOf(line.state, 'chat');
  return mark === 'ask' || mark === 'error' || mark === 'limit' ? mark : undefined;
}

/** Opens a chat from a list, also from a page and from the terminals. */
export function goToThread(id: string): void {
  chooseAppMode('agent');
  openThread(id);
}

export function chatMenu(e: MouseEvent, thread: ChatThread): void {
  e.preventDefault();
  openMenu(e.clientX, e.clientY, [archiveItem(thread), removeItem(thread)]);
}

interface ChatRowProps {
  thread: ChatThread;
  threads: readonly ChatThread[];
  question?: string;
  /** Its agent has another row beside it: the title tells them apart. */
  hasTitle?: boolean;
  /** The project it works in, where the list has several. */
  project?: string;
  now: number;
}

/** A chat by itself: the one of an unread answer. */
export function ChatRow({ thread, threads, question, hasTitle = false, project, now }: ChatRowProps) {
  const agent = useAgent(thread.agentRef, thread.provider);
  const title = useThreadTitle()(thread);
  const line = useSaid()(thread, threads, question);
  const mood = moodOf([thread], agent);
  const isSelected = useAgentUi((ui) => ui.visibleThreadId === thread.id);
  return (
    <ListRow
      testId={`thread-item-${thread.id}`}
      aria-level={1}
      media={<AgentAvatar agent={agent} mood={mood} size="list" mark={faceMark(line)} />}
      name={agent.name}
      mark={[...(hasTitle ? [title] : []), ...(project ? [project] : [])].join(' · ') || null}
      about={title}
      line={line && { text: line.words, tone: line.tone }}
      at={saidAt(thread)}
      now={now}
      asks={line?.tone === 'attention'}
      unread={letters(thread)}
      isUnseen={isUnseen(thread)}
      isWorking={line?.state === 'working'}
      hasWorkingFace={mood === 'working'}
      selected={isSelected}
      onClick={() => goToThread(thread.id)}
      onContextMenu={(e) => chatMenu(e, thread)}
    />
  );
}

/** A chat that needs the user: its own row, or that of the one that started it or of its group, with who asks. */
export function NeedChatRow({ row, threads, questions, now }: {
  row: Extract<NeedRow, { kind: 'chat' }>; threads: readonly ChatThread[]; questions: ReadonlyMap<string, string>; now: number;
}) {
  const { host, channel, opens, projectId, at } = row;
  const shown = host ?? opens;
  const agent = useAgent(shown.agentRef, shown.provider);
  const lead = useAgent(channel?.leadAgentRef ?? shown.agentRef);
  const member = useAgent(channel?.memberAgentRefs.find((ref) => ref !== channel.leadAgentRef) ?? opens.agentRef);
  const title = useThreadTitle()(shown);
  const opensTitle = useThreadTitle()(opens);
  const line = useSaid()(opens, threads, questions.get(opens.id));
  const inProject = useInProject();
  const isInFront = useAgentUi((ui) => ui.visibleThreadId !== null && [host?.id, opens.id].includes(ui.visibleThreadId));
  // Over the projects no chat is open, whatever Agent mode has in front.
  const isSelected = useAppMode() === 'agent' && isInFront;
  useAgentLooks([shown, opens]);
  const words = line?.words ?? opensTitle;
  const said = opens === host ? words : `${nameOfAgent(opens.agentRef)}: ${words}`;
  // The row stands a moment longer than the question.
  const { needs } = factsOfThread(opens);
  const mark = faceMark(line) ?? (needs ? 'ask' : undefined);
  return (
    <ListRow
      testId={channel ? `need-channel-${channel.id}` : `thread-item-${shown.id}`}
      aria-level={1}
      media={channel
        ? <span className="list-row__pair"><AgentAvatarPair agents={[lead, member].map((one) => ({ ...one, mood: moodOf(opens.agentRef === one.agentRef ? [opens] : [], one) }))} size="list" />{mark && <StatusMark kind={mark} className="list-row__state" />}</span>
        : <AgentAvatar agent={agent} mood={moodOf([shown, opens], agent)} size="list" mark={mark} />}
      name={channel?.name ?? agent.name}
      about={title}
      line={{ text: inProject(projectId, said), tone: line?.tone }}
      at={at}
      now={now}
      asks={needs}
      selected={isSelected}
      onClick={() => goToThread(opens.id)}
      onContextMenu={channel ? undefined : (e) => chatMenu(e, shown)}
    />
  );
}

/** One chat of an agent that has several, or of those behind a click. `isAlone`: it does not stand under its agent, so it says whose it is and of which project. `isFound`: a search found it by its own title. */
export function SubChatRow({ thread, now, level = 2, isAlone = false, isFound = false, project }: { thread: ChatThread; now: number; level?: number; isAlone?: boolean; isFound?: boolean; project?: string }) {
  const { tr, language } = useI18n();
  const called = useThreadTitle()(thread);
  const title = isFound && shownTitleOf(thread) || called;
  const agent = useAgent(thread.agentRef, thread.provider);
  const inProject = useInProject();
  const shownTitle = isAlone ? inProject(thread.projectId, `${agent.name}: ${title}`) : title;
  const isSelected = useAgentUi((ui) => ui.visibleThreadId === thread.id);
  const line = useSaid()(thread, []);
  const row = useRef<HTMLDivElement>(null);
  const [isRenaming, setRenaming] = useState(false);
  const mark = faceMark(line);
  const at = saidAt(thread);
  const isWorking = line?.state === 'working';
  const unread = letters(thread);
  const isNew = isUnseen(thread);
  const label = [shownTitle, ...(project ? [project] : []), ...(line && (mark || isWorking) ? [line.words] : []), ...(unread > 0 ? [tr('Nieprzeczytane: {count}', { count: unread })] : isNew ? [tr('Nowa odpowiedź')] : []), timeWords(at, now, language, tr)].join(', ');
  return (
    <Item
      ref={row}
      density="sub"
      className={cx('list-sub', (hasNews(thread) || isNew) && 'is-news')}
      aria-level={level}
      aria-label={isRenaming ? undefined : label}
      testId={`thread-item-${thread.id}`}
      title={isRenaming
        ? (
          // A click into the field does not open the thread, and its menu is the one for text.
          <span onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
            <RenameField
              className="agent-list__rename"
              title={title}
              testId="thread-rename-field"
              onDone={(next, isByKey) => {
                setRenaming(false);
                if (next !== null) void renameThread(thread.id, next);
                if (isByKey) row.current?.focus();
              }}
            />
          </span>
        )
        : <span className="list-sub__name" title={shownTitle}>{shownTitle}</span>}
      meta={isRenaming ? undefined
        : (
          <>
            {project && <span className="list-sub__project" title={project} data-testid="list-sub-project">{project}</span>}
            <BrowserMark threads={[thread]} />
            {mark ? <StatusMark kind={mark} />
              : unread > 0 || isWorking || isNew ? <RowState unread={unread} isWorking={isWorking} isUnseen={isNew} />
                : <span className="list-sub__time">{timeLabel(at, now, language, tr)}</span>}
          </>
        )}
      selected={isSelected}
      onClick={() => goToThread(thread.id)}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, [
          { id: 'rename', label: tr('Zmień nazwę'), icon: 'edit', testId: 'thread-menu-rename', onSelect: () => setRenaming(true) },
          archiveItem(thread),
          removeItem(thread),
        ]);
      }}
    />
  );
}

