/** The panel beside a chat: what is known about its thread, and the files, repository and Library next to it. */
import { useEffect, type ReactNode } from 'react';
import type { ChatThread, PermissionLevel } from '../../../shared/chat';
import { providerDisplayName, type ProviderId } from '../../../shared/providers';
import { FilesPanel } from '../components/FilesPanel';
import { LazyScreen } from '../components/LazyScreen';
import { useFeature } from '../features';
import { useI18n } from '../i18n';
import { LibraryPanel } from '../library/LibraryPanel';
import { useStore } from '../store';
import { Tabs, type TabDef } from '../ui/Tabs';
import { useAgent, useAgentUi, useDraftPermission, type DraftThread, type RightPanelId } from './agentUi';
import { formatTokens } from './chatText';
import { threadCostText } from './costText';
import { PERMISSION_LABELS } from './headerLogic';
import { useThreadValue } from './threadStore';

const loadGitPanel = () => import('../components/GitPanel').then((m) => ({ default: m.GitPanel }));

type Row = [name: string, value: ReactNode];

function AgentDetails({ agentRef, permission, provider, model, more = [] }: { agentRef: string; permission: PermissionLevel | null; provider?: ProviderId; model: string | null; more?: Row[] }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const agent = useAgent(agentRef, provider);
  const rows: Row[] = [
    [tr('Agent'), agent.builtin ? tr('{name} (wbudowany)', { name: agent.name }) : agent.name],
    [tr('Dostawca'), agent.builtin ? null : providerDisplayName(agent.provider, settings)],
    [tr('Model'), model],
    [tr('Uprawnienia'), permission && tr(PERMISSION_LABELS[permission])],
    ...more,
  ];
  return (
    <dl className="chat-details">
      {rows.filter(([, value]) => value).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
    </dl>
  );
}

function ThreadDetails({ thread }: { thread: ChatThread }) {
  const { tr, language } = useI18n();
  // What the provider runs when the thread chose no model.
  const reported = useThreadValue(thread.id, (m) => m.model);
  return (
    <AgentDetails
      agentRef={thread.agentRef}
      permission={thread.permission}
      provider={thread.provider}
      model={thread.model ?? reported}
      more={[
        [tr('Tokeny'), thread.tokens && formatTokens(thread.tokens, language)],
        [tr('Koszt'), threadCostText(thread, language)],
      ]}
    />
  );
}

function DraftDetails({ draft }: { draft: DraftThread }) {
  return <AgentDetails agentRef={draft.agentRef} permission={useDraftPermission(draft)} model={draft.model} />;
}

/** One of `thread` and `draft` is set. */
export function RightPanel({ thread, draft }: { thread: ChatThread | null; draft: DraftThread | null }) {
  const { tr } = useI18n();
  const panel = useAgentUi((ui) => ui.rightPanel);
  const libraryOn = useFeature('library');
  const isColumnOpen = useStore((st) => st.s.libraryOpen);
  // The Library is one view: while its own column shows it (it also opens for a single item), it is not here.
  const isLibraryMoved = panel === 'library' && isColumnOpen;
  useEffect(() => { if (isLibraryMoved) useAgentUi.setState({ rightPanel: null }); }, [isLibraryMoved]);
  if (panel === null || isLibraryMoved) return null;

  const tabs: (TabDef & { id: RightPanelId })[] = [
    { id: 'details', label: tr('Szczegóły') },
    { id: 'files', label: tr('Pliki') },
    { id: 'git', label: tr('Git') },
  ];
  if (libraryOn && !isColumnOpen) tabs.push({ id: 'library', label: tr('Biblioteka') });
  return (
    <aside className="agent-side" data-testid="chat-right-panel" aria-label={tr('Szczegóły')}>
      <Tabs ariaLabel={tr('Szczegóły')} value={panel} tabs={tabs} onChange={(id) => useAgentUi.setState({ rightPanel: id as RightPanelId })} />
      {panel === 'details' && (thread ? <ThreadDetails thread={thread} /> : draft && <DraftDetails draft={draft} />)}
      {panel === 'files' && <FilesPanel />}
      {panel === 'git' && <LazyScreen load={loadGitPanel} panel />}
      {panel === 'library' && <LibraryPanel onHide={() => useAgentUi.setState({ rightPanel: null })} />}
    </aside>
  );
}
