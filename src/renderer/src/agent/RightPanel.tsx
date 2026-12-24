/** The panel beside a chat: what is known about its thread, and the files, repository and Library next to it. */
import { useEffect, useRef, type ReactNode } from 'react';
import type { ChatThread, PermissionLevel } from '../../../shared/chat';
import { providerDisplayName, type ProviderId } from '../../../shared/providers';
import { FilesPanel } from '../components/FilesPanel';
import { LazyScreen } from '../components/LazyScreen';
import { useFeature } from '../features';
import { useI18n } from '../i18n';
import { LibraryPanel } from '../library/LibraryPanel';
import { useStore } from '../store';
import { isCovering, PANE_CLOSE, useCoveringPane } from '../ui/coveringPane';
import { IconButton } from '../ui/IconButton';
import { Tabs, type TabDef } from '../ui/Tabs';
import { useAgent, useAgentUi, useDraftPermission, type DraftThread, type RightPanelId } from './agentUi';
import { formatTokens } from './chatText';
import { draftKey } from './composerContent';
import { threadCostText } from './costText';
import { focusComposer } from './focusComposer';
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

/** Closes the panel; `then` moves the focus in the next frame, when the chat is no longer under it. */
function closePanel(then: () => void): void {
  useAgentUi.setState({ rightPanel: null });
  requestAnimationFrame(then);
}

const focusSwitch = () => document.querySelector<HTMLElement>('[data-testid="chat-panel-toggle"]')?.focus();

/** One of `thread` and `draft` is set. */
export function RightPanel({ thread, draft }: { thread: ChatThread | null; draft: DraftThread | null }) {
  const { tr } = useI18n();
  const panel = useAgentUi((ui) => ui.rightPanel);
  const libraryOn = useFeature('library');
  const isColumnOpen = useStore((st) => st.s.libraryOpen);
  // The Library is one view: while its own column shows it (it also opens for a single item), it is not here.
  const isLibraryMoved = panel === 'library' && isColumnOpen;
  useEffect(() => { if (isLibraryMoved) useAgentUi.setState({ rightPanel: null }); }, [isLibraryMoved]);
  const side = useRef<HTMLElement>(null);
  useCoveringPane(side, panel === null || isLibraryMoved ? null : 'open');
  // Over the chat in a narrow view, the panel gives way when the user opens another chat.
  const chat = thread?.id ?? (draft && draftKey(draft));
  const lastChat = useRef(chat);
  useEffect(() => {
    if (lastChat.current === chat) return;
    lastChat.current = chat;
    if (isCovering(side.current)) closePanel(focusComposer);
  }, [chat]);
  if (panel === null || isLibraryMoved) return null;

  const tabs: (TabDef & { id: RightPanelId })[] = [
    { id: 'details', label: tr('Szczegóły') },
    { id: 'files', label: tr('Pliki') },
    { id: 'git', label: tr('Git') },
  ];
  if (libraryOn && !isColumnOpen) tabs.push({ id: 'library', label: tr('Biblioteka') });
  return (
    <aside ref={side} className="agent-side" data-testid="chat-right-panel" aria-label={tr('Szczegóły')}>
      <div className="agent-side__head">
        <Tabs ariaLabel={tr('Szczegóły')} value={panel} tabs={tabs} onChange={(id) => useAgentUi.setState({ rightPanel: id as RightPanelId })} />
        <IconButton {...PANE_CLOSE} icon="close" size="sm" label={tr('Zamknij szczegóły')} testId="chat-panel-close" onClick={() => closePanel(focusSwitch)} />
      </div>
      {panel === 'details' && (thread ? <ThreadDetails thread={thread} /> : draft && <DraftDetails draft={draft} />)}
      {panel === 'files' && <FilesPanel />}
      {panel === 'git' && <LazyScreen load={loadGitPanel} panel />}
      {panel === 'library' && <LibraryPanel onHide={() => closePanel(focusSwitch)} />}
    </aside>
  );
}
