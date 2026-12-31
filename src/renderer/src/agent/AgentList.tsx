/** The home panel of Agent mode: who needs the user, then the agents and the groups of all projects with what they said last. Reached only through `import()` (panelRegistry.tsx). */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { groupRowOf, homeOf, stepTarget, type RowTarget } from '../../../shared/agentGroups';
import { agentLabel, agentMark } from '../../../shared/agentNames';
import { agentModeSettingsOf, type ChatThread } from '../../../shared/chat';
import { answersOf, archivedChats, channelKey, hasNews, isUnseen, letters, listedChats, listRows, saidAt, searchRows, spokenFor, threadsUnder, unreadChats, type AgentRow, type ListRow as Row, type SubThreads } from '../../../shared/chatList';
import { agentsOf, isGroupChat, type ConductorChannel } from '../../../shared/conductor';
import { providerDisplayName } from '../../../shared/providers';
import { formatUsd } from '../../../shared/usageView';
import { agentMenu, goneMenu, KEPT_IN } from '../catalog/agentActions';
import { hasCliMode, startAgentInCell } from '../catalog/agentCells';
import { openAgentEditor } from '../catalog/agentEditorHost';
import { removeAgent, removeFromList } from '../catalog/agentRemoval';
import { projectsOf, useAgentsElsewhere } from '../catalog/agentsElsewhere';
import { displayNameOf } from '../catalog/newAgent';
import { openNewAgent, useFreeName, useNewAgent } from '../catalog/newAgentStore';
import { MakeButton } from '../components/MakeButton';
import { useI18n } from '../i18n';
import { openChannel } from '../routines/conductorStore';
import { openSettings } from '../settings/openSettings';
import { chooseAppMode } from '../shell/appModeActions';
import { toast, useStore } from '../store';
import { useConfirm } from '../ui/ConfirmDialog';
import { openMenu, openMenuAt } from '../ui/ContextMenu';
import { EmptyState } from '../ui/EmptyState';
import { cx } from '../ui/cx';
import { IconButton } from '../ui/IconButton';
import { Item } from '../ui/Item';
import { PanelList, PanelToolbar } from '../ui/Panel';
import { Problem } from '../ui/Problem';
import { SearchField } from '../ui/SearchField';
import { Skeleton } from '../ui/Skeleton';
import { SegmentedControl } from '../ui/SegmentedControl';
import type { MenuItem } from '../ui/types';
import { useWaitClock } from '../waitClock';
import { AgentAvatar, AgentAvatarPair, useAgentJob } from './AgentAvatar';
import { agentFileName, agentRefSlug, goneAgents, keepLastFaces, moodOf, nameOfAgent, unlistedAgent, useAllAgents, useIsDirectoryRead, useIsListComplete, type AgentSummary } from './agentDirectory';
import { addToGroup, canLead, dissolveGroup, foldGroup, moveInList, newGroup, noteRows, renameGroup, rowsNow, setLead, takeOut, whenSaved } from './agentGroups';
import { useAgentListUi } from './agentListUi';
import { useAgent, useAgentUi } from './agentUi';
import { listChannels, useAllChannels } from './channelIndex';
import { BrowserMark } from '../browser/BrowserMark';
import { ChatRow, faceMark, goToThread, SubChatRow, useSaid } from './ChatRows';
import { useTodayCost } from './ledgerCosts';
import { ListRow, RowState } from './ListRow';
import { isMainDraft } from './mainChat';
import { useNeeds } from './needsFeed';
import { NeedsGroup } from './NeedsGroup';
import { newChat } from './newChatMenu';
import { RenameField } from './RenameField';
import { useRowDrag, type Block, type RowDrag } from './rowDrag';
import { openAgentSettings } from './openAgentSettings';
import { listThreads, initThreadIndex, useIndexState } from './threadIndex';
import { useStill } from './useStill';
import './agentList.css';


type Folds = Readonly<Record<string, boolean>>;

/** Alt with an arrow moves a row, as dragging it does. */
const MOVE_KEYS = 'Alt+ArrowUp Alt+ArrowDown';

/** What the rows need to move, and to say of which project they are. */
interface Moves {
  drag: RowDrag;
  /** One place up or down; without one the list cannot be put in order (a search). */
  step?: (id: string, by: -1 | 1) => void;
  /** The name of a project, where the list has several. */
  projectName: (projectId: string | undefined) => string | undefined;
}

