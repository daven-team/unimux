// Settings, section "Ogólne": language, closing working agents, trusted link hosts, the tab strip, the left rail panels,
// updates and the data folder. Moved from SettingsPage (1.3.0 settings registry); the row ids are declared in settings/registry.ts.
import { SettingRow, SettingsGroup } from '../../components/SettingRow';
import { pickLanguage, useI18n } from '../../i18n';
import { update, useStore } from '../../store';
import { Button, Chip, Select, Switch } from '../../ui';
import { updateSettings } from '../../../../shared/state';
import { normalizeUpdateMode } from '../../../../shared/updateMode';
import { isLanguage, LANGUAGES } from '../../../../shared/languages';
import { normalizeStripScope } from '../../../../shared/workspaceOrder';
import { trustedHosts, withoutTrustedHost } from '../../../../shared/linkTrust';
import { RAIL_PAGES, resolvePinned, type RailPage } from '../../../../shared/sidebarPanels';
import { setRailPinned } from '../../shell/railPins';

/** A rail page by id (Monitor and Waiting, whose CLI pins General shows as switches). */
const railPage = (id: string): RailPage => RAIL_PAGES.find((page) => page.id === id)!;

export function GeneralSection() {
  const { tr, language } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const setSetting = (patch: Partial<typeof settings>) => update((st) => updateSettings(st, patch));
  return <>
    <SettingsGroup>
      <SettingRow rowId="language" title={tr('Język aplikacji')} htmlFor="settings-language" hint={tr('Zmiana języka działa od razu.')}>
        <Select id="settings-language" value={language} onChange={(event) => {
          // The new language's texts load first, so the page never shows untranslated keys.
          if (isLanguage(event.target.value)) pickLanguage(event.target.value, (language) => setSetting({ language }));
        }}>
          {LANGUAGES.map((option) => <option key={option.code} value={option.code} lang={option.code}>{option.name}</option>)}
        </Select>
      </SettingRow>
      <SettingRow rowId="confirm-close" title={tr('Pytaj przed zamknięciem pracujących agentów')} htmlFor="settings-confirm-close" hint={tr('Zamknięcie zakładki, komórki lub aplikacji, gdy agent Claude lub Codex jest w trakcie tury, najpierw pyta o potwierdzenie.')}>
        <Switch id="settings-confirm-close" label={tr('Pytaj przed zamknięciem pracujących agentów')} checked={settings.confirmCloseWorking} onChange={(confirmCloseWorking) => setSetting({ confirmCloseWorking })} />
      </SettingRow>
      {/* 1.2.5: hosts whose terminal links open without asking ("Nie pytaj więcej o ten adres"). */}
      <SettingRow rowId="links-opened-without-asking" title={tr('Linki otwierane bez pytania')} hint={trustedHosts(settings.trustedLinkHosts).length
        ? tr('Linki z tych adresów otwierają się z terminala od razu. Usuń adres, aby znów pytać.')
        : tr('Brak. Zaznacz „Nie pytaj więcej o ten adres”, otwierając link z terminala.')}>
        <div className="trusted-hosts">
          {trustedHosts(settings.trustedLinkHosts).map((host) => (
            <Chip key={host} removeLabel={tr('Usuń {host}', { host })} onRemove={() => setSetting({ trustedLinkHosts: withoutTrustedHost(settings.trustedLinkHosts, host) })}>{host}</Chip>
          ))}
        </div>
      </SettingRow>
      <SettingRow rowId="strip-scope" title={tr('Karty na górnym pasku')} htmlFor="settings-strip-scope" hint={tr(settings.stripScope === 'project'
        ? 'Pasek pokazuje tylko siatki i pliki aktywnego projektu (oraz karty spoza projektów). Wybór innego projektu po lewej pokazuje jego karty.'
        : 'Pasek pokazuje otwarte siatki i pliki wszystkich projektów naraz.')}>
        <Select id="settings-strip-scope" value={settings.stripScope}
          onChange={(e) => setSetting({ stripScope: normalizeStripScope(e.target.value) })}>
          <option value="all">{tr('Wszystkich projektów')}</option>
          <option value="project">{tr('Tylko aktywnego projektu')}</option>
        </Select>
      </SettingRow>
    </SettingsGroup>
    {/* 1.0.9: optional tiles of the left rail, off by default; 1.3.0: the CLI rail pins of Monitor and Waiting. */}
    <SettingsGroup title={tr('Panele po lewej')}>
      <SettingRow rowId="panel-monitor" title={tr('Panel „Monitor”')} htmlFor="settings-panel-monitor" hint={tr('Co obciąża komputer: procesor i pamięć agentów, terminali i aplikacji. Dodaje kafelek na lewym pasku.')}>
        <Switch id="settings-panel-monitor" label={tr('Panel „Monitor”')} checked={resolvePinned(railPage('monitor'), 'cli', settings.railPins)} onChange={(on) => setRailPinned('cli', 'monitor', on)} />
      </SettingRow>
      <SettingRow rowId="panel-waiting" title={tr('Panel „Czeka na Ciebie”')} htmlFor="settings-panel-waiting" hint={tr('Lista komórek, które czekają na Ciebie, ze wszystkich siatek i okien, z licznikiem na kafelku. Skróty do następnej i poprzedniej czekającej komórki działają także bez niego.')}>
        <Switch id="settings-panel-waiting" label={tr('Panel „Czeka na Ciebie”')} checked={resolvePinned(railPage('waiting'), 'cli', settings.railPins)} onChange={(on) => setRailPinned('cli', 'waiting', on)} />
      </SettingRow>
    </SettingsGroup>
    <SettingsGroup title={tr('Aktualizacje')}>
      <SettingRow rowId="updates" title={tr('Sposób instalowania aktualizacji')} htmlFor="settings-updates" hint={{
          manual: tr('Aplikacja startuje od razu. Aktualizacje pobierają się w tle, a przycisk w stopce zainstaluje je, gdy zechcesz.'),
          ask: tr('Przy starcie aplikacja sprawdza aktualizacje i pyta, czy zainstalować od razu. Pobieranie rusza w tle już podczas pytania. „Później” uruchamia obecną wersję, a przycisk w stopce zainstaluje aktualizację.'),
        }[settings.updateMode]}>
        <Select id="settings-updates" value={settings.updateMode}
          onChange={(e) => setSetting({ updateMode: normalizeUpdateMode(e.target.value) })}>
          <option value="ask">{tr('Automatycznie')}</option>
          <option value="manual">{tr('Ręcznie')}</option>
        </Select>
      </SettingRow>
    </SettingsGroup>
    <SettingsGroup>
      <SettingRow rowId="data-folder" title={tr('Folder danych')} hint={tr('Projekty, ustawienia i rozmowy trybu Agent są zapisane w tym folderze. Tu trafiają też kopie uszkodzonych plików.')}>
        <Button testId="settings-data-folder" onClick={() => window.mc.openDataFolder()}>{tr('Otwórz folder danych')}</Button>
      </SettingRow>
    </SettingsGroup>
  </>;
}
