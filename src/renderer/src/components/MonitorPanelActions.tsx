/** The "..." of the Monitor's head: stopping what agents started, where the running agents are. */
import { useI18n } from '../i18n';
import { useFeature } from '../features';
import { stopAllAgents } from '../routines/StopAllAgents';
import { requestConfirm } from '../ui/ConfirmDialog';
import { MoreButton } from '../ui/MoreButton';

export function MonitorPanelActions() {
  const { tr } = useI18n();
  if (!useFeature('agentMode')) return null;
  return (
    <MoreButton size="sm" testId="monitor-more" items={[
      { id: 'stop-agents', label: tr('Zatrzymaj agentów uruchomionych przez agentów') + '…', icon: 'stop', onSelect: () => void stopAllAgents(requestConfirm) },
    ]} />
  );
}
