/** The agents of the page: the user's own ones, and the ready ones to add. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentEntry } from '../../../../shared/catalog';
import { agentModeSettingsOf } from '../../../../shared/chat';
import type { ProviderView } from '../../../../shared/providers';
import { settingsSearchMatches } from '../../../../shared/settingsSearch';
import type { SkillEntry } from '../../../../shared/skills';
import { AgentAvatar } from '../../agent/AgentAvatar';
import { agentRefSlug, type AgentSummary } from '../../agent/agentDirectory';
import { useProviderViews, usualProvider } from '../../agent/providerReady';
import { askNewAgent, askNewChat } from '../../agent/wantedNewChat';
import { useI18n } from '../../i18n';
import { AgentPreview } from '../../starterGallery/AgentPreview';
import { STARTER_AGENTS } from '../../starterGallery/content/agents';
import { agentFrom } from '../../starterGallery/drafts';
import type { StarterAgent } from '../../starterGallery/types';
import { toast, useStore } from '../../store';
import { Clip } from '../../ui/Clip';
import { useConfirm } from '../../ui/ConfirmDialog';
import { openMenu } from '../../ui/ContextMenu';
import { EmptyState } from '../../ui/EmptyState';
import { Item } from '../../ui/Item';
import { MoreButton } from '../../ui/MoreButton';
import { agentMenu } from '../agentActions';
import { hasCliMode, startAgentInCell } from '../agentCells';
import { openAgentEditor } from '../agentEditorHost';
import { catalogAgents } from '../agentFeed';
import { removeAgent } from '../agentRemoval';
import { withBase } from '../newAgent';
import { failureText } from '../newAgentActions';
import { changeNewAgent, openNewAgent, useNewAgent } from '../newAgentStore';
import { addReadyAgent } from './addReadyAgent';
import { Lines, ReadyShelves, Shelf } from './ReadyCard';
import { focusCard, focusOn, useAdded, useRemoval, type TabView } from './useAdded';

const NEW = 'ready-new-agent';
const NO_VIEWS: readonly ProviderView[] = [];
const cardId = (agentRef: string): string => `ready-agent-${agentRefSlug(agentRef)}`;

/** The user's own agents and those of the project, in step with their files; `null` until the first answer. */
function useAgents(projectId: string | null): { agents: AgentEntry[] | null; failed: boolean; reload: () => void } {
  const [read, setRead] = useState<{ projectId: string | null; agents: AgentEntry[] | null; failed: boolean }>({ projectId, agents: null, failed: false });
  const [reads, setReads] = useState(0);
  useEffect(() => {
    /** An older answer that comes late is dropped. */
    let last = 0;
    const refresh = () => {
      const id = ++last;
      window.mc.catalog.list(projectId ?? undefined).then(
        (all) => { if (id === last) setRead({ projectId, agents: all.filter(({ scope }) => scope !== 'builtin'), failed: false }); },
        // The agents last read stay when the app does not answer.
        () => { if (id === last) setRead((now) => ({ ...now, failed: true })); },
      );
    };
    refresh();
    const off = window.mc.on('catalog:changed', refresh);
    return () => {
      last++;
      off();
    };
  }, [projectId, reads]);
  const reload = useCallback(() => setReads((n) => n + 1), []);
  // Until the new project answered, the agents of the one before are not its own.
  const agents = useMemo(() => read.agents?.filter((entry) => entry.projectId === null || entry.projectId === projectId) ?? null, [read, projectId]);
  return { agents, failed: read.failed, reload };
}

function AgentCard({ agent, projectId, onRemoved }: { agent: AgentSummary; projectId: string | null; onRemoved: () => void }) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const { agentRef, name, job, scope, provider, broken = false } = agent;
  const edit = projectId === null ? undefined : () => openAgentEditor({ agentRef, projectId });
  const remove = () => void removeAgent(agentRef, confirm).then((isGone) => { if (isGone) onRemoved(); });
  // Without a project there is no chat and no cell to go to.
  const menu = projectId === null ? [] : [
    ...(broken ? [] : [{ id: 'new-chat', label: tr('Nowy czat'), icon: 'compose' as const, testId: 'agent-menu-new-chat', onSelect: () => askNewChat(agentRef, projectId) }]),
    ...agentMenu({ scope: scope ?? 'unimux', broken }, {
      open: edit,
      startInCell: hasCliMode(provider) ? () => void startAgentInCell(agentRef, projectId) : undefined,
      duplicate: () => openAgentEditor({ duplicateOf: agentRef, projectId }),
      remove,
    }),
  ];
  const line = broken ? tr('Nie można użyć pliku agenta') : [...(scope === 'project' ? [tr('Ten projekt')] : []), ...(job ? [job] : [])].join(' · ');
  return (
    <Item
      density="card"
      keepsActions
      testId={cardId(agentRef)}
      media={<AgentAvatar agent={agent} size="list" />}
      title={<Clip>{name}</Clip>}
      description={line ? <Lines className={broken ? 'ready-own__trouble' : undefined}>{line}</Lines> : undefined}
      onClick={edit}
      onKeyDown={(e) => {
        // As in the list of agents.
        if (e.key !== 'Delete' || e.repeat || broken || projectId === null || e.target !== e.currentTarget) return;
        e.preventDefault();
        remove();
      }}
      onContextMenu={menu.length === 0 ? undefined : (e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, menu);
      }}
      actions={<MoreButton items={menu} label={`${tr('Więcej')}: ${name}`} testId={`ready-menu-${agentRefSlug(agentRef)}`} />}
    />
  );
}

