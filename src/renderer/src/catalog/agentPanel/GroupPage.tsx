/** 1.3.1: with which group of accounts the chats and cells of an agent work, unless one of them has its own. */
import type { ProviderId } from '../../../../shared/providers';
import type { UsageProvider } from '../../../../shared/usage';
import { useI18n } from '../../i18n';
import { useStore } from '../../store';
import { Radio } from '../../ui/Radio';
import { RowCard } from '../../ui/RowCard';
import { groupChoices, withoutGroupLabel } from '../../usage/groupMenu';
import { setAgentPrefs, useAgentPrefs } from './agentPrefs';
import { PanelPage } from './PanelPage';

export function GroupPage({ agentRef, provider, onBack }: { agentRef: string; provider: ProviderId; onBack: () => void }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const { accountGroup } = useAgentPrefs(agentRef);
  const groups = groupChoices(settings, provider);
  const chosen = groups.find((group) => group.id === accountGroup);
  const choices = [{ id: undefined, label: withoutGroupLabel(settings, provider as UsageProvider) }, ...groups.map(({ id, name }) => ({ id, label: name }))];
  return (
    <PanelPage title={tr('Grupa kont')} onBack={onBack}>
      <RowCard>
        <div className="ui-card__rows" role="radiogroup" aria-label={tr('Grupa kont')}>
          {choices.map(({ id, label }) => (
            <div key={id ?? ''} className="agent-panel__choice">
              <Radio name="agent-account-group" checked={chosen?.id === id} label={label} testId={`agent-panel-accounts-${id ?? 'none'}`} onChange={() => setAgentPrefs(agentRef, { accountGroup: id })} />
            </div>
          ))}
        </div>
      </RowCard>
      <p className="agent-panel__note">{tr('Logowanie jest jedno dla wszystkich okien, więc gdy inni agenci pracują na koncie spoza grupy, ten nie ruszy.')}</p>
    </PanelPage>
  );
}
