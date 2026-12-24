/** The panel beside a chat: what is known about its thread, and the files, repository and Library next to it. */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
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
import { useAgent, useAgentUi, useDraftPermission, useIsChatInFront, type DraftThread, type RightPanelId } from './agentUi';
import { formatTokens } from './chatText';
import { threadCostText } from './costText';
import { focusComposer } from './focusComposer';
import { PERMISSION_LABELS } from './headerLogic';
import { closePanel } from './rightPanelActions';
import { CostLines } from './ThreadCost';
import { useThreadValue } from './threadStore';

const loadGitPanel = () => import('../components/GitPanel').then((m) => ({ default: m.GitPanel }));

type Row = [name: string, value: ReactNode];

function AgentDetails({ agentRef, permission, provider, model, more = [] }: { agentRef: string; permission: PermissionLevel | null; provider?: ProviderId; model: string | null; more?: Row[] }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const agent = useAgent(agentRef, provider);
  const rows: Row[] = [
    [tr('Agent'), agent.builtin ? tr('{name} (wbudowany)', { name: agent.name }) : agent.name],
    [tr('Czym się zajmuje'), agent.job],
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
  const cost = threadCostText(thread, language);
  return (
    <AgentDetails
      agentRef={thread.agentRef}
      permission={thread.permission}
      provider={thread.provider}
      model={thread.model ?? reported}
      more={[
        [tr('Tokeny'), thread.tokens && formatTokens(thread.tokens, language)],
        // All that the card in the head tells: a narrow head does not show the cost.
        [tr('Koszt'), cost && <div className="chat-details__cost" data-testid="chat-details-cost"><div>{cost}</div><CostLines threadId={thread.id} isPartial={thread.costPartial === true} /></div>],
        // Only an agent with a worktree of its own works somewhere else than in the project folder.
        [tr('Gałąź'), thread.worktree?.branch],
        [tr('Folder'), thread.worktree?.path],
      ]}
    />
  );
}

function DraftDetails({ draft }: { draft: DraftThread }) {
  return <AgentDetails agentRef={draft.agentRef} permission={useDraftPermission(draft)} model={draft.model} />;
}

const setChatCovered = (isChatCovered: boolean): void => useAgentUi.setState({ isChatCovered });

/** Whether the user is writing in the panel: a commit message, a prompt of the Library. */
function isTypingIn(panel: HTMLElement | null): boolean {
  const active = document.activeElement;
  return !!panel?.contains(active) && active!.closest('input, textarea, [contenteditable="true"]') !== null;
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
  useCoveringPane(side, panel === null || isLibraryMoved ? null : 'open', setChatCovered);
  // Over the chat in a narrow view, the panel gives way to a chat that was opened, but never takes away the field the user is
  // typing in. Behind another screen nothing tells whether it covers the chat, so this waits until the chat is back in front.
  const isChatWanted = useAgentUi((ui) => ui.isChatWanted);
  const isInFront = useIsChatInFront();
  useLayoutEffect(() => {
    if (!isChatWanted || !isInFront) return;
    useAgentUi.setState({ isChatWanted: false });
    if (isCovering(side.current) && !isTypingIn(side.current)) closePanel(focusComposer);
  }, [isChatWanted, isInFront]);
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
