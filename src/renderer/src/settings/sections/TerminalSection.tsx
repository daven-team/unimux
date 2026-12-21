// Settings, section "Terminal": font size, shell, scrollback and the background start of sessions. Moved from SettingsPage
// (1.3.0 settings registry); the row ids are declared in settings/registry.ts.
import { Select } from '../../components/Select';
import { SettingRow, SettingsGroup } from '../../components/SettingRow';
import { useI18n } from '../../i18n';
import { update, useStore } from '../../store';
import { updateSettings } from '../../../../shared/state';
import type { ShellKind } from '../../../../shared/types';
import { shellsForPlatform } from '../../../../shared/platform';
import { BACKGROUND_LOAD_MODES, BACKGROUND_MAX_CELLS, normalizeBackgroundLoad, type BackgroundLoadMode } from '../../../../shared/backgroundLoad';
import type { MessageKey } from '../../../../shared/i18n';
import { DEFAULT_SCROLLBACK_LINES, normalizeScrollback, SCROLLBACK_CHOICES } from '../../../../shared/terminalLimits';

const BACKGROUND_LABEL: Record<BackgroundLoadMode, MessageKey> = { visible: 'Tylko widoczne (jak dotąd)', project: 'Zakładki aktywnego projektu', all: 'Wszystkie projekty' };
const BACKGROUND_HINT: Record<BackgroundLoadMode, MessageKey> = {
  visible: 'Sesje startują dopiero po otwarciu zakładki. Zakładki bez uruchomionych sesji nie pokazują statusu ani alertów.',
  project: 'Pozostałe zakładki aktywnego projektu startują w tle (do {max} sesji po uruchomieniu). Inne projekty i reszta sesji startują po otwarciu.',
  all: 'Zakładki wszystkich projektów startują w tle, po kolei (do {max} sesji po uruchomieniu). Reszta startuje po otwarciu. Zużywa więcej pamięci i procesora.',
};

export function TerminalSection() {
  const { tr, language } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const setSetting = (patch: Partial<typeof settings>) => update((st) => updateSettings(st, patch));
  return <SettingsGroup>
    <SettingRow rowId="font-size" title={tr("Rozmiar czcionki terminala (nowe komórki)")} htmlFor="settings-font-size" hint={tr('Dotyczy nowo otwieranych komórek terminala.')}>
      <input id="settings-font-size" className="input" type="number" min={8} max={32} value={settings.fontSize} style={{ width: 72 }}
        onChange={(e) => setSetting({ fontSize: Math.max(8, Math.min(32, Number(e.target.value) || 13)) })} />
    </SettingRow>
    <SettingRow rowId="shell" title={tr("Shell")} htmlFor="settings-shell" hint={tr('Powłoka uruchamiana w nowych komórkach shell.')}>
      <Select id="settings-shell" className="select" value={settings.shell} onChange={(e) => setSetting({ shell: e.target.value as ShellKind })}>
        {shellsForPlatform(window.mc.platform).map((shell) => <option key={shell.code} value={shell.code}>{shell.name}</option>)}
      </Select>
    </SettingRow>
    <SettingRow rowId="scrollback" title={tr('Historia przewijania terminala')} htmlFor="settings-scrollback" hint={tr('Ile wierszy historii trzyma każdy terminal. Więcej wierszy to więcej pamięci. Zmiana działa od razu we wszystkich terminalach; zmniejszenie usuwa najstarsze wiersze.')}>
      <Select id="settings-scrollback" className="select" value={settings.scrollbackLines}
        onChange={(e) => setSetting({ scrollbackLines: normalizeScrollback(Number(e.target.value)) })}>
        {SCROLLBACK_CHOICES.map((lines) => <option key={lines} value={lines}>
          {tr(lines === DEFAULT_SCROLLBACK_LINES ? '{count} wierszy (domyślnie)' : '{count} wierszy', { count: lines.toLocaleString(language) })}
        </option>)}
      </Select>
    </SettingRow>
    <SettingRow rowId="background-load" title={tr('Wczytywanie sesji w tle po uruchomieniu')} htmlFor="settings-background-load" hint={tr(BACKGROUND_HINT[settings.backgroundLoad], { max: BACKGROUND_MAX_CELLS })}>
      <Select id="settings-background-load" className="select" value={settings.backgroundLoad}
        onChange={(e) => setSetting({ backgroundLoad: normalizeBackgroundLoad(e.target.value) })}>
        {BACKGROUND_LOAD_MODES.map((mode) => <option key={mode} value={mode}>{tr(BACKGROUND_LABEL[mode])}</option>)}
      </Select>
    </SettingRow>
  </SettingsGroup>;
}
