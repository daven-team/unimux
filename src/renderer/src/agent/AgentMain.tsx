// The main area of Agent mode (1.3.0). A placeholder until plan 06 mounts the chat here; it is reached only through
// `import()` (shell/AgentWorkspace.tsx), so a user who never switches to Agent mode loads none of it.
import { useI18n } from '../i18n';
import { EmptyState } from '../ui/EmptyState';

export function AgentMain() {
  const { tr } = useI18n();
  return (
    <div className="shell-agent-main" data-testid="agent-main">
      <EmptyState icon="chat" title={tr('Tryb Agent')} description={tr('Tu pojawią się rozmowy z agentami.')} />
    </div>
  );
}
