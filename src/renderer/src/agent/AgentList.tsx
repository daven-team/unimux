/** The home panel of Agent mode: who needs the user, then the agents and the groups of the project with what they said last. Reached only through `import()` (panelRegistry.tsx). */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { agentMark } from '../../../shared/agentNames';
import { agentModeSettingsOf, shownThreadsOf, type ChatThread } from '../../../shared/chat';
import { archivedChats, chatsUnder, chatToOpen, listRows, saidAt, searchRows, spokenFor, unreadChats, type ListRow as Row, type SubChats } from '../../../shared/chatList';
import { providerDisplayName } from '../../../shared/providers';
import { formatUsd } from '../../../shared/usageView';
import { agentMenu, goneMenu, KEPT_IN } from '../catalog/agentActions';
import { hasCliMode, startAgentInCell } from '../catalog/agentCells';
import { openAgentEditor } from '../catalog/agentEditorHost';
import { removeAgent, removeFromList } from '../catalog/agentRemoval';
import { displayNameOf } from '../catalog/newAgent';
import { openNewAgent, useFreeName, useNewAgent } from '../catalog/newAgentStore';
import { useI18n } from '../i18n';
import { ChannelDialog } from '../routines/ChannelDialog';
import { openChannel, removeChannel, useChannels } from '../routines/conductorStore';
import { openSettings } from '../settings/openSettings';
import { chooseAppMode } from '../shell/appModeActions';
import { getS, toast, useStore } from '../store';
import { useConfirm } from '../ui/ConfirmDialog';
import { openMenu } from '../ui/ContextMenu';
import { EmptyState } from '../ui/EmptyState';
import { Item } from '../ui/Item';
import { PanelList, PanelToolbar } from '../ui/Panel';
import { Problem } from '../ui/Problem';
import { SearchField } from '../ui/SearchField';
import { Skeleton } from '../ui/Skeleton';
import { Tabs } from '../ui/Tabs';
import type { MenuItem } from '../ui/types';
import { useWaitClock } from '../waitClock';
import { AgentAvatar, AgentAvatarPair, useAgentJob } from './AgentAvatar';
import { agentFileName, agentRefSlug, goneAgents, moodOf, nameOfAgent, useAgentDirectory, useIsDirectoryRead, useIsListComplete, type AgentSummary } from './agentDirectory';
import { closeGroup, editGroup, useAgentListUi } from './agentListUi';
import { useAgent, useAgentUi } from './agentUi';
import { ChatRow, faceMark, goToThread, SubChatRow, useSaid } from './ChatRows';
import { useTodayCost } from './ledgerCosts';
import { ListRow } from './ListRow';
import { useNeeds } from './needsFeed';
import { NeedsGroup } from './NeedsGroup';
import { newChat } from './newChatMenu';
import { openAgentSettings } from './openAgentSettings';
import { listThreads, initThreadIndex, useIndexState } from './threadIndex';
import { useStill } from './useStill';
import './agentList.css';

/** So many of those that need the user show; the others are one click away. */
const NEEDS_SHOWN = 5;

type Folds = Readonly<Record<string, boolean>>;

interface AgentRowsProps {
  projectId: string;
  row: Extract<Row<AgentSummary>, { kind: 'agent' }>;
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
  /** It was opened: only its chats show now. */
  onOpen: () => void;
}

