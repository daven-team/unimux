/** The tab `Agent` of the right panel: what is known about the chat in front and its agent. Reached only through `import()`. */
import type { ReactNode } from 'react';
import type { ChatThread, ModelChoice, PermissionLevel } from '../../../shared/chat';
import { providerDisplayName, type ProviderId } from '../../../shared/providers';
import { useI18n } from '../i18n';
import { useModelWords } from '../models/ModelPicker';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { useAgent, useAgentUi, useDraftChoice, useDraftPermission, type DraftThread } from './agentUi';
import { formatTokens } from './chatText';
import { threadCostText } from './costText';
import { agentTransportOf } from './composerLogic';
import { copyDiagnostics } from './diagnostics';
import { levelOn, PERMISSION_LABELS } from './headerLogic';
import { deleteMedia } from './mediaSpace';
import { CostLines } from './ThreadCost';
import { useThread } from './threadIndex';
import { useThreadValue } from './threadStore';

type Row = [name: string, value: ReactNode];

function AgentDetails({ agentRef, permission, provider, choice, reported, more = [] }: { agentRef: string; permission: PermissionLevel | null; provider?: ProviderId; choice: ModelChoice; reported?: string | null; more?: Row[] }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const agent = useAgent(agentRef, provider);
  const runsOn = provider ?? agent.provider;
  const { name, effort } = useModelWords(runsOn, choice, reported);
  const rows: Row[] = [
    [tr('Czym się zajmuje'), agent.job],
    [tr('Dostawca'), agent.builtin ? null : providerDisplayName(runsOn, settings)],
    [tr('Model'), effort ? `${name} · ${effort}` : name],
    [tr('Uprawnienia'), permission && tr(PERMISSION_LABELS[levelOn(agentTransportOf(runsOn), permission)])],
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
    <>
      <AgentDetails
        agentRef={thread.agentRef}
        permission={thread.permission}
        provider={thread.provider}
        choice={{ model: thread.model, effort: thread.effort ?? null }}
        reported={reported}
        more={[
          [tr('Tokeny'), thread.tokens && formatTokens(thread.tokens, language)],
          [tr('Koszt'), cost && <div className="chat-details__cost" data-testid="chat-details-cost"><div>{cost}</div><CostLines threadId={thread.id} isPartial={thread.costPartial === true} /></div>],
          // Only an agent with a worktree of its own works somewhere else than in the project folder.
          [tr('Gałąź'), thread.worktree?.branch],
          [tr('Folder'), thread.worktree?.path],
        ]}
      />
      <div className="chat-details__more">
        <Button variant="ghost" size="sm" icon="copy" testId="chat-diagnostics" onClick={() => void copyDiagnostics(thread.id)}>{tr('Kopiuj diagnostykę')}</Button>
        <Button variant="ghost" size="sm" icon="trash" testId="chat-delete-media" onClick={() => void deleteMedia(thread.id)}>{tr('Usuń obrazy i pliki tego czatu')}</Button>
      </div>
    </>
  );
}

function DraftDetails({ draft }: { draft: DraftThread }) {
  return <AgentDetails agentRef={draft.agentRef} provider={draft.provider} permission={useDraftPermission(draft)} choice={useDraftChoice(draft)} />;
}

/** One of `thread` and `draft` is set while this shows. */
export default function AgentTab() {
  const thread = useThread(useAgentUi((ui) => ui.visibleThreadId));
  const draft = useAgentUi((ui) => ui.draft);
  if (thread) return <ThreadDetails thread={thread} />;
  return draft && <DraftDetails draft={draft} />;
}
