// Settings, section "Ogólne": the language and the version with its update. The row ids are declared in settings/registry.ts.
import { SettingRow, SettingsGroup } from '../../components/SettingRow';
import { isUpToDate, useUpdateLook, useUpdateState } from '../../components/UpdateBadge';
import { pickLanguage, useI18n } from '../../i18n';
import { update, useStore } from '../../store';
import { requestUpdateInstall, useUpdateWait } from '../../updateGuard';
import { Button, Select, useHoldBusy } from '../../ui';
import { updateSettings } from '../../../../shared/state';
import { isLanguage, LANGUAGES } from '../../../../shared/languages';

/** The version that runs, what is known of a newer one and the one button that fits. */
function VersionRow() {
  const { tr, errorText } = useI18n();
  const { update: u, currentVersion } = useUpdateState();
  const isWaiting = useUpdateWait((st) => st.pending) !== null;
  // A check is over at once most of the time: the button shows that it did something.
  const isChecking = useHoldBusy(u.status === 'checking', 700);
  const { isBusy, isAnswered, isTold, look } = useUpdateLook();
  // Only the answer to a look from here: the bar at the bottom and the chip speak for themselves.
  const isSaid = (isBusy || isAnswered) && !isTold;
  const version = u.version ?? '';
  const canInstall = (u.status === 'available' || u.status === 'ready') && !u.portable;
  const hint = isWaiting ? tr('Zainstaluję, gdy agenci skończą')
    : isUpToDate(u, currentVersion) ? tr('Masz najnowszą wersję')
      : u.status === 'current' || u.status === 'available' || u.status === 'ready' ? tr('Jest nowa wersja {version}', { version })
        : u.status === 'downloading' ? tr('Pobieranie aktualizacji…')
          : u.status === 'installing' ? tr('Instalowanie {version}…', { version })
            : u.status === 'error' ? errorText(u.message ?? 'Nie udało się sprawdzić aktualizacji.')
              : u.status === 'unavailable' ? errorText(u.message ?? '') : undefined;
  return (
    <SettingRow rowId="version" title={`${tr('Wersja')} ${currentVersion}`.trim()} hint={hint && <span role={isSaid ? 'status' : undefined}>{hint}</span>}>
      {canInstall ? <Button testId="settings-update-install" disabled={isWaiting} onClick={() => void requestUpdateInstall(u.status)}>{tr('Zainstaluj')}</Button>
        : u.portable && u.status === 'available' ? <Button testId="settings-update-download" onClick={() => window.mc.openReleases()}>{tr('Pobierz')}</Button>
          : <Button testId="settings-update-check" loading={isChecking} keepsFocus disabled={u.status === 'downloading' || u.status === 'installing'} onClick={() => void look()}>{tr('Sprawdź aktualizacje')}</Button>}
    </SettingRow>
  );
}

export function GeneralSection() {
  const { tr, language } = useI18n();
  // Re-renders when the language is saved.
  useStore((st) => st.s.settings.language);
  return <SettingsGroup>
    <SettingRow rowId="language" title={tr('Język')} htmlFor="settings-language">
      <Select id="settings-language" value={language} onChange={(event) => {
        // The new language's texts load first, so the page never shows untranslated keys.
        if (isLanguage(event.target.value)) pickLanguage(event.target.value, (picked) => update((st) => updateSettings(st, { language: picked })));
      }}>
        {LANGUAGES.map((option) => <option key={option.code} value={option.code} lang={option.code}>{option.name}</option>)}
      </Select>
    </SettingRow>
    <VersionRow />
  </SettingsGroup>;
}
