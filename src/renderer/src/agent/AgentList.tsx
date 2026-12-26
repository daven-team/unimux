/** The home panel of Agent mode: the agents of the project with their threads. Reached only through `import()` (panelRegistry.tsx). */
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { agentMark } from '../../../shared/agentNames';
import type { ChatThread } from '../../../shared/chat';
import { providerDisplayName } from '../../../shared/providers';
import { formatUsd } from '../../../shared/usageView';
import { createProject, switchProject } from '../actions';
import { agentMenu, copyAgent, goneMenu, KEPT_IN } from '../catalog/agentActions';
import { hasCliMode, startAgentInCell } from '../catalog/agentCells';
import { openAgentEditor } from '../catalog/agentEditorHost';
import { removeAgent, removeFromList } from '../catalog/agentRemoval';
import { useI18n } from '../i18n';
import { ConductorChannelsSection } from '../routines/ConductorView';
import { openSettings } from '../settings/openSettings';
import { openGallery } from '../starterGallery/openGallery';
import { useStore } from '../store';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/ConfirmDialog';
import { openMenu } from '../ui/ContextMenu';
import { EmptyState } from '../ui/EmptyState';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Item } from '../ui/Item';
import { PanelList, PanelToolbar } from '../ui/Panel';
import { SearchField } from '../ui/SearchField';
import { Select } from '../ui/Select';
import {
  agentFileName, agentRefSlug, agentStatus, goneAgents, moodOf, searchAgents, threadGroups, useAgentDirectory, useIsDirectoryRead, useIsListComplete, useNewAgentHandler,
  type AgentSummary, type AgentThreads,
} from './agentDirectory';
import { AgentAvatar, useAgentJob } from './AgentAvatar';
import { openDraft, openThread, renameThread, useAgentUi } from './agentUi';
import { useTodayCost } from './ledgerCosts';
import { openAgentSettings } from './openAgentSettings';
import { RenameField } from './RenameField';
import { listThreads, useThreads } from './threadIndex';
import { StatusMark, UnreadBadge, useThreadTitle } from './threadMarks';
import { archiveItem } from './threadMenu';
import './agentList.css';

type Folds = Readonly<Record<string, boolean>>;

/** `isMain`: a click on the agent opens it, so it stands before the newer ones. */
function ThreadRow({ thread, level, isMain = false }: { thread: ChatThread; level: 2 | 3; isMain?: boolean }) {
  const { tr } = useI18n();
  const title = useThreadTitle()(thread);
  const isSelected = useAgentUi((ui) => ui.visibleThreadId === thread.id);
  const row = useRef<HTMLDivElement>(null);
  const [isRenaming, setRenaming] = useState(false);
  return (
    <Item
      ref={row}
      className={`agent-list__level-${level}`}
      aria-level={level}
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
        : <span title={title}>{title}</span>}
      meta={<>{isMain && !isRenaming && <Badge title={tr('Wątek główny: otwiera go kliknięcie agenta.')}>{tr('główny')}</Badge>}<StatusMark status={agentStatus([thread])} threads={[thread]} /><UnreadBadge count={thread.unread} /></>}
      selected={isSelected}
      onClick={() => openThread(thread.id)}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, [
          { id: 'rename', label: tr('Zmień nazwę'), icon: 'edit', testId: 'thread-menu-rename', onSelect: () => setRenaming(true) },
          archiveItem(thread),
        ]);
      }}
    />
  );
}

/** Tells agents of the same name apart; an agent with a name of its own says where it is in its tooltip only. */
function MarkBadge({ mark, agent: { agentRef, name, scope } }: { mark: string; agent: AgentSummary }) {
  const { tr } = useI18n();
  const file = agentFileName(agentRef);
  const label = [...(file === name ? [] : [file]), ...(scope ? [tr(KEPT_IN[scope])] : [])].join(', ');
  return <Badge className="agent-list__mark" role="img" aria-label={label} title={label}>{mark}</Badge>;
}

interface AgentRowsProps {
  projectId: string;
  /** Tells it from another agent of the list with the same name. */
  mark: string | null;
  /** The agent with all its threads: what its own row says and opens. */
  row: AgentThreads;
  /** The same agent with the threads to list; a search leaves some out. */
  found: AgentThreads;
  isSearch: boolean;
  isOpen: boolean;
  onFold: (open: boolean) => void;
  isArchiveOpen: boolean;
  onFoldArchive: (open: boolean) => void;
}

/** The row of the agent before `row`, else of the one after it. */
function nextAgentRow(row: HTMLElement): HTMLElement | undefined {
  const rows = [...row.parentElement?.querySelectorAll<HTMLElement>('[aria-level="1"]') ?? []];
  const at = rows.indexOf(row);
  return rows[at - 1] ?? rows[at + 1];
}

const openThreads = ({ main, side }: AgentThreads): ChatThread[] => (main ? [main, ...side] : side);

