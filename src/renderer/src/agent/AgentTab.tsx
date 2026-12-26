/** The tab `Agent` of the right panel: the settings of the agent in the chat in front. Reached only through `import()`. */
import { AgentSettingsPanel } from '../catalog/AgentSettingsPanel';
import { useAgentUi } from './agentUi';
import { useThread } from './threadIndex';

/** One of thread and draft is set while this shows. */
export default function AgentTab() {
  const thread = useThread(useAgentUi((ui) => ui.visibleThreadId)) ?? null;
  const draft = useAgentUi((ui) => ui.draft);
  return <AgentSettingsPanel thread={thread} draft={draft} />;
}
