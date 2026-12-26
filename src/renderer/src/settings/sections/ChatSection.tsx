// Settings, section "Czaty": the key that sends, what a new chat may do on its own, and the steps of a finished turn.
import { setAgentModeField } from '../../agent/agentModeSettings';
import { modText } from '../../agent/sendKey';
import { SettingRow, SettingsGroup } from '../../components/SettingRow';
import { useI18n } from '../../i18n';
import { update, useStore } from '../../store';
import { SegmentedControl } from '../../ui';
import { agentModeSettingsOf, turnStepsOf, type AgentModeSettings } from '../../../../shared/chat';

export function ChatSection() {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const { defaultPermission, sendKey } = agentModeSettingsOf(settings);
  const save = <K extends keyof AgentModeSettings>(key: K, value: AgentModeSettings[K]) =>
    update((st) => ({ ...st, settings: setAgentModeField(st.settings, key, value) }));
  return <SettingsGroup>
    <SettingRow rowId="send-key" title={tr('Klawisz wysyłania')}>
      <SegmentedControl ariaLabel={tr('Klawisz wysyłania')} testId="settings-send-key" value={sendKey ?? 'enter'}
        options={[{ value: 'enter', label: modText('Enter') }, { value: 'modEnter', label: modText('Mod+Enter') }]}
        onChange={(key) => save('sendKey', key === 'modEnter' ? 'modEnter' : undefined)} />
    </SettingRow>
    <SettingRow rowId="defaultPermission" title={tr('Nowe czaty')}>
      <SegmentedControl wrap ariaLabel={tr('Nowe czaty')} testId="settings-new-chats" value={defaultPermission}
        options={[{ value: 'ask', label: tr('Pytaj') }, { value: 'auto', label: tr('Działaj samodzielnie w projekcie') }]}
        onChange={(permission) => save('defaultPermission', permission)} />
    </SettingRow>
    <SettingRow rowId="turnSteps" title={tr('Kroki agenta')}>
      <SegmentedControl wrap ariaLabel={tr('Kroki agenta')} testId="settings-turn-steps" value={turnStepsOf(settings)}
        options={[{ value: 'folded', label: tr('Zwinięte') }, { value: 'open', label: tr('Rozwinięte') }]}
        onChange={(turnSteps) => save('turnSteps', turnSteps)} />
    </SettingRow>
  </SettingsGroup>;
}