/** Whether a key moved the row. */
function stepBy(e: KeyboardEvent<HTMLElement>, id: string, step: Moves['step']): boolean {
  if (!step || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return false;
  e.preventDefault();
  step(id, e.key === 'ArrowUp' ? -1 : 1);
  return true;
}

interface AgentRowsProps extends Moves {
  row: AgentRow<AgentSummary>;
  /** The group it stands in. */
  group?: ConductorChannel;
  /** The groups it can go to. */
  groups: readonly ConductorChannel[];
  /** Tells it from another agent of the list with the same name. */
  mark: string | null;
  threads: readonly ChatThread[];
  now: number;
  /** The chats of a search all show. */
  isSearch: boolean;
  /** The pointer or a key is in the list: the chats keep their places. */
  isStill: boolean;
  isOpen: boolean;
  onFold: (open: boolean) => void;
  /** It was opened: only its threads show now. */
  onOpen: () => void;
}

function AgentRows({ row: { agent, main, chats }, group, groups, drag, step, projectName, mark, threads, now, isSearch, isStill, isOpen, onFold, onOpen }: AgentRowsProps) {
  const { tr, language } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const confirm = useConfirm();
  const job = useAgentJob(agent);
  const said = useSaid();
  const { agentRef, scope, builtin, ready, broken = false, gone = false, unknown = false } = agent;
  const isDraft = useAgentUi((ui) => ui.draft?.agentRef === agentRef);
  const isSelected = useAgentUi((ui) => ui.selectedAgentRef === agentRef);
  const visibleId = useAgentUi((ui) => ui.visibleThreadId);
  const activeProjectId = useStore((st) => st.s.activeProjectId);
  /** Where its file is changed and its cell starts; a chat picks its own. */
  const projectId = homeOf(agentRef) ?? activeProjectId ?? '';
  const level = group ? 2 : 1;
  const [isArchiveOpen, setArchiveOpen] = useState(false);

  /** The threads as they stood before the pointer came. */
  const before = useRef<SubThreads | null>(null);
  const under = isSearch ? { shown: chats, quiet: [] } : threadsUnder(chats.filter((t) => t !== main), visibleId, isStill ? before.current : null);
  const { shown, quiet } = under;
  useLayoutEffect(() => {
    if (!isSearch) before.current = under;
  });
  // The quiet ones are named for the agent in front of the user; what is new shows under every agent.
  const hasFolds = !isSearch && (isSelected || isOpen || quiet.some(hasNews));
  const archived = hasFolds ? archivedChats(agentRef, threads) : [];
  const listed = isOpen ? [...shown, ...quiet] : shown;
  const isVisibleHidden = chats.some((t) => t.id === visibleId) && !listed.some((t) => t.id === visibleId);

  // The row is the main chat; the one that is open in the group on top says nothing here.
  const speaker = main && chats.includes(main) ? main : null;
  const answers = { unread: speaker ? letters(speaker) : 0, isUnseen: [...(speaker ? [speaker] : []), ...(isOpen ? [] : quiet)].some(isUnseen) };
  const spoken = speaker && said(speaker, threads);
  const state = broken ? 'Nie można użyć pliku agenta' : gone ? builtin ? 'Dostawca wyłączony' : 'Nie ma już tego agenta' : null;
  const line = spoken?.tone ? { text: spoken.words, tone: spoken.tone }
    : state ? { text: tr(state), tone: broken ? 'danger' as const : undefined }
      : spoken ? { text: spoken.words }
          : !ready && !unknown ? { text: tr('Dostawca niegotowy') }
            // Every built-in agent does anything: a line about it would tell none from another.
            : !builtin && job ? { text: job } : null;
  const file = agentFileName(agentRef);
  const today = formatUsd(useTodayCost(agentRef), language);
  const about = [
    ...(builtin ? [] : [
      agent.name, ...(file !== agent.name ? [file] : []), ...(job ? [job] : []),
      ...(broken || gone ? [] : [tr('Własny agent, działa na: {provider}', { provider: providerDisplayName(agent.provider, settings) })]), ...(scope ? [tr(KEPT_IN[scope])] : []),
    ]),
    ...(today === null ? [] : [tr('Dzisiaj: {cost}', { cost: today })]),
  ].join('\n') || undefined;

  /** Its main chat, begun or still empty. A second click changes nothing. */
  function openAgent(): void {
    onOpen();
    const { draft } = useAgentUi.getState();
    if (draft?.agentRef === agentRef && isMainDraft(draft) || main && main.id === visibleId) return chooseAppMode('agent');
    if (main) goToThread(main.id);
    else if (broken) openAgentEditor({ agentRef, projectId });
    else if (!gone) newChat(agentRef);
    // Nothing can be begun with it any more; what was said is there to read.
    else if (chats[0]) goToThread(chats[0].id);
  }
  const newThread = (): void => newChat(agentRef, main?.projectId);

  /** With the Delete key or the menu, when there is something to remove. */
  function remove(): void {
    if (gone) void removeFromList(agent, confirm);
    else if (!builtin && !broken) void removeAgent(agentRef, confirm);
  }

  function onKeyDown(e: KeyboardEvent<HTMLElement>): void {
    if (e.target !== e.currentTarget || stepBy(e, agentRef, step)) return;
    if (e.key === 'Delete' && !e.repeat) {
      e.preventDefault();
      remove();
    } else if (!isSearch && quiet.length > 0 && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      onFold(e.key === 'ArrowRight');
    }
  }

  function groupMenu(): MenuItem[] {
    const others = groups.filter((channel) => channel.id !== group?.id);
    const canJoin = !broken && !gone;
    return [
      ...(canJoin ? [{
        id: 'group', label: tr('Do grupy'), icon: 'users', testId: 'agent-menu-group', submenu: [
          ...others.map((channel): MenuItem => ({ id: channel.id, label: channel.name, testId: `agent-group-${channel.id}`, onSelect: () => void addToGroup(rowsNow(), channel, agentRef, confirm) })),
          ...(others.length > 0 ? [{ separator: true } as const] : []),
          { id: 'new', label: tr('Nowa grupa'), icon: 'plus', disabled: !canLead(agentRef), testId: 'agent-group-new', onSelect: () => void newGroup(rowsNow(), agentRef, confirm) },
        ],
      } satisfies MenuItem] : []),
      ...(group ? [{ id: 'ungroup', label: tr('Wyjmij z grupy'), testId: 'agent-menu-ungroup', onSelect: () => void takeOut(rowsNow(), agentRef, confirm) } satisfies MenuItem] : []),
    ];
  }

  function menu(): MenuItem[] {
    if (gone) {
      return [...groupMenu(), ...goneMenu({ builtin, hasChats: listThreads({ agentRef }).length > 0 }, { openSettings: () => openSettings('providers', { provider: agent.provider }), remove })];
    }
    return [
      ...(broken ? [] : [{ id: 'new-chat', label: tr(main ? 'Nowy wątek' : 'Nowy czat'), icon: 'compose', testId: 'agent-menu-new-chat', onSelect: newThread } satisfies MenuItem]),
      ...groupMenu(),
      ...agentMenu({ scope: scope ?? 'builtin', broken }, {
        open: () => openAgentSettings(agentRef, projectId),
        startInCell: hasCliMode(agent.provider) ? () => void startAgentInCell(agentRef, projectId) : undefined,
        duplicate: () => openAgentEditor({ duplicateOf: agentRef, projectId }),
        remove,
      }),
    ];
  }

  const mood = moodOf(speaker ? [speaker] : [], agent);
  // A project in the mark is not said twice.
  const project = scope === 'project' ? (mark ? undefined : projectName(homeOf(agentRef))) : projectName(speaker?.projectId);
  const block: Block = group ? { kind: 'member', id: agentRef, groupId: channelKey(group.id), isLead: group.leadAgentRef === agentRef } : { kind: 'agent', id: agentRef };
  const blockProps = drag.block(block);
  const subRow = (thread: ChatThread, at = level + 1) => <SubChatRow key={thread.id} thread={thread} now={now} level={at} project={projectName(thread.projectId)} isFound={isSearch} />;
  return (
    <div {...blockProps} className={cx('list-block', blockProps.className)} data-row={agentRef}>
      <ListRow
        {...drag.row(block)}
        aria-level={level}
        aria-keyshortcuts={step && MOVE_KEYS}
        aria-expanded={shown.length > 0 || hasFolds && quiet.length > 0 ? isOpen || shown.length > 0 : undefined}
        testId={`agent-item-${agentRefSlug(agentRef)}`}
        media={<AgentAvatar agent={agent} mood={mood} size="list" mark={faceMark(spoken) ?? (broken ? 'error' : undefined)} />}
        name={agent.name}
        mark={[...(mark ? [mark] : []), ...(project ? [project] : [])].join(' · ') || null}
        about={about}
        line={line}
        at={speaker ? saidAt(speaker) : 0}
        now={now}
        asks={spoken?.tone === 'attention'}
        {...answers}
        isWorking={spoken?.state === 'working'}
        hasWorkingFace={mood === 'working'}
        signs={<BrowserMark threads={[...(main ? [main] : []), ...(isOpen ? [] : quiet)]} />}
        selected={isDraft || isVisibleHidden}
        onClick={openAgent}
        newLabel={main ? tr('Nowy wątek') : undefined}
        onNewChat={broken || gone ? undefined : newThread}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu(e.clientX, e.clientY, menu());
        }}
        onKeyDown={onKeyDown}
      />
      {shown.map((thread) => subRow(thread))}
      {hasFolds && quiet.length > 0 && (
        <FoldRow level={level + 1} testId="thread-older-toggle" label={tr('Wątki ({count})', { count: quiet.length })} isUnseen={!isOpen && quiet.some(isUnseen)} isOpen={isOpen} onClick={() => onFold(!isOpen)} />
      )}
      {hasFolds && isOpen && quiet.map((thread) => subRow(thread, level + 2))}
      {archived.length > 0 && (isOpen || quiet.length === 0) && (
        <>
          <FoldRow level={level + 1} testId="thread-archived-toggle" label={tr('Archiwum ({count})', { count: archived.length })} isOpen={isArchiveOpen} onClick={() => setArchiveOpen(!isArchiveOpen)} />
          {isArchiveOpen && archived.map((thread) => subRow(thread, level + 2))}
        </>
      )}
    </div>
  );
}