interface AgentsTabProps { projectId: string | null; skills: readonly SkillEntry[] | null; query: string }

export function useAgentsTab({ projectId, skills, query }: AgentsTabProps): TabView {
  const { tr, language } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const views = useProviderViews() ?? NO_VIEWS;
  const { agents, failed, reload } = useAgents(projectId);
  const own = agents ?? [];
  const [added, note] = useAdded(agents && own.map(({ agentRef }) => agentRef));
  const [adding, setAdding] = useState<readonly string[]>([]);
  const [shown, setShown] = useState<{ item: StarterAgent; failure: string | null; entry?: AgentEntry } | null>(null);
  const [said, setSaid] = useState('');
  const isLive = useRef(true);
  useEffect(() => {
    isLive.current = true;
    return () => { isLive.current = false; };
  }, []);

  const { defaultPermission } = agentModeSettingsOf(settings);
  const mine = useMemo(() => catalogAgents(own, views, defaultPermission), [agents, views, defaultPermission]);
  // What was just added stands where it was pressed: twice on one page it would only push the cards away from under the pointer.
  const marked = Object.values(added);
  const found = mine.filter(({ agentRef, name, job }) => !marked.includes(agentRef) && settingsSearchMatches(`${name} ${job ?? ''}`, query));
  const refsOf = (some: readonly AgentSummary[]) => some.map(({ agentRef }) => agentRef);
  const noteRemoved = useRemoval(refsOf(mine), refsOf(found), (ref) => (ref === undefined ? focusOn(NEW) : focusCard(cardId(ref))));
  const ready = STARTER_AGENTS.filter((item) => (
    (item.id in added || adding.includes(item.id) || !agentFrom(item, own)) && settingsSearchMatches(`${tr(item.title)} ${tr(item.job)}`, query)
  ));

  /** Adds it as it is; `writes`: and goes on to its chat, unless the user left the page meanwhile. */
  async function add(item: StarterAgent, { isShown = false, writes = false } = {}): Promise<void> {
    if (adding.includes(item.id)) return;
    setAdding((now) => [...now, item.id]);
    const { entry, failure } = await addReadyAgent(item, { own, skills: skills ?? [], provider: usualProvider(views, settings.defaultProvider), views, language });
    setAdding((now) => now.filter((id) => id !== item.id));
    if (entry) {
      note(item.id, entry.agentRef);
      setSaid(`${tr('Dodano')}: ${tr(item.title)}`);
      setShown((now) => (now?.item === item ? { item, failure: null, entry } : now));
      if (writes && isLive.current) write(entry);
    } else if (failure) {
      const text = tr(failureText(failure));
      if (isShown && isLive.current) setShown((now) => (now?.item === item ? { item, failure: text } : now));
      else toast(text, 'error');
    }
  }
  function write(entry: AgentEntry): void {
    if (projectId === null) return;
    setShown(null);
    askNewChat(entry.agentRef, projectId);
  }
  /** Into the form of a new agent, where what the user typed before stays. */
  function change(item: StarterAgent): void {
    if (projectId === null) return;
    setShown(null);
    openNewAgent(projectId);
    const { form } = useNewAgent.getState();
    if (form) changeNewAgent(withBase(form, item, language));
  }

  return {
    primary: { label: tr('Nowy agent'), icon: 'plus', onClick: askNewAgent, testId: NEW },
    state: agents !== null ? null : failed ? { kind: 'error', onRetry: reload } : { kind: 'loading' },
    body: (
      <>
        {found.length > 0 && (
          <Shelf title={tr('Twoi agenci')} testId="ready-own-agents">
            {found.map((agent, at) => <AgentCard key={agent.agentRef} agent={agent} projectId={projectId} onRemoved={() => noteRemoved(agent.agentRef, at)} />)}
          </Shelf>
        )}
        <ReadyShelves items={ready} added={added} adding={adding} onShow={(item) => setShown({ item, failure: null })} onAdd={(item) => void add(item)} />
        {found.length === 0 && ready.length === 0 && <EmptyState title={tr('Brak wyników dla „{query}”', { query })} />}
      </>
    ),
    beside: (
      <>
        <span className="sr-only" role="status">{said}</span>
        {shown && (
          <AgentPreview
            item={shown.item}
            projectId={projectId}
            added={shown.entry ?? own.find(({ agentRef }) => agentRef === added[shown.item.id])}
            isBusy={adding.includes(shown.item.id)}
            failure={shown.failure}
            onAdd={(writes) => void add(shown.item, { isShown: true, writes })}
            onWrite={write}
            onChange={() => change(shown.item)}
            onClose={() => setShown(null)}
          />
        )}
      </>
    ),
  };
}