function AgentRows({ projectId, mark, row, found, isSearch, isOpen, onFold, isArchiveOpen, onFoldArchive }: AgentRowsProps) {
  const { agent, main } = row;
  const { archived } = found;
  const { tr, language } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const confirm = useConfirm();
  const { agentRef, scope, broken = false, gone = false } = agent;
  const isDraft = useAgentUi((ui) => ui.draft?.agentRef === agentRef);
  const threads = openThreads(found);
  const isVisibleHidden = useAgentUi((ui) => openThreads(row).some((t) => t.id === ui.visibleThreadId && !(isOpen && threads.includes(t))));
  const hasThreads = threads.length > 0 || archived.length > 0;
  // The results of a search stay open.
  const canFold = hasThreads && !isSearch;
  const status = agentStatus(openThreads(row));
  const ownJob = useAgentJob(agent);
  // Every built-in agent does anything: a line about it would tell none from another.
  const job = gone ? tr(agent.builtin ? 'Dostawca wyłączony' : 'Nie ma już tego agenta') : agent.builtin ? '' : ownJob;
  const about = agent.builtin && !gone
    ? tr('{name} (wbudowany)', { name: agent.name })
    : [
      agent.name,
      ...(agentFileName(agentRef) !== agent.name ? [agentFileName(agentRef)] : []),
      ...(job ? [job] : []),
      ...(broken || gone ? [] : [tr('Własny agent, działa na: {provider}', { provider: providerDisplayName(agent.provider, settings) })]),
      ...(scope === 'user' || scope === 'project' ? [tr(KEPT_IN[scope])] : []),
    ].join('\n');
  const today = formatUsd(useTodayCost(agentRef), language);
  const item = useRef<HTMLDivElement>(null);
  // The row of a removed agent would take the focus with it. A layout effect ends while the row is still in the page.
  useLayoutEffect(() => {
    const el = item.current;
    return () => { if (el && el === document.activeElement) nextAgentRow(el)?.focus(); };
  }, []);

  /** With the Delete key or the menu, when there is something to remove. */
  function remove(): void {
    if (gone) void removeFromList(agent, confirm);
    else if (!agent.builtin && !broken) void removeAgent(agentRef, confirm);
  }

  function onKeyDown(e: KeyboardEvent<HTMLElement>): void {
    if (e.key === 'Delete' && e.target === e.currentTarget && !e.repeat) {
      e.preventDefault();
      remove();
      return;
    }
    if (!canFold || e.target !== e.currentTarget || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
    e.preventDefault();
    onFold(e.key === 'ArrowRight');
  }

  function onContextMenu(e: MouseEvent): void {
    e.preventDefault();
    if (gone) {
      return openMenu(e.clientX, e.clientY, goneMenu({ builtin: agent.builtin, hasChats: listThreads({ agentRef }).length > 0 }, {
        openSettings: () => openSettings('providers', { provider: agent.provider }), remove,
      }));
    }
    openMenu(e.clientX, e.clientY, agentMenu({ scope: scope ?? 'builtin', broken }, {
      open: () => openAgentSettings(agentRef, projectId),
      startInCell: hasCliMode(agent.provider) ? () => void startAgentInCell(agentRef, projectId) : undefined,
      duplicate: () => openAgentEditor({ duplicateOf: agentRef, projectId }),
      copyTo: (to) => void copyAgent(agentRef, to, projectId, confirm),
      remove,
    }));
  }

  return (
    <>
      <Item
        ref={item}
        aria-level={1}
        aria-expanded={hasThreads ? isOpen : undefined}
        testId={`agent-item-${agentRefSlug(agentRef)}`}
        media={(
          <>
            {/* The arrow keys fold the row too, and `aria-expanded` tells its state. */}
            <span className="agent-list__chevron" aria-hidden="true" onClick={canFold ? (e) => { e.stopPropagation(); onFold(!isOpen); } : undefined}>
              {canFold && <Icon name={isOpen ? 'chevron-down' : 'chevron-right'} size={12} />}
            </span>
            <AgentAvatar agent={agent} mood={moodOf(openThreads(row), agent)} />
          </>
        )}
        title={today === null
          ? <span title={about}>{agent.name}</span>
          : <span title={`${about}\n${tr('Dzisiaj: {cost}', { cost: today })}`} data-testid={`agent-today-${agentRefSlug(agentRef)}`}>{agent.name}</span>}
        description={mark === null
          ? job || undefined
          : <span className="agent-list__about"><MarkBadge mark={mark} agent={agent} />{job && <span className="agent-list__job">{job}</span>}</span>}
        meta={<StatusMark status={status !== 'idle' ? status : broken ? 'broken' : agent.ready || gone || agent.unknown ? 'idle' : 'notReady'} threads={openThreads(row)} />}
        selected={isDraft || isVisibleHidden}
        onClick={() => {
          onFold(true);
          if (main) openThread(main.id);
          else if (broken) openAgentEditor({ agentRef, projectId });
          else if (!gone) openDraft(agentRef);
        }}
        onContextMenu={onContextMenu}
        onKeyDown={onKeyDown}
      />
      {isOpen && threads.map((thread) => <ThreadRow key={thread.id} thread={thread} level={2} isMain={thread === main && row.side.length > 0} />)}
      {isOpen && archived.length > 0 && (
        <Item
          className="agent-list__level-2 agent-list__archive"
          aria-level={2}
          aria-expanded={isArchiveOpen}
          testId="thread-archived-toggle"
          title={tr('Zarchiwizowane ({count})', { count: archived.length })}
          meta={<Icon name={isArchiveOpen ? 'chevron-down' : 'chevron-right'} size={12} />}
          onClick={() => onFoldArchive(!isArchiveOpen)}
        />
      )}
      {isOpen && isArchiveOpen && archived.map((thread) => <ThreadRow key={thread.id} thread={thread} level={3} />)}
    </>
  );
}

function ProjectAgents({ projectId }: { projectId: string }) {
  const { tr } = useI18n();
  const projects = useStore((st) => st.s.projects);
  const agents = useAgentDirectory();
  const isRead = useIsDirectoryRead();
  const isComplete = useIsListComplete();
  const settings = useStore((st) => st.s.settings);
  const newAgent = useNewAgentHandler();
  const threads = useThreads({ projectId, includeArchived: true });
  const selected = useAgentUi((ui) => ui.selectedAgentRef);
  const leaving = useAgentUi((ui) => ui.leavingAgents);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Folds>({});
  const [openArchives, setOpenArchives] = useState<Folds>({});

  const isSearch = query.trim() !== '';
  // What the user archived of an agent that is gone is only searched for.
  const kept = isSearch ? threads : threads.filter((t) => !t.archived);
  const listed = isComplete ? [...agents, ...goneAgents(kept, agents, settings).filter((a) => !leaving.includes(a.agentRef))] : agents;
  const rows = listed.map((agent) => ({ agent, ...threadGroups(threads, agent.agentRef, projectId) }));
  const results = searchAgents(rows, query);
  const target = agents.find((a) => a.agentRef === selected) ?? agents[0];

  return (
    <>
      <PanelToolbar className="agent-list__tools">
        <Select className="agent-list__project" testId="agent-project" aria-label={tr('Projekt')} value={projectId} onChange={(e) => switchProject(e.target.value)}>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        <SearchField className="agent-list__search" testId="agent-search" value={query} onChange={setQuery} placeholder={tr('Szukaj agentów i wątków')} aria-label={tr('Szukaj agentów i wątków')} />
        <IconButton icon="layout" size="sm" label={tr('Galeria')} testId="agent-gallery" onClick={() => openGallery('agents')} />
      </PanelToolbar>
      {results.length > 0 ? (
        <PanelList role="tree" ariaLabel={tr('Agenci')}>
          {results.map((found) => {
            const { agentRef } = found.agent;
            return (
              <AgentRows
                key={agentRef}
                projectId={projectId}
                mark={agentMark(found.agent, agents, tr)}
                row={rows.find((row) => row.agent === found.agent) ?? found}
                found={found}
                isSearch={isSearch}
                isOpen={isSearch || (open[agentRef] ?? agentRef === selected)}
                onFold={(next) => setOpen((all) => ({ ...all, [agentRef]: next }))}
                isArchiveOpen={openArchives[agentRef] ?? isSearch}
                onFoldArchive={(next) => setOpenArchives((all) => ({ ...all, [agentRef]: next }))}
              />
            );
          })}
        </PanelList>
      ) : (
        <div className="agent-list__none" aria-busy={!isRead}>
          {agents.length > 0 && <EmptyState title={tr('Brak wyników')} />}
          {agents.length === 0 && isRead && (
            <EmptyState title={tr('Żaden dostawca nie jest włączony')} actions={<Button onClick={() => openSettings('providers')}>{tr('Ustawienia')}</Button>} />
          )}
        </div>
      )}
      {isRead && !isSearch && agents.length > 0 && agents.every((agent) => agent.builtin) && (
        <div className="agent-list__first" data-testid="agent-list-first">
          <span>{tr('Nie masz jeszcze własnych agentów.')}</span>
          <Button variant="link" size="sm" testId="agent-first-gallery" onClick={() => openGallery('agents')}>{tr('Wybierz gotowego z galerii')}</Button>
        </div>
      )}
      <ConductorChannelsSection projectId={projectId} />
      <div className="agent-list__foot">
        <Button variant="ghost" size="sm" testId="thread-new" disabled={!target || target.broken} title={target?.name} onClick={() => openDraft(target.agentRef)}>{tr('+ Nowy wątek')}</Button>
        {newAgent && <Button variant="ghost" size="sm" testId="agent-new" onClick={newAgent}>{tr('+ Nowy agent')}</Button>}
      </div>
    </>
  );
}

export function AgentList() {
  const { tr } = useI18n();
  const projectId = useStore((st) => st.s.activeProjectId);
  return (
    <div className="sidebar-content agent-list" data-testid="agent-list">
      {projectId === null
        ? <EmptyState title={tr('Najpierw dodaj projekt')} actions={<Button size="sm" icon="plus" testId="agent-list-add-project" onClick={() => void createProject()}>{tr('Nowy projekt')}</Button>} />
        : <ProjectAgents projectId={projectId} />}
    </div>
  );
}