function AgentRows({ projectId, row: { agent, chats }, mark, threads, now, isSearch, isStill, isOpen, onFold, onOpen }: AgentRowsProps) {
  const { tr, language } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const confirm = useConfirm();
  const job = useAgentJob(agent);
  const said = useSaid();
  const { agentRef, scope, builtin, ready, broken = false, gone = false, unknown = false } = agent;
  const isDraft = useAgentUi((ui) => ui.draft?.agentRef === agentRef);
  const visibleId = useAgentUi((ui) => ui.visibleThreadId);
  const [isOlderOpen, setOlderOpen] = useState(false);
  const [isArchiveOpen, setArchiveOpen] = useState(false);

  /** The chats as they stood before the pointer came. */
  const before = useRef<SubChats | null>(null);
  const under = isSearch ? { shown: chats, older: [] } : chatsUnder(chats, visibleId, isStill ? before.current : null);
  const { shown, older } = under;
  useLayoutEffect(() => {
    if (!isSearch) before.current = under;
  });
  const canFold = shown.length > 0 && !isSearch;
  const isUnfolded = isSearch || isOpen;
  const archived = canFold && isOpen ? archivedChats(projectId, agentRef, threads) : [];
  const listed = isUnfolded ? [...shown, ...(isOlderOpen ? older : [])] : [];
  const isVisibleHidden = chats.some((t) => t.id === visibleId) && !listed.some((t) => t.id === visibleId);

  const open = chats.filter((t) => !t.archived);
  const speaker = spokenFor(open);
  const spoken = speaker && said(speaker, threads);
  const state = broken ? 'Nie można użyć pliku agenta' : gone ? builtin ? 'Dostawca wyłączony' : 'Nie ma już tego agenta' : null;
  const line = spoken?.tone ? { text: spoken.words, tone: spoken.tone }
    : state ? { text: tr(state), tone: broken ? 'danger' as const : undefined }
      : spoken ? { text: spoken.words }
        : isSearch ? { text: tr('Nowy czat') }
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

  /** A second click on the agent whose chat is open changes nothing. */
  function openAgent(): void {
    onOpen();
    if (isDraft || chats.some((t) => t.id === visibleId)) return chooseAppMode('agent');
    const chat = chatToOpen(chats, shownThreadsOf(agentModeSettingsOf(getS().settings)));
    if (chat) goToThread(chat.id);
    else if (broken) openAgentEditor({ agentRef, projectId });
    else if (!gone) newChat(agentRef, projectId);
  }

  /** With the Delete key or the menu, when there is something to remove. */
  function remove(): void {
    if (gone) void removeFromList(agent, confirm);
    else if (!builtin && !broken) void removeAgent(agentRef, confirm);
  }

  function onKeyDown(e: KeyboardEvent<HTMLElement>): void {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Delete' && !e.repeat) {
      e.preventDefault();
      remove();
    } else if (canFold && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      onFold(e.key === 'ArrowRight');
    }
  }

  function menu(): MenuItem[] {
    if (gone) {
      return goneMenu({ builtin, hasChats: listThreads({ agentRef }).length > 0 }, { openSettings: () => openSettings('providers', { provider: agent.provider }), remove });
    }
    return [
      ...(broken ? [] : [{ id: 'new-chat', label: tr('Nowy czat'), icon: 'plus', testId: 'agent-menu-new-chat', onSelect: () => newChat(agentRef, projectId) } satisfies MenuItem]),
      ...agentMenu({ scope: scope ?? 'builtin', broken }, {
        open: () => openAgentSettings(agentRef, projectId),
        startInCell: hasCliMode(agent.provider) ? () => void startAgentInCell(agentRef, projectId) : undefined,
        duplicate: () => openAgentEditor({ duplicateOf: agentRef, projectId }),
        remove,
      }),
    ];
  }

  return (
    <>
      <ListRow
        aria-level={1}
        aria-expanded={canFold || isSearch && shown.length > 0 ? isUnfolded : undefined}
        testId={`agent-item-${agentRefSlug(agentRef)}`}
        media={<AgentAvatar agent={agent} mood={moodOf(open, agent)} size="md" mark={faceMark(spoken) ?? (broken ? 'error' : undefined)} />}
        name={agent.name}
        mark={mark}
        about={about}
        line={line}
        at={speaker ? saidAt(speaker) : 0}
        now={now}
        asks={spoken?.tone === 'attention'}
        unread={open.reduce((sum, t) => sum + t.unread, 0)}
        isWorking={spoken?.state === 'working'}
        selected={isDraft || isVisibleHidden}
        onClick={openAgent}
        onNewChat={broken || gone ? undefined : () => newChat(agentRef, projectId)}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu(e.clientX, e.clientY, menu());
        }}
        onKeyDown={onKeyDown}
      />
      {isUnfolded && shown.map((thread) => <SubChatRow key={thread.id} thread={thread} now={now} />)}
      {canFold && isOpen && older.length > 0 && (
        <FoldRow testId="thread-older-toggle" label={tr('Starsze ({count})', { count: older.length })} isOpen={isOlderOpen} onClick={() => setOlderOpen(!isOlderOpen)} />
      )}
      {canFold && isOpen && isOlderOpen && older.map((thread) => <SubChatRow key={thread.id} thread={thread} now={now} />)}
      {archived.length > 0 && (isOlderOpen || older.length === 0) && (
        <FoldRow testId="thread-archived-toggle" label={tr('Archiwum ({count})', { count: archived.length })} isOpen={isArchiveOpen} onClick={() => setArchiveOpen(!isArchiveOpen)} />
      )}
      {(isOlderOpen || older.length === 0) && isArchiveOpen && archived.map((thread) => <SubChatRow key={thread.id} thread={thread} now={now} level={3} />)}
    </>
  );
}

