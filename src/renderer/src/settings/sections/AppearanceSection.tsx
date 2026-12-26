// Settings, section "Wygląd": the density of the interface (`settings.appearance`, applied by appearanceHooks.ts at once) and the
// size of the text in terminals, the open ones included (terminals/fontSize.ts). The row ids are declared in settings/registry.ts.
import { SettingRow, SettingsGroup } from '../../components/SettingRow';
import { useI18n } from '../../i18n';
import { update, useStore } from '../../store';
import { NumberField, SegmentedControl } from '../../ui';
import { resolveAppearance, type Density } from '../../../../shared/appearance';
import { updateSettings } from '../../../../shared/state';

export default function AppearanceSection() {
  const { tr } = useI18n();
  const saved = useStore((st) => st.s.settings.appearance);
  const fontSize = useStore((st) => st.s.settings.fontSize);
  return <SettingsGroup>
    <SettingRow rowId="density" title={tr('Gęstość')}>
      <SegmentedControl<Density> ariaLabel={tr('Gęstość')} testId="settings-density" value={resolveAppearance(saved).density}
        options={[{ value: 'comfortable', label: tr('Wygodna') }, { value: 'compact', label: tr('Zwarta') }]}
        onChange={(density) => update((st) => updateSettings(st, { appearance: { ...st.settings.appearance, density } }))} />
    </SettingRow>
    <SettingRow rowId="fontSize" title={tr('Rozmiar tekstu terminala')} htmlFor="settings-font-size">
      <NumberField id="settings-font-size" className="setting-number" value={fontSize} min={8} max={32} unit="px" onChange={(size) => update((st) => updateSettings(st, { fontSize: size }))} />
    </SettingRow>
  </SettingsGroup>;
}
