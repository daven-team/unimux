// Settings, section "Wygląd" (1.3.0, plan 02 DS-6.7): the gap between grid cells, the density of the interface
// (`settings.appearance`, applied by appearanceHooks.ts at once) and the font size new terminal cells start with. The row ids are
// declared in settings/registry.ts.
import { SettingRow, SettingsGroup } from '../../components/SettingRow';
import { useI18n } from '../../i18n';
import { update, useStore } from '../../store';
import { NumberField, SegmentedControl } from '../../ui';
import { MAX_CELL_GAP, MIN_CELL_GAP, resolveAppearance, type Appearance, type Density } from '../../../../shared/appearance';
import { updateSettings } from '../../../../shared/state';

/** Changes one value of the appearance; the other one stays as saved (absent = its default). */
const setAppearance = (patch: Appearance) => update((st) => updateSettings(st, { appearance: { ...st.settings.appearance, ...patch } }));

export default function AppearanceSection() {
  const { tr } = useI18n();
  const saved = useStore((st) => st.s.settings.appearance);
  const fontSize = useStore((st) => st.s.settings.fontSize);
  const { cellGap, density } = resolveAppearance(saved);
  return <SettingsGroup>
    <SettingRow rowId="cellGap" title={tr('Odstęp między komórkami')} htmlFor="settings-cell-gap">
      <NumberField id="settings-cell-gap" className="setting-number" value={cellGap} min={MIN_CELL_GAP} max={MAX_CELL_GAP} step={2} unit="px" onChange={(gap) => setAppearance({ cellGap: gap })} />
    </SettingRow>
    <SettingRow rowId="density" title={tr('Gęstość interfejsu')}>
      <SegmentedControl<Density> ariaLabel={tr('Gęstość interfejsu')} testId="settings-density" value={density}
        options={[{ value: 'comfortable', label: tr('Wygodna') }, { value: 'compact', label: tr('Zwarta') }]} onChange={(next) => setAppearance({ density: next })} />
    </SettingRow>
    <SettingRow rowId="fontSize" title={tr('Rozmiar czcionki terminala (nowe komórki)')} htmlFor="settings-font-size" hint={tr('Dotyczy nowo otwieranych komórek terminala.')}>
      <NumberField id="settings-font-size" className="setting-number" value={fontSize} min={8} max={32} unit="px" onChange={(size) => update((st) => updateSettings(st, { fontSize: size }))} />
    </SettingRow>
  </SettingsGroup>;
}