function FoldRow({ testId, label, isOpen, onClick }: { testId: string; label: string; isOpen: boolean; onClick: () => void }) {
  return <Item className="list-sub" aria-level={2} aria-expanded={isOpen} testId={testId} title={label} onClick={onClick} />;
}

function GroupRow({ row: { channel, chats }, threads, now }: { row: Extract<Row, { kind: 'group' }>; threads: readonly ChatThread[]; now: number }) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const said = useSaid();
  const agents = useAgentDirectory();
  const isComplete = useIsListComplete();
  const { leadAgentRef, projectId, name } = channel;
  const others = channel.memberAgentRefs.filter((ref) => ref !== leadAgentRef);
  const [lead, member] = [useAgent(leadAgentRef), useAgent(others[0] ?? leadAgentRef)];
  const isShown = useAgentUi((ui) => chats.some((t) => t.id === ui.visibleThreadId));
  const lost = isComplete ? [...new Set([leadAgentRef, ...others])].filter((ref) => !agents.some((a) => a.agentRef === ref && !a.broken)) : [];
  const speaker = spokenFor(chats);
  const spoken = speaker && said(speaker, threads);
  const words = !spoken ? [leadAgentRef, ...others].map(nameOfAgent).join(', ')
    : spoken.isMine || speaker.agentRef === leadAgentRef && 'key' in spoken ? spoken.words : `${nameOfAgent(speaker.agentRef)}: ${spoken.words}`;
  const text = lost.length > 0 && !spoken?.tone ? tr('Niedostępni agenci: {names}', { names: lost.map(nameOfAgent).join(', ') }) : words;

  function open(): void {
    // Nobody can start its chat: the user picks another lead.
    if (lost.includes(leadAgentRef) && !chats.some((t) => t.agentRef === leadAgentRef)) {
      toast(tr('Prowadzący tej grupy jest niedostępny. Wybierz innego.'));
      editGroup(projectId, channel);
      return;
    }
    chooseAppMode('agent');
    void openChannel(channel);
  }

  async function remove(): Promise<void> {
    const isSure = await confirm({
      title: tr('Usunąć grupę „{name}”?', { name }), message: tr('Jej czaty trafią do archiwum.'), confirmLabel: tr('Usuń'), tone: 'danger',
    });
    if (isSure) await removeChannel(channel);
  }

  return (
    <ListRow
      aria-level={1}
      testId={`channel-item-${channel.id}`}
      media={<AgentAvatarPair agents={[lead, member]} size="md" />}
      name={name}
      line={{ text, tone: spoken?.tone }}
      at={speaker ? saidAt(speaker) : 0}
      now={now}
      asks={spoken?.tone === 'attention'}
      unread={chats.find((t) => t.agentRef === leadAgentRef)?.unread}
      isWorking={spoken?.state === 'working'}
      selected={isShown}
      onClick={open}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, [
          { id: 'edit', label: tr('Edytuj'), icon: 'edit', testId: 'channel-menu-edit', onSelect: () => editGroup(projectId, channel) },
          { id: 'remove', label: tr('Usuń'), icon: 'trash', danger: true, testId: 'channel-menu-remove', onSelect: () => void remove() },
        ]);
      }}
    />
  );
}

