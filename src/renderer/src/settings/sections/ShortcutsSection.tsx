// Settings, section "Skróty klawiszowe": the shortcuts list in one card. While the Settings search box has a query the list
// filters itself by it (its rows are `shortcuts.<shortcut id>`, declared from SHORTCUT_DEFS in settings/registry.ts).
import { useContext } from 'react';
import { SettingsGroup, SettingsQueryContext } from '../../components/SettingRow';
import { ShortcutsSettings } from '../../components/ShortcutsSettings';
import { searchText } from '../../../../shared/settingsSearch';

export function ShortcutsSection() {
  const query = useContext(SettingsQueryContext);
  return <SettingsGroup><ShortcutsSettings search={searchText(query) !== '' ? query : undefined} /></SettingsGroup>;
}
