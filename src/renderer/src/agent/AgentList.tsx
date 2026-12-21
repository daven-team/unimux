// The home panel of Agent mode's rail (1.3.0): the agents and their conversations. A placeholder until plan 06 fills it;
// it is reached only through `import()` (panelRegistry.tsx), so a user who never switches to Agent mode loads none of it.
import { useI18n } from '../i18n';
import { EmptyState } from '../ui/EmptyState';

export function AgentList() {
  const { tr } = useI18n();
  return (
    <div className="shell-agent-list" data-testid="agent-list">
      <EmptyState icon="chat" title={tr('Tryb Agent')} description={tr('Tu pojawią się rozmowy z agentami.')} />
    </div>
  );
}
