// Settings, section "Wygląd": the theme (`settings.appearance.theme`; Rust tells it to every window), the density of the interface
// (`settings.appearance.density`, applied by appearanceHooks.ts at once) and the size of the text in terminals, the open ones
// included (terminals/fontSize.ts). The row ids are declared in settings/registry.ts.
import { SettingRow, SettingsGroup } from '../../components/SettingRow';
import { useFeature } from '../../features';
import { useI18n } from '../../i18n';
import { useReducedMotion } from '../../reducedMotion';
import { update, useStore } from '../../store';
import { NumberField, SegmentedControl, Switch } from '../../ui';
import { resolveAppearance, type Appearance, type Density, type ThemeChoice } from '../../../../shared/appearance';
import { updateSettings } from '../../../../shared/state';

export default function AppearanceSection() {
  const { tr } = useI18n();
  const { theme, density, startAnimation, movingFaces } = resolveAppearance(useStore((st) => st.s.settings.appearance));
  const hasFaces = useFeature('agentMode');
  const hint = useReducedMotion() ? tr('System ogranicza animacje') : undefined;
  const fontSize = useStore((st) => st.s.settings.fontSize);
  const save = (change: Appearance) => update((st) => updateSettings(st, { appearance: { ...st.settings.appearance, ...change } }));
  return <SettingsGroup>
    <SettingRow rowId="theme" title={tr('Motyw')}>
      <SegmentedControl<ThemeChoice> ariaLabel={tr('Motyw')} testId="settings-theme" value={theme}
        options={[{ value: 'system', label: tr('Systemowy') }, { value: 'light', label: tr('Jasny') }, { value: 'dark', label: tr('Ciemny') }]}
        onChange={(next) => save({ theme: next })} />
    </SettingRow>
    <SettingRow rowId="density" title={tr('Gęstość')}>
      <SegmentedControl<Density> ariaLabel={tr('Gęstość')} testId="settings-density" value={density}
        options={[{ value: 'comfortable', label: tr('Wygodna') }, { value: 'compact', label: tr('Zwarta') }]}
        onChange={(next) => save({ density: next })} />
    </SettingRow>
    <SettingRow rowId="fontSize" title={tr('Rozmiar tekstu terminala')} htmlFor="settings-font-size">
      <NumberField id="settings-font-size" className="setting-number" value={fontSize} min={8} max={32} unit="px" onChange={(size) => update((st) => updateSettings(st, { fontSize: size }))} />
    </SettingRow>
    <SettingRow rowId="startAnimation" title={tr('Animacja przy starcie')} hint={hint}>
      <Switch label={tr('Animacja przy starcie')} testId="settings-start-animation" checked={startAnimation} onChange={(isOn) => save({ startAnimation: isOn ? undefined : false })} />
    </SettingRow>
    {hasFaces && <SettingRow rowId="movingFaces" title={tr('Ruchome awatary')} hint={hint}>
      <Switch label={tr('Ruchome awatary')} testId="settings-moving-faces" checked={movingFaces} onChange={(isOn) => save({ movingFaces: isOn ? undefined : false })} />
    </SettingRow>}
  </SettingsGroup>;
}
