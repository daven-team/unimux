// Settings, "Działanie aplikacji": the browser beside the chats. Only there with the switch `agentBrowser` of the build.
import { browserAllowed } from '../../../../shared/browser';
import { normalizeBrowserSearch, SEARCH_ENGINES } from '../../../../shared/browserAddress';
import { updateSettings } from '../../../../shared/state';
import { clearBrowserData } from '../../browser/clearData';
import { SettingRow, SettingsGroup } from '../../components/SettingRow';
import { useI18n } from '../../i18n';
import { update, useStore } from '../../store';
import { Button, Select, Switch } from '../../ui';

export function BrowserSection() {
  const { tr } = useI18n();
  const isOn = useStore((st) => browserAllowed(st.s.settings));
  const search = useStore((st) => st.s.settings.browserSearch) ?? 'duckduckgo';
  const title = tr('Agenci mogą używać przeglądarki w unimux');
  return (
    <SettingsGroup title={tr('Przeglądarka')}>
      <SettingRow rowId="agent-browser" title={title} htmlFor="settings-agent-browser" hint={tr('Formularze pytają zawsze, ale strona potrafi wysłać wpisany tekst także bez pytania.')}>
        <Switch id="settings-agent-browser" label={title} checked={isOn} onChange={(on) => update((st) => updateSettings(st, { agentBrowser: on ? undefined : false }))} />
      </SettingRow>
      <SettingRow rowId="browser-search" title={tr('Wyszukiwarka')} htmlFor="settings-browser-search" hint={tr('Gdy w polu adresu wpiszesz słowa zamiast adresu.')}>
        <Select id="settings-browser-search" value={search} onChange={(e) => { const browserSearch = normalizeBrowserSearch(e.target.value); update((st) => updateSettings(st, { browserSearch })); }}>
          {SEARCH_ENGINES.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          <option value="off">{tr('Nie szukaj, tylko adresy')}</option>
        </Select>
      </SettingRow>
      <SettingRow rowId="browser-clear" title={tr('Wyczyść dane przeglądarki')} hint={tr('Zalogowania, pliki stron i lista tego, co robili agenci.')}>
        <Button testId="settings-browser-clear" onClick={() => void clearBrowserData()}>{tr('Wyczyść')}</Button>
      </SettingRow>
    </SettingsGroup>
  );
}