/** The agent that is being made: how it will look here. */
function NewAgentRow({ now }: { now: number }) {
  const form = useNewAgent((s) => s.form);
  const freeName = useFreeName(form?.face ?? 'cat');
  if (!form) return null;
  return (
    <ListRow
      aria-level={1}
      testId="list-making-agent"
      media={<AgentAvatar agent={{ provider: 'claude', builtin: false, face: form.face, color: form.color }} size="md" />}
      name={displayNameOf(form.name, freeName, [])}
      line={form.purpose.trim() ? { text: form.purpose } : null}
      now={now}
      selected
      onClick={() => document.querySelector<HTMLElement>('[data-testid="agent-new-name"]')?.focus()}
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

function ProjectAgents({ projectId }: { projectId: string }) {
  const { tr } = useI18n();
  const agents = useAgentDirectory();
  const isDirectoryRead = useIsDirectoryRead();
  const isComplete = useIsListComplete();
  const indexState = useIndexState();
  const settings = useStore((st) => st.s.settings);
  const selected = useAgentUi((ui) => ui.selectedAgentRef);
  const draftRef = useAgentUi((ui) => (ui.draft?.projectId === projectId ? ui.draft.agentRef : null));
  const leaving = useAgentUi((ui) => ui.leavingAgents);
  const isSearchWanted = useAgentListUi((ui) => ui.isSearchWanted);
  const now = useWaitClock(true);
  const { isStill, stillProps } = useStill();
  const needs = useNeeds(isStill);
  const { threads } = needs;
  const channels = useChannels(projectId);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'all' | 'unread'>('all');
  const [open, setOpen] = useState<Folds>({});
  const search = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  /** The rows as they stood before the pointer came. */
  const order = useRef<readonly string[]>([]);
  /** The chats the tab of the unread showed since it was opened, in their order. */
  const kept = useRef<ReadonlySet<string>>(new Set());

  const isSearch = query.trim() !== '';
  const own = threads.filter((t) => t.projectId === projectId);
  // What the user archived of an agent that is gone is only searched for.
  const gone = isComplete ? goneAgents(isSearch ? own : own.filter((t) => !t.archived), agents, settings).filter((a) => !leaving.includes(a.agentRef)) : [];
  const listed = [...agents, ...gone];
  const isAll = tab === 'all' && !isSearch;
  const rows = isSearch ? searchRows({ projectId, agents: listed, threads, channels }, query)
    : listRows({ projectId, agents: listed, threads, channels, needs: needs.rows, draftRef, order: isStill ? order.current : null });
  const unread = unreadChats(projectId, threads, channels);
  const inTab = tab === 'unread' ? unreadChats(projectId, threads, channels, kept.current, isStill) : [];
  useLayoutEffect(() => {
    if (isAll && !isStill) order.current = rows.map((row) => row.id);
    kept.current = new Set(inTab.map((t) => t.id));
  });
  useEffect(() => {
    if (!isSearchWanted) return;
    search.current?.focus();
    useAgentListUi.setState({ isSearchWanted: false });
  }, [isSearchWanted]);

  const isMaking = useAgentUi((ui) => ui.newAgentIn === projectId);
  // The agent that is being made is the first row of the whole list.
  useLayoutEffect(() => {
    if (!isMaking) return;
    setQuery('');
    setTab('all');
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [isMaking]);

  const isReading = !isDirectoryRead || indexState === 'reading';
  const isSlow = useAfter(200, isReading && own.length === 0);
  const hasRows = rows.length > 0 || needs.rows.length > 0;
  const hasTools = hasRows || isSearch || tab === 'unread';

  const agentRows = rows.map((row) => (row.kind === 'group'
    ? <GroupRow key={row.id} row={row} threads={threads} now={now} />
    : (
      <AgentRows
        key={row.id}
        projectId={projectId}
        row={row}
        mark={agentMark(row.agent, agents, tr)}
        threads={threads}
        now={now}
        isSearch={isSearch}
        isStill={isStill}
        isOpen={open[row.id] ?? row.id === selected}
        onFold={(next) => setOpen((all) => ({ ...all, [row.id]: next }))}
        onOpen={() => setOpen({})}
      />
    )));
  const isFirst = isAll && !isMaking && isComplete && rows.length > 0 && !agents.some((a) => a.scope === 'unimux');

  return (
    <div ref={scroll} className="agent-list__scroll" data-panel-scroll="" aria-busy={isReading} {...stillProps}>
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
                  id: 'read', label: tr('Oznacz wszystkie jako przeczytane'), disabled: unread.length === 0, testId: 'list-mark-read',
                  onSelect: () => void window.mc.chat.markRead(unread.map((t) => t.id)).catch(() => toast(tr('Coś poszło nie tak'), 'error')),
                }]);
              }}
            >
              <Tabs
                ariaLabel={tr('Czaty')}
                value={tab}
                onChange={(id) => {
                  kept.current = new Set();
                  setTab(id === 'unread' ? 'unread' : 'all');
                }}
                tabs={[
                  { id: 'all', label: tr('Wszystkie'), testId: 'list-tab-all' },
                  { id: 'unread', label: tr('Nieprzeczytane'), badge: unread.length > 0 ? unread.length : undefined, testId: 'list-tab-unread' },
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
      {isAll && (hasRows || isMaking) && (
        <PanelList role="tree" ariaLabel={tr('Agenci')} className="agent-list__rows">
          {isMaking && <NewAgentRow now={now} />}
          <NeedsGroup needs={needs} now={now} limit={NEEDS_SHOWN} more={() => tr('Pokaż wszystkie')} />
          {agentRows}
          {isFirst && (
            <ListRow
              aria-level={1}
              className="is-quiet"
              testId="list-first-agent"
              media={<AgentAvatar agent={{ provider: 'claude', builtin: false, face: 'cat', color: 'var(--text-muted)' }} mood="asleep" size="md" />}
              name={tr('Utwórz pierwszego agenta')}
              now={now}
              onClick={() => openNewAgent(projectId)}
            />
          )}
        </PanelList>
      )}
      {isSearch && rows.length > 0 && <PanelList role="tree" ariaLabel={tr('Agenci')} className="agent-list__rows">{agentRows}</PanelList>}
      {!isSearch && inTab.length > 0 && (
        <PanelList role="tree" ariaLabel={tr('Nieprzeczytane')} className="agent-list__rows">
          {inTab.map((thread) => <ChatRow key={thread.id} thread={thread} hasTitle={inTab.some((t) => t !== thread && t.agentRef === thread.agentRef)} threads={threads} question={needs.questions.get(thread.id)} now={now} />)}
        </PanelList>
      )}
      {isSearch && rows.length === 0 && <EmptyState title={tr('Brak wyników')} />}
      {!isSearch && tab === 'unread' && inTab.length === 0 && <EmptyState title={tr('Wszystko przeczytane')} />}
      {isAll && isSlow && <div className="agent-list__reading"><Skeleton height={36} /><Skeleton height={36} /><Skeleton height={36} /></div>}
    </div>
  );
}

export function AgentList() {
  const projectId = useStore((st) => st.s.activeProjectId);
  const group = useAgentListUi((ui) => ui.group);
  useEffect(() => closeGroup, []);
  return (
    <div className="sidebar-content agent-list" data-testid="agent-list">
      {/* Without a project the middle asks for a folder. */}
      {projectId !== null && <ProjectAgents key={projectId} projectId={projectId} />}
      {group && <ChannelDialog projectId={group.projectId} channel={group.channel} onClose={closeGroup} />}
    </div>
  );
}
