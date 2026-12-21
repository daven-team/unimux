// Settings, section "Skróty klawiszowe": the shortcuts list in one card. Its rows are `shortcuts.<shortcut id>`, declared from
// SHORTCUT_DEFS in settings/registry.ts.
import { SettingsGroup } from '../../components/SettingRow';
import { ShortcutsSettings } from '../../components/ShortcutsSettings';

export function ShortcutsSection() {
  return <SettingsGroup><ShortcutsSettings /></SettingsGroup>;
}
