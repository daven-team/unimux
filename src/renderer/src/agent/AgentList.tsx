/** The home panel of Agent mode: the agents of the project with their threads. Reached only through `import()` (panelRegistry.tsx). */
import { useState, type KeyboardEvent } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { providerDisplayName } from '../../../shared/providers';
import { formatUsd } from '../../../shared/usageView';
import { switchProject } from '../actions';
import { ProviderIcon } from '../components/ProviderIcons';
import { useI18n } from '../i18n';
import { openSettings } from '../settings/openSettings';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { Icon } from '../ui/Icon';
import { Item } from '../ui/Item';
import { PanelList, PanelToolbar } from '../ui/Panel';
import { SearchField } from '../ui/SearchField';
import { Select } from '../ui/Select';
import {
  agentRefSlug, agentStatus, searchAgents, threadGroups, useAgentDirectory, useIsDirectoryRead, useNewAgentHandler, type AgentThreads,
} from './agentDirectory';
import { openDraft, openThread, useAgentUi } from './agentUi';
import { useTodayCost } from './ledgerCosts';
import { useThreads } from './threadIndex';
import { StatusMark, UnreadBadge, useThreadTitle } from './threadMarks';
import './agentMode.css';

type Folds = Readonly<Record<string, boolean>>;

function ThreadRow({ thread, level, isMain = false }: { thread: ChatThread; level: 2 | 3; isMain?: boolean }) {
  const { tr } = useI18n();
  const title = useThreadTitle()(thread);
  const isSelected = useAgentUi((ui) => ui.visibleThreadId === thread.id);
  return (
    <Item
      className={`agent-list__level-${level}`}
      aria-level={level}
      testId={`thread-item-${thread.id}`}
      title={<span title={isMain ? `${title}\n${tr('Wątek główny')}` : title}>{title}</span>}
      meta={<><StatusMark status={agentStatus([thread])} /><UnreadBadge count={thread.unread} /></>}
      selected={isSelected}
      onClick={() => openThread(thread.id)}
    />
  );
}

interface AgentRowsProps {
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

const openThreads = ({ main, side }: AgentThreads): ChatThread[] => (main ? [main, ...side] : side);

function AgentRows({ row, found, isSearch, isOpen, onFold, isArchiveOpen, onFoldArchive }: AgentRowsProps) {
  const { agent, main } = row;
  const { archived } = found;
  const { tr, language } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const isDraft = useAgentUi((ui) => ui.draft?.agentRef === agent.agentRef);
  const threads = openThreads(found);
  const isVisibleHidden = useAgentUi((ui) => openThreads(row).some((t) => t.id === ui.visibleThreadId && !(isOpen && threads.includes(t))));
  const hasThreads = threads.length > 0 || archived.length > 0;
  // The results of a search stay open.
  const canFold = hasThreads && !isSearch;
  const status = agentStatus(openThreads(row));
  const about = agent.builtin
    ? tr('{name} (wbudowany)', { name: agent.name })
    : `${agent.name}\n${tr('Własny agent, działa na: {provider}', { provider: providerDisplayName(agent.provider, settings) })}`;
  const today = formatUsd(useTodayCost(agent.agentRef), language);

  function onKeyDown(e: KeyboardEvent<HTMLElement>): void {
    if (!canFold || e.target !== e.currentTarget || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
    e.preventDefault();
    onFold(e.key === 'ArrowRight');
  }

  return (
    <>
      <Item
        aria-level={1}
        aria-expanded={hasThreads ? isOpen : undefined}
        testId={`agent-item-${agentRefSlug(agent.agentRef)}`}
        media={(
          <>
            {/* The arrow keys fold the row too, and `aria-expanded` tells its state. */}
            <span className="agent-list__chevron" aria-hidden="true" onClick={canFold ? (e) => { e.stopPropagation(); onFold(!isOpen); } : undefined}>
              {canFold && <Icon name={isOpen ? 'chevron-down' : 'chevron-right'} size={12} />}
            </span>
            <ProviderIcon provider={agent.provider} />
          </>
        )}
        title={today === null
          ? <span title={about}>{agent.name}</span>
          : <span title={`${about}\n${tr('Dzisiaj: {cost}', { cost: today })}`} data-testid={`agent-today-${agentRefSlug(agent.agentRef)}`}>{agent.name}</span>}
        meta={<StatusMark status={status === 'idle' && !agent.ready ? 'notReady' : status} />}
        selected={isDraft || isVisibleHidden}
        onClick={() => {
          onFold(true);
          if (main) openThread(main.id);
          else openDraft(agent.agentRef);
        }}
        onKeyDown={onKeyDown}
      />
      {isOpen && threads.map((thread) => <ThreadRow key={thread.id} thread={thread} level={2} isMain={thread === main} />)}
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
  const newAgent = useNewAgentHandler();
  const threads = useThreads({ projectId, includeArchived: true });
  const selected = useAgentUi((ui) => ui.selectedAgentRef);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Folds>({});
  const [openArchives, setOpenArchives] = useState<Folds>({});

  const isSearch = query.trim() !== '';
  const rows = agents.map((agent) => ({ agent, ...threadGroups(threads, agent.agentRef, projectId) }));
  const results = searchAgents(rows, query);
  const target = agents.find((a) => a.agentRef === selected) ?? agents[0];

  return (
    <>
      <PanelToolbar className="agent-list__tools">
        <Select className="agent-list__project" testId="agent-project" aria-label={tr('Projekt')} value={projectId} onChange={(e) => switchProject(e.target.value)}>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        <SearchField className="agent-list__search" testId="agent-search" value={query} onChange={setQuery} placeholder={tr('Szukaj agentów i wątków')} aria-label={tr('Szukaj agentów i wątków')} />
      </PanelToolbar>
      {results.length > 0 ? (
        <PanelList role="tree" ariaLabel={tr('Agenci')}>
          {results.map((found) => {
            const { agentRef } = found.agent;
            return (
              <AgentRows
                key={agentRef}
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
      <div className="agent-list__foot">
        <Button variant="ghost" size="sm" testId="thread-new" disabled={!target} title={target?.name} onClick={() => openDraft(target.agentRef)}>{tr('+ Nowy wątek')}</Button>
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
      {projectId === null ? <EmptyState title={tr('Najpierw dodaj projekt')} /> : <ProjectAgents projectId={projectId} />}
    </div>
  );
}
