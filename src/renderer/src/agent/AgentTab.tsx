/** The tab `Agent` of the right panel: what is known about the chat in front and its agent. Reached only through `import()`. */
import type { ReactNode } from 'react';
import type { ChatThread, PermissionLevel } from '../../../shared/chat';
import { providerDisplayName, type ProviderId } from '../../../shared/providers';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { useAgent, useAgentUi, useDraftPermission, type DraftThread } from './agentUi';
import { formatTokens } from './chatText';
import { threadCostText } from './costText';
import { PERMISSION_LABELS } from './headerLogic';
import { CostLines } from './ThreadCost';
import { useThread } from './threadIndex';
import { useThreadValue } from './threadStore';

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

/** One of `thread` and `draft` is set while this shows. */
export default function AgentTab() {
  const thread = useThread(useAgentUi((ui) => ui.visibleThreadId));
  const draft = useAgentUi((ui) => ui.draft);
  if (thread) return <ThreadDetails thread={thread} />;
  return draft && <DraftDetails draft={draft} />;
}
