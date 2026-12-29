/** What a chat with the agent does when a usage limit ends its turn. */
import { useI18n } from '../../i18n';
import { Radio } from '../../ui/Radio';
import { RowCard } from '../../ui/RowCard';
import { setAgentPrefs, useAgentPrefs } from './agentPrefs';
import { PanelPage } from './PanelPage';

export function LimitPage({ agentRef, onBack }: { agentRef: string; onBack: () => void }) {
  const { tr } = useI18n();
  const { onLimit } = useAgentPrefs(agentRef);
  return (
    <PanelPage title={tr('Przy limicie')} onBack={onBack}>
      <RowCard>
        <div className="ui-card__rows" role="radiogroup" aria-label={tr('Przy limicie')}>
          <div className="agent-panel__choice"><Radio name="agent-limit" checked={onLimit === undefined} label={tr('Zatrzymaj się i zapytaj')} testId="agent-panel-limit-ask" onChange={() => setAgentPrefs(agentRef, { onLimit: undefined })} /></div>
          <div className="agent-panel__choice"><Radio name="agent-limit" checked={onLimit === 'resume'} label={tr('Wznów, gdy limit się odnowi')} testId="agent-panel-limit-resume" onChange={() => setAgentPrefs(agentRef, { onLimit: 'resume' })} /></div>
        </div>
      </RowCard>
    </PanelPage>
  );
}