function FoldRow({ level, testId, label, isOpen, isUnseen = false, onClick }: { level: number; testId: string; label: string; isOpen: boolean; isUnseen?: boolean; onClick: () => void }) {
  return <Item density="sub" className="list-sub" aria-level={level} aria-expanded={isOpen} testId={testId} title={label} meta={isUnseen ? <RowState unread={0} isWorking={false} isUnseen /> : undefined} onClick={onClick} />;
}

interface GroupRowProps extends Moves {
  row: Extract<Row<AgentSummary>, { kind: 'group' }>;
  /** Every agent, to add one. */
  agents: readonly AgentSummary[];
  isFolded: boolean;
  threads: readonly ChatThread[];
  now: number;
  /** The agents in it; none in a search. */
  children: ReactNode;
}

function GroupRow({ row, agents, drag, step, projectName, isFolded, threads, now, children }: GroupRowProps) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const said = useSaid();
  const isComplete = useIsListComplete();
  const isRenaming = useAgentListUi((ui) => ui.renaming === row.channel.id);
  const nameRow = useRef<HTMLDivElement>(null);
  const { channel, chats } = row;
  const { leadAgentRef, name } = channel;
  const inside = agentsOf(channel);
  const [lead, member] = [useAgent(leadAgentRef), useAgent(inside[1] ?? leadAgentRef)];
  const isShown = useAgentUi((ui) => chats.some((t) => t.id === ui.visibleThreadId) || isFolded && row.agents.some((agent) => agent.chats.some((t) => t.id === ui.visibleThreadId)));
  const settings = useStore((st) => st.s.settings);
  const activeProjectId = useStore((st) => st.s.activeProjectId);
  const listedAs = (ref: string): AgentSummary | undefined => agents.find((a) => a.agentRef === ref);
  const isLost = (ref: string): boolean => {
    const agent = listedAs(ref);
    return agent ? agent.broken === true : !unlistedAgent(ref, undefined, settings, activeProjectId).unknown;
  };
  const lost = isComplete ? inside.filter(isLost) : [];
  const called = (ref: string): string => {
    const agent = listedAs(ref);
    return lost.includes(ref) ? tr('{name} (niedostępny)', { name: nameOfAgent(ref) }) : agent ? agentLabel(agent, agents, tr) : nameOfAgent(ref);
  };
  // Folded, it speaks for the chats of its agents too.
  const spokenIn = isFolded ? [...chats, ...row.agents.flatMap((agent) => agent.chats)] : chats;
  const speaker = spokenFor(chats);
  const spoken = speaker && said(speaker, threads);
  const words = !spoken ? inside.map(nameOfAgent).join(', ')
    : spoken.isMine || speaker.agentRef === leadAgentRef && 'key' in spoken ? spoken.words : `${nameOfAgent(speaker.agentRef)}: ${spoken.words}`;
  const text = lost.length > 0 && !spoken?.tone ? tr('Niedostępni agenci: {names}', { names: lost.map(nameOfAgent).join(', ') }) : words;
  const ofLead = chats.find((t) => isGroupChat(t, channel));
  const inFold = isFolded ? row.agents.map((agent) => answersOf(agent.chats)) : [];
  const unread = (ofLead ? letters(ofLead) : 0) + inFold.reduce((sum, answers) => sum + answers.unread, 0);
  const canFold = row.agents.length > 0;
  // Each of the two faces does what its agent does in the chats this row speaks for.
  const faces = [lead, member].map((agent) => ({ ...agent, mood: moodOf(spokenIn.filter((t) => t.agentRef === agent.agentRef).map((t) => ({ ...t, unread: letters(t) })), agent) }));

  const leads = inside.filter((ref) => ref === leadAgentRef || canLead(ref));
  const leadItems = (): MenuItem[] => leads.map((ref) => ({
    id: ref, label: called(ref), checked: ref === leadAgentRef, testId: `channel-lead-${agentRefSlug(ref)}`, onSelect: () => { if (ref !== leadAgentRef) void setLead(channel, ref); },
  }));

  async function open(at: HTMLElement): Promise<void> {
    // Nobody can start its chat: the user picks another lead.
    if (lost.includes(leadAgentRef) && !chats.some((t) => isGroupChat(t, channel))) {
      toast(tr('Prowadzący tej grupy jest niedostępny. Wybierz innego.'));
      openMenuAt(at, [{ header: tr('Kto prowadzi') }, ...leadItems()]);
      return;
    }
    chooseAppMode('agent');
    // One that was just made is saved first.
    await whenSaved();
    const saved = listChannels().find((c) => c.id === channel.id);
    if (saved) await openChannel(saved);
  }

  const rename = (): void => useAgentListUi.setState({ renaming: channel.id });
  const dissolve = (): void => void dissolveGroup(rowsNow(), channel, confirm);

  function menu(): MenuItem[] {
    const others = agents.filter((agent) => !agent.broken && !inside.includes(agent.agentRef));
    return [
      { id: 'rename', label: tr('Zmień nazwę'), icon: 'edit', testId: 'channel-menu-rename', onSelect: rename },
      { id: 'lead', label: tr('Prowadzi: {name}', { name: called(leadAgentRef) }), testId: 'channel-menu-lead', submenu: leadItems() },
      { id: 'add', label: tr('Dodaj agenta'), icon: 'plus', disabled: others.length === 0, testId: 'channel-menu-add', submenu: others.map((agent) => ({
        id: agent.agentRef, label: agentLabel(agent, others, tr), media: <AgentAvatar agent={agent} size="sm" />, testId: `channel-add-${agentRefSlug(agent.agentRef)}`,
        onSelect: () => void addToGroup(rowsNow(), channel, agent.agentRef, confirm),
      })) },
      { separator: true },
      { id: 'remove', label: tr('Rozwiąż grupę'), testId: 'channel-menu-remove', onSelect: dissolve },
    ];
  }

  function onKeyDown(e: KeyboardEvent<HTMLElement>): void {
    if (e.target !== e.currentTarget || stepBy(e, row.id, step)) return;
    if (e.key === 'F2') {
      e.preventDefault();
      rename();
    } else if (e.key === 'Delete' && !e.repeat) {
      e.preventDefault();
      dissolve();
    } else if (canFold && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      foldGroup(channel.id, e.key === 'ArrowLeft');
    }
  }

  const block: Block = { kind: 'group', id: row.id, isOpen: canFold && !isFolded };
  const blockProps = drag.block(block);
  const label = tr(isFolded ? 'Rozwiń' : 'Zwiń');
  return (
    <div {...blockProps} ref={nameRow} className={cx('list-block', blockProps.className)} data-row={row.id}>
      <ListRow
        {...(isRenaming ? {} : drag.row(block))}
        aria-level={1}
        aria-keyshortcuts={step && MOVE_KEYS}
        aria-expanded={canFold ? !isFolded : undefined}
        testId={`channel-item-${channel.id}`}
        media={<AgentAvatarPair agents={faces} size="list" />}
        name={name}
        nameField={isRenaming ? (
          // A click into the field does not open the chat, and its menu is the one for text.
          <span className="list-row__name" onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
            <RenameField
              className="agent-list__rename"
              title={name}
              testId="channel-name"
              onDone={(next, isByKey) => {
                useAgentListUi.setState({ renaming: null });
                if (next !== null) renameGroup(channel, next);
                if (isByKey) nameRow.current?.querySelector<HTMLElement>('.list-row')?.focus();
              }}
            />
          </span>
        ) : undefined}
        fold={canFold && (
          <IconButton
            icon={isFolded ? 'chevron-right' : 'chevron-down'}
            size="sm"
            label={label}
            tabIndex={-1}
            testId={`channel-fold-${channel.id}`}
            onClick={(e) => {
              e.stopPropagation();
              foldGroup(channel.id, !isFolded);
            }}
          />
        )}
        mark={projectName(channel.projectId)}
        line={{ text, tone: spoken?.tone }}
        at={speaker ? saidAt(speaker) : 0}
        now={now}
        asks={spoken?.tone === 'attention'}
        unread={unread}
        isUnseen={unread === 0 && inFold.some((answers) => answers.isUnseen)}
        isWorking={spokenIn.some((t) => said(t, threads)?.state === 'working')}
        hasWorkingFace={faces.some(({ mood }) => mood === 'working')}
        selected={isShown}
        onClick={(e) => void open(e.currentTarget)}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu(e.clientX, e.clientY, menu());
        }}
        onKeyDown={onKeyDown}
      />
      {canFold && !isFolded && (
        <div className="list-group">
          {children}
          {inside.length === 1 && <p className="list-group__hint" aria-hidden="true">{tr('Przeciągnij tu agentów')}</p>}
        </div>
      )}
    </div>
  );
}

