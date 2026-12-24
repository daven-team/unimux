// Settings, section "Tryb Agent" (1.3.0): the permission new threads start with, the limits of live sessions, the archive
// of unused threads, the Claude notice and the limits for agents that agents start. The rows are declared in
// agent/agentModeSettings.ts.
import { AGENT_MODE_RANGES, setAgentModeField } from '../../agent/agentModeSettings';
import { MediaSpaceRow } from '../../agent/MediaSpaceRow';
import { SettingRow, SettingsGroup } from '../../components/SettingRow';
import { useI18n } from '../../i18n';
import { SpawnCapsRows } from '../../routines/SpawnCapsRows';
import { update, useStore } from '../../store';
import { Button, NumberField, SegmentedControl } from '../../ui';
import { agentModeSettingsOf, turnStepsOf, type AgentModeSettings } from '../../../../shared/chat';
import { updateSettings } from '../../../../shared/state';

export function AgentModeSection() {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const agentMode = agentModeSettingsOf(settings);
  const save = <K extends keyof AgentModeSettings>(key: K, value: AgentModeSettings[K]) =>
    update((st) => ({ ...st, settings: setAgentModeField(st.settings, key, value) }));
  const number = (key: keyof typeof AGENT_MODE_RANGES) => (
    <NumberField id={`settings-agent-mode-${key}`} className="agent-setting-number" value={agentMode[key]} {...AGENT_MODE_RANGES[key]} onChange={(n) => save(key, n)} />
  );

  return <>
    <SettingsGroup>
      <SettingRow rowId="defaultPermission" title={tr('Domyślne uprawnienia nowych wątków')}>
        <SegmentedControl
          wrap
          ariaLabel={tr('Domyślne uprawnienia nowych wątków')}
          value={agentMode.defaultPermission}
          options={[{ value: 'ask', label: tr('Pytaj') }, { value: 'auto', label: tr('Automatycznie w projekcie') }]}
          onChange={(permission) => save('defaultPermission', permission)}
        />
      </SettingRow>
      <SettingRow rowId="maxLiveSessions" title={tr('Najwięcej aktywnych sesji')} htmlFor="settings-agent-mode-maxLiveSessions">{number('maxLiveSessions')}</SettingRow>
      <SettingRow rowId="idleStopMinutes" title={tr('Zatrzymuj bezczynne sesje po (min)')} htmlFor="settings-agent-mode-idleStopMinutes">{number('idleStopMinutes')}</SettingRow>
      <SettingRow rowId="approvalTimeoutMinutes" title={tr('Czas na odpowiedź na prośbę o zgodę (min)')} htmlFor="settings-agent-mode-approvalTimeoutMinutes">{number('approvalTimeoutMinutes')}</SettingRow>
      <SettingRow rowId="archiveAfterDays" title={tr('Archiwizuj nieużywane wątki po (dniach, 0 = nigdy)')} htmlFor="settings-agent-mode-archiveAfterDays">{number('archiveAfterDays')}</SettingRow>
      <SettingRow rowId="turnSteps" title={tr('Kroki zakończonej tury')} hint={tr('Gdy agent skończy, jego kroki są jednym wierszem, który otwiera kliknięcie. Odpowiedź oraz obrazy i pliki, które Ci przekazał, zostają na widoku. Zmiany w plikach zobaczysz po otwarciu wiersza.')}>
        <SegmentedControl
          wrap
          ariaLabel={tr('Kroki zakończonej tury')}
          value={turnStepsOf(settings)}
          options={[{ value: 'folded', label: tr('Zwinięte') }, { value: 'open', label: tr('Rozwinięte') }]}
          onChange={(turnSteps) => save('turnSteps', turnSteps)}
        />
      </SettingRow>
      <MediaSpaceRow />
      <SettingRow rowId="claudeNotice" title={tr('Pokaż ponownie informację o Claude')} htmlFor="settings-agent-mode-claudeNotice">
        <Button id="settings-agent-mode-claudeNotice" disabled={!settings.agentModeNoticeSeen}
          onClick={() => update((st) => updateSettings(st, { agentModeNoticeSeen: undefined }))}>{tr('Pokaż ponownie')}</Button>
      </SettingRow>
    </SettingsGroup>
    <SpawnCapsRows value={agentMode.caps} onChange={(caps) => save('caps', caps)} />
  </>;
}
