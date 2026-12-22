// Settings, section "Harmonogram" (1.3.0, plan 10): the opt-in of the routines and the way to their page.
import { SettingRow, SettingsGroup } from '../../components/SettingRow';
import { useI18n } from '../../i18n';
import { setRoutinesOn, useRoutinesOn } from '../../routines/routineActions';
import { openRailView } from '../../shell/railView';
import { Button, Switch } from '../../ui';

export function ScheduleSection() {
  const { tr } = useI18n();
  const isOn = useRoutinesOn();
  return <>
    <SettingsGroup>
      <SettingRow rowId="routinesEnabled" title={tr('Uruchamiaj zadania z harmonogramu')} htmlFor="settings-routinesEnabled" hint={tr('Harmonogram uruchamia agentów bez Ciebie i zużywa Twoją subskrypcję.')}>
        <Switch id="settings-routinesEnabled" label={tr('Uruchamiaj zadania z harmonogramu')} checked={isOn} onChange={setRoutinesOn} />
      </SettingRow>
    </SettingsGroup>
    <div><Button icon="schedule" testId="settings-schedule-open" onClick={() => openRailView('schedule')}>{tr('Otwórz harmonogram')}</Button></div>
  </>;
}