/** The agent that is being made: how it will look here. */
function NewAgentRow({ now, onClick }: { now: number; onClick: () => void }) {
  const form = useNewAgent((s) => s.form);
  const freeName = useFreeName(form?.face ?? 'cat');
  if (!form) return null;
  return (
    <ListRow
      aria-level={1}
      testId="list-making-agent"
      media={<AgentAvatar agent={{ provider: 'claude', builtin: false, face: form.face, color: form.color }} size="list" />}
      name={displayNameOf(form.name, freeName, [])}
      line={form.purpose.trim() ? { text: form.purpose } : null}
      now={now}
      selected
      onClick={onClick}
    />
  );
}

/** True once `isOn` holds for a while: a wait nobody notices shows nothing. */
function useAfter(ms: number, isOn: boolean): boolean {
  const [isLong, setLong] = useState(false);
  useEffect(() => {
    if (!isOn) return;
    const timer = window.setTimeout(() => setLong(true), ms);
    return () => {
      window.clearTimeout(timer);
      setLong(false);
    };
  }, [ms, isOn]);
  return isLong;
}

/** The row the user moved last. */
interface Moved { id: string; name: string; isByKey: boolean }

function AllAgents({ activeProjectId }: { activeProjectId: string }) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const agents = useAllAgents();
  const isDirectoryRead = useIsDirectoryRead();
  const isComplete = useIsListComplete();
  const indexState = useIndexState();
  const settings = useStore((st) => st.s.settings);
  const projects = useStore((st) => st.s.projects);
  const draftRef = useAgentUi((ui) => ui.draft?.agentRef ?? null);
  const leaving = useAgentUi((ui) => ui.leavingAgents);
  const isSearchWanted = useAgentListUi((ui) => ui.isSearchWanted);
  const now = useWaitClock(true);
  const { isStill: isTouched, stillProps } = useStill();
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'all' | 'unread'>('all');
  const [open, setOpen] = useState<Folds>({});
  const [moved, setMoved] = useState<Moved | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  /** The rows as they stood before the pointer came; null right after the user moved one. */
  const order = useRef<readonly string[] | null>(null);
  /** The chats the tab of the unread showed since it was opened, in their order. */
  const kept = useRef<ReadonlySet<string>>(new Set());

  const isSearch = query.trim() !== '';
  const isAll = tab === 'all' && !isSearch;
  const drag = useRowDrag(isAll, scroll, (id, target) => void move(id, target, false));
  const isStill = isTouched || drag.isDragging;
  const needs = useNeeds(isStill);
  const { threads } = needs;
  const allChannels = useAllChannels();
  const channels = useMemo(() => allChannels.filter((c) => projects.some((p) => p.id === c.projectId)), [allChannels, projects]);
  const inGroups = channels.flatMap(agentsOf);
  // Only the projects somebody here is of are read; a search looks into all of them.
  useAgentsElsewhere(isSearch ? JSON.stringify(projects.map((p) => p.id).sort()) : projectsOf([...inGroups, ...threads.filter((t) => !t.archived).map((t) => t.agentRef)]));

  // What the user archived of an agent that is gone is only searched for.
  const gone = isComplete ? goneAgents(isSearch ? threads : threads.filter((t) => !t.archived), inGroups, agents, settings, activeProjectId) : [];
  const listed = [...agents, ...gone.filter((a) => !leaving.includes(a.agentRef))];
  const { listOrder: placed = [], listFolded: folded = [] } = agentModeSettingsOf(settings);
  const rows = isSearch ? searchRows({ agents: listed, threads, channels, activeProjectId }, query)
    : listRows({ agents: listed, threads, channels, needs: needs.rows, draftRef, activeProjectId, order: isStill ? order.current : null, placed });
  const unread = unreadChats(threads, channels);
  /** With the answers to somebody else, which have only a dot. */
  const unseen = [...unread, ...listedChats(threads, channels).filter(isUnseen)];
  const inTab = tab === 'unread' ? unreadChats(threads, channels, kept.current, isStill) : [];
  useLayoutEffect(() => {
    if (isAll) {
      noteRows(rows);
      if (!isStill || order.current === null) order.current = rows.map((row) => row.id);
    }
    kept.current = new Set(inTab.map((t) => t.id));
  });

  /** Only of another project than the one that is open: beside every chat it took the room of the titles. */
  const projectName = (id: string | undefined): string | undefined => (id === activeProjectId ? undefined : projects.find((p) => p.id === id)?.name);

  async function move(id: string, target: RowTarget, isByKey: boolean): Promise<void> {
    order.current = null;
    const row = rowsNow().flatMap((r) => (r.kind === 'group' ? [r, ...r.agents] : [r])).find((r) => r.id === id);
    if (row && await moveInList(rowsNow(), id, target, confirm)) setMoved({ id, isByKey, name: row.kind === 'group' ? row.channel.name : row.agent.name });
  }
  function step(id: string, by: -1 | 1): void {
    const target = stepTarget(rowsNow(), id, by);
    if (target) void move(id, target, true);
  }
  /** Where the row that was moved last stands now, for those who do not see it. */
  const movedTo = (): string => {
    if (!moved) return '';
    const group = groupRowOf(rows, moved.id);
    if (group) return tr('{name}: w grupie {group}', { name: moved.name, group: group.channel.name });
    const at = rows.findIndex((row) => row.id === moved.id);
    return at < 0 ? '' : tr('{name}: miejsce {n} z {count}', { name: moved.name, n: at + 1, count: rows.length });
  };
  // The row that was moved with the keys keeps the focus, also when it went into a group or out of one.
  useLayoutEffect(() => {
    if (moved?.isByKey) scroll.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(moved.id)}"] > .list-row`)?.focus();
  }, [moved]);
  useEffect(() => {
    if (!isSearchWanted) return;
    search.current?.focus();
    useAgentListUi.setState({ isSearchWanted: false });
  }, [isSearchWanted]);

  const isMaking = useAgentUi((ui) => ui.newAgentIn !== null);
  // The agent that is being made is the first of the agents.
  useLayoutEffect(() => {
    if (!isMaking) return;
    setQuery('');
    setTab('all');
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [isMaking]);
  useLayoutEffect(() => {
    if (isMaking && isAll) scroll.current?.querySelector('[data-testid="list-making-agent"]')?.scrollIntoView({ block: 'nearest' });
  }, [isMaking, isAll]);

  const renaming = useAgentListUi((ui) => ui.renaming);
  // A new group shows with the field for its name, also after a search.
  useLayoutEffect(() => {
    if (renaming === null) return;
    setQuery('');
    setTab('all');
  }, [renaming]);
  useLayoutEffect(() => {
    if (renaming !== null && isAll) scroll.current?.querySelector(`[data-row="${CSS.escape(channelKey(renaming))}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [renaming, isAll]);
  useEffect(() => () => useAgentListUi.setState({ renaming: null }), []);

  useEffect(() => keepLastFaces(threads, agents), [threads, agents]);

  const isReading = !isDirectoryRead || indexState === 'reading';
  const isSlow = useAfter(200, isReading && threads.length === 0);
  const hasRows = rows.length > 0 || needs.rows.length > 0;
  const hasTools = hasRows || isSearch || tab === 'unread';

  const known = agents.map((agent) => ({ ...agent, project: projects.find((p) => p.id === homeOf(agent.agentRef))?.name }));
  const moves: Moves = { drag, step: isAll ? step : undefined, projectName };
  const agentRow = (row: AgentRow<AgentSummary>, group?: ConductorChannel) => (
    <AgentRows
      key={row.id}
      {...moves}
      row={row}
      group={group}
      groups={channels}
      mark={agentMark(known.find((a) => a.agentRef === row.id) ?? row.agent, known, tr)}
      threads={threads}
      now={now}
      isSearch={isSearch}
      isStill={isStill}
      isOpen={open[row.id] ?? false}
      onFold={(next) => setOpen((all) => ({ ...all, [row.id]: next }))}
      onOpen={() => setOpen({})}
    />
  );
  const agentRows = rows.map((row) => (row.kind === 'agent' ? agentRow(row, isSearch ? channels.find((c) => agentsOf(c).includes(row.id)) : undefined) : (
    <GroupRow key={row.id} {...moves} row={row} agents={agents} isFolded={folded.includes(row.channel.id)} threads={threads} now={now}>
      {row.agents.map((agent) => agentRow(agent, row.channel))}
    </GroupRow>
  )));

  return (
    <div ref={scroll} className="agent-list__scroll" data-panel-scroll="" aria-busy={isReading} onDragLeave={drag.onDragLeave} {...stillProps}>
      {/* Right under the button, where the list of projects has it too, and in every view of this list: what is under the pointer stays. */}
      {needs.rows.length > 0 && (
        <PanelList role="tree" ariaLabel={tr('Potrzebują Cię')} flows>
          <NeedsGroup needs={needs} now={now} />
        </PanelList>
      )}
      {hasTools && (
        <>
          <PanelToolbar className="agent-list__tools">
            <SearchField ref={search} className="agent-list__search" testId="agent-search" value={query} onChange={setQuery} placeholder={tr('Szukaj')} aria-label={tr('Szukaj')} />
          </PanelToolbar>
          {!isSearch && (
            <div
              className="agent-list__tabs"
              onContextMenu={(e: MouseEvent) => {
                e.preventDefault();
                openMenu(e.clientX, e.clientY, [{
                  id: 'read', label: tr('Oznacz wszystkie jako przeczytane'), disabled: unseen.length === 0, testId: 'list-mark-read',
                  onSelect: () => void window.mc.chat.markRead(unseen.map((t) => t.id)).catch(() => toast(tr('Coś poszło nie tak'), 'error')),
                }]);
              }}
            >
              <SegmentedControl
                tabs
                fill
                size="sm"
                ariaLabel={tr('Czaty')}
                value={tab}
                onChange={(next) => {
                  kept.current = new Set();
                  setTab(next);
                }}
                options={[
                  { value: 'all', label: tr('Wszystkie'), testId: 'list-tab-all' },
                  { value: 'unread', label: tr('Nieprzeczytane'), badge: unread.length > 0 ? unread.length : undefined, testId: 'list-tab-unread' },
                ]}
              />
            </div>
          )}
        </>
      )}
      {indexState === 'failed' && (
        <Problem className="agent-list__problem" testId="agent-list-failed" action={{ label: tr('Spróbuj ponownie'), onClick: () => void initThreadIndex().catch(() => undefined) }}>
          {tr('Nie udało się wczytać czatów')}
        </Problem>
      )}
      {isAll && (rows.length > 0 || isMaking) && (
        <PanelList role="tree" ariaLabel={tr('Agenci')} flows>
          {isMaking && <NewAgentRow now={now} onClick={() => openNewAgent(activeProjectId)} />}
          {agentRows}
        </PanelList>
      )}
      {isAll && rows.length > 0 && <div {...drag.end} className={cx('list-drop-space', drag.end.className)} data-testid="list-drop-space" aria-hidden="true" />}
      <span className="sr-only" role="status" data-testid="list-moved">{movedTo()}</span>
      {isSearch && rows.length > 0 && <PanelList role="tree" ariaLabel={tr('Agenci')} flows>{agentRows}</PanelList>}
      {!isSearch && inTab.length > 0 && (
        <PanelList role="tree" ariaLabel={tr('Nieprzeczytane')} flows>
          {inTab.map((thread) => <ChatRow key={thread.id} thread={thread} hasTitle={inTab.some((t) => t !== thread && t.agentRef === thread.agentRef)} threads={threads} question={needs.questions.get(thread.id)} project={projectName(thread.projectId)} now={now} />)}
        </PanelList>
      )}
      {isSearch && rows.length === 0 && <EmptyState title={tr('Brak wyników')} />}
      {!isSearch && tab === 'unread' && inTab.length === 0 && <EmptyState title={tr('Wszystko przeczytane')} />}
      {isAll && !hasRows && !isMaking && isComplete && indexState === 'read' && <EmptyState description={tr('Tu pojawią się Twoi agenci.')} testId="agent-list-empty" />}
      {isAll && isSlow && <div className="agent-list__reading"><Skeleton height={36} /><Skeleton height={36} /><Skeleton height={36} /></div>}
    </div>
  );
}

export function AgentList() {
  const { tr } = useI18n();
  const activeProjectId = useStore((st) => st.s.activeProjectId);
  return (
    <div className="sidebar-content agent-list" data-testid="agent-list">
      {/* Without a project the middle asks for a folder. */}
      {activeProjectId !== null && (
        <>
          <MakeButton label={tr('Nowy agent')} testId="list-new-agent" onClick={() => openNewAgent(activeProjectId)} />
          <AllAgents activeProjectId={activeProjectId} />
        </>
      )}
    </div>
  );
}
