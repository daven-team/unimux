// Settings > SSH, "Pasek stanu" (1.0.7): the switch of the SSH status bar, its items, and the cells where it was hidden.
import { barBoxes } from '../../../../shared/sshBar';
import { updateSettings } from '../../../../shared/state';
import { useI18n } from '../../i18n';
import { update, useStore } from '../../store';
import { Button, Checkbox, Switch } from '../../ui';
import { SettingRow, SettingsGroup } from '../SettingRow';
import { barBoxLabel, clickBarBox, showBarEverywhere } from './SshStatusBar';

export function SshBarSettings() {
  const { tr } = useI18n();
  const enabled = useStore((st) => st.s.settings.sshStatusBar !== false);
  const toggles = useStore((st) => st.s.settings.sshStatusBarItems);
  const hiddenCells = useStore((st) => st.s.projects.reduce((n, p) => n + p.tabs.reduce((m, t) => m + t.cells.filter((c) => c.ssh && c.sshBarHidden).length, 0), 0));
  return (
    <SettingsGroup title={tr('Pasek stanu')}>
      <SettingRow rowId="ssh-bar" title={tr('Pasek stanu pod terminalami SSH')} htmlFor="settings-ssh-bar"
        hint={tr('Pod terminalem połączonej komórki SSH: host, procesor i pamięć, a dysk, gdy brakuje miejsca. Resztę wybierzesz niżej. Dane są odczytywane co 3 sekundy tym samym połączeniem i tylko, gdy widać komórkę.')}>
        <Switch id="settings-ssh-bar" checked={enabled} label={tr('Pasek stanu pod terminalami SSH')}
          onChange={(on) => update((st) => updateSettings(st, { sshStatusBar: on }))} />
      </SettingRow>
      {/* With the bar switched off its items cannot be changed: the row is dimmed, not only the inputs (1.0.7). */}
      <SettingRow rowId="bar-items" title={<span className={enabled ? undefined : 'ssh-bar-setting-off'}>{tr('Elementy paska')}</span>}>
        <span data-testid="ssh-bar-setting-items" className="ssh-bar-setting-items" aria-disabled={!enabled || undefined}>
          {barBoxes(toggles).map((box) => (
            <Checkbox key={box.id} data-item={box.id} checked={box.isOn} disabled={!enabled || !box.canChange} onChange={() => clickBarBox(box)} label={tr(barBoxLabel(box))} />
          ))}
        </span>
      </SettingRow>
      {hiddenCells > 0 && (
        <SettingRow rowId="cells-with-the-bar-hidden" title={tr('Komórki z ukrytym paskiem: {count}', { count: hiddenCells })}>
          <Button onClick={showBarEverywhere}>{tr('Pokaż we wszystkich')}</Button>
        </SettingRow>
      )}
    </SettingsGroup>
  );
}
