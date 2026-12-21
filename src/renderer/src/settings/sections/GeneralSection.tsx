// Settings, section "Ogólne": language, closing working agents, trusted link hosts, the tab strip, the left rail panels
// and updates. Moved from SettingsPage (1.3.0 settings registry); the row ids are declared in settings/registry.ts.
import { Select } from '../../components/Select';
import { SettingRow, SettingsGroup } from '../../components/SettingRow';
import { IX } from '../../components/icons';
import { pickLanguage, useI18n } from '../../i18n';
import { update, useStore } from '../../store';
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
        <Select id="settings-language" className="select" value={language} onChange={(event) => {
          // The new language's texts load first, so the page never shows untranslated keys.
          if (isLanguage(event.target.value)) pickLanguage(event.target.value, (language) => setSetting({ language }));
        }}>
          {LANGUAGES.map((option) => <option key={option.code} value={option.code} lang={option.code}>{option.name}</option>)}
        </Select>
      </SettingRow>
      <SettingRow rowId="confirm-close" title={tr('Pytaj przed zamknięciem pracujących agentów')} htmlFor="settings-confirm-close" hint={tr('Zamknięcie zakładki, komórki lub aplikacji, gdy agent Claude lub Codex jest w trakcie tury, najpierw pyta o potwierdzenie.')}>
        <input id="settings-confirm-close" className="setting-switch" type="checkbox" role="switch" checked={settings.confirmCloseWorking} onChange={(e) => setSetting({ confirmCloseWorking: e.target.checked })} />
      </SettingRow>
      {/* 1.2.5: hosts whose terminal links open without asking ("Nie pytaj więcej o ten adres"). */}
      <SettingRow rowId="links-opened-without-asking" title={tr('Linki otwierane bez pytania')} hint={trustedHosts(settings.trustedLinkHosts).length
        ? tr('Linki z tych adresów otwierają się z terminala od razu. Usuń adres, aby znów pytać.')
        : tr('Brak. Zaznacz „Nie pytaj więcej o ten adres”, otwierając link z terminala.')}>
        <div className="trusted-hosts">
          {trustedHosts(settings.trustedLinkHosts).map((host) => (
            <span key={host} className="trusted-host">{host}
              <button className="btn ghost icon" title={tr('Usuń {host}', { host })} aria-label={tr('Usuń {host}', { host })}
                onClick={() => setSetting({ trustedLinkHosts: withoutTrustedHost(settings.trustedLinkHosts, host) })}><IX /></button>
            </span>
          ))}
        </div>
      </SettingRow>
      <SettingRow rowId="strip-scope" title={tr('Karty na górnym pasku')} htmlFor="settings-strip-scope" hint={tr(settings.stripScope === 'project'
        ? 'Pasek pokazuje tylko gridy i pliki aktywnego projektu (oraz karty spoza projektów). Wybór innego projektu po lewej pokazuje jego karty.'
        : 'Pasek pokazuje otwarte gridy i pliki wszystkich projektów naraz.')}>
        <Select id="settings-strip-scope" className="select" value={settings.stripScope}
          onChange={(e) => setSetting({ stripScope: normalizeStripScope(e.target.value) })}>
          <option value="all">{tr('Wszystkich projektów')}</option>
          <option value="project">{tr('Tylko aktywnego projektu')}</option>
        </Select>
      </SettingRow>
    </SettingsGroup>
    {/* 1.0.9: optional tiles of the left rail, off by default; 1.3.0: the CLI rail pins of Monitor and Waiting. */}
    <SettingsGroup title={tr('Panele po lewej')}>
      <SettingRow rowId="panel-monitor" title={tr('Panel „Monitor”')} htmlFor="settings-panel-monitor" hint={tr('Co obciąża komputer: procesor i pamięć agentów, terminali i aplikacji. Dodaje kafelek na lewym pasku.')}>
        <input id="settings-panel-monitor" className="setting-switch" type="checkbox" role="switch" checked={resolvePinned(railPage('monitor'), 'cli', settings.railPins)} onChange={(e) => setRailPinned('cli', 'monitor', e.target.checked)} />
      </SettingRow>
      <SettingRow rowId="panel-waiting" title={tr('Panel „Czeka na Ciebie”')} htmlFor="settings-panel-waiting" hint={tr('Lista komórek, które czekają na Ciebie, ze wszystkich gridów i okien, z licznikiem na kafelku. Skróty do następnej i poprzedniej czekającej komórki działają także bez niego.')}>
        <input id="settings-panel-waiting" className="setting-switch" type="checkbox" role="switch" checked={resolvePinned(railPage('waiting'), 'cli', settings.railPins)} onChange={(e) => setRailPinned('cli', 'waiting', e.target.checked)} />
      </SettingRow>
    </SettingsGroup>
    <SettingsGroup title={tr('Aktualizacje')}>
      <SettingRow rowId="updates" title={tr('Sposób instalowania aktualizacji')} htmlFor="settings-updates" hint={{
          manual: tr('Aplikacja startuje od razu. Aktualizacje pobierają się w tle, a przycisk w stopce zainstaluje je, gdy zechcesz.'),
          ask: tr('Przy starcie aplikacja sprawdza aktualizacje i pyta, czy zainstalować od razu. Pobieranie rusza w tle już podczas pytania. „Później” uruchamia obecną wersję, a przycisk w stopce zainstaluje aktualizację.'),
        }[settings.updateMode]}>
        <Select id="settings-updates" className="select" value={settings.updateMode}
          onChange={(e) => setSetting({ updateMode: normalizeUpdateMode(e.target.value) })}>
          <option value="ask">{tr('Automatycznie')}</option>
          <option value="manual">{tr('Ręcznie')}</option>
        </Select>
      </SettingRow>
    </SettingsGroup>
  </>;
}
