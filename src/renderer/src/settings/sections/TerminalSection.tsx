// Settings, section "Terminal i SSH": the shell of new terminals and what the terminals of servers share. The row ids are
// declared in settings/registry.ts.
import { useEffect, useState } from 'react';
import { SettingRow, SettingsGroup } from '../../components/SettingRow';
import { useI18n } from '../../i18n';
import { askChoice, toast, update, useStore } from '../../store';
import { forgetHistory } from '../../terminals/sshAutocomplete';
import { Button, openMenuAt, Select, Switch } from '../../ui';
import type { SshHistoryStatus } from '../../../../shared/commandHistory';
import { shellsForPlatform } from '../../../../shared/platform';
import { SSH_THEMES, sshThemeById, sshThemeName, type SshThemeId } from '../../../../shared/sshThemes';
import { updateSettings } from '../../../../shared/state';
import type { Settings, ShellKind } from '../../../../shared/types';

/** The commands remembered for the hints, host by host; a file that cannot be written says why. */
function CommandHistoryRow() {
  const { tr } = useI18n();
  const hosts = useStore((st) => st.s.sshHosts);
  const [status, setStatus] = useState<SshHistoryStatus | null>(null);
  const load = () => void window.mc.sshHistory.status().then(setStatus, () => setStatus({ counts: {}, readOnly: false, file: '' }));
  useEffect(load, []);
  const withHistory = hosts.filter((h) => (status?.counts[h.id] ?? 0) > 0);

  const clear = async (hostId: string | null) => {
    const host = hostId ? hosts.find((h) => h.id === hostId) : undefined;
    const question = host ? tr('Wyczyścić historię poleceń hosta {name}?', { name: host.label }) : tr('Wyczyścić historię poleceń wszystkich hostów?');
    const choice = await askChoice(question, tr('Zapamiętane polecenia znikną z podpowiedzi.'), [{ label: tr('Wyczyść historię poleceń'), value: 'yes', danger: true }]);
    if (choice !== 'yes') return;
    const result = await window.mc.sshHistory.clear(hostId).catch(() => ({ ok: false }));
    forgetHistory(hostId);
    toast(result.ok ? tr('Historia poleceń wyczyszczona') : tr('Nie udało się wyczyścić historii poleceń'), result.ok ? 'info' : 'error');
    load();
  };

  const label = `${tr('Wyczyść')}: ${tr('Historia poleceń SSH')}`;
  return (
    <SettingRow rowId="clear-all-command-history" title={tr('Historia poleceń SSH')} hint={status?.readOnly && status.file
      ? <span role="alert">{tr('Tylko do odczytu: nie da się zapisać pliku {file}', { file: status.file })}</span> : undefined}>
      {status && withHistory.length === 0 && <span className="setting-value">{tr('Brak')}</span>}
      {withHistory.length === 1 && <Button disabled={status?.readOnly} aria-label={label} onClick={() => void clear(withHistory[0].id)}>{tr('Wyczyść')}</Button>}
      {withHistory.length > 1 && (
        <Button iconRight="chevron-down" disabled={status?.readOnly} aria-label={label} aria-haspopup="menu" onClick={(e) => openMenuAt(e.currentTarget, [
          ...withHistory.map((h) => ({ id: h.id, label: h.label, onSelect: () => void clear(h.id) })),
          { separator: true as const },
          { id: 'all', label: tr('Wszystkie hosty'), danger: true, onSelect: () => void clear(null) },
        ])}>{tr('Wyczyść')}</Button>
      )}
    </SettingRow>
  );
}

export function TerminalSection() {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const setSetting = (patch: Partial<Settings>) => update((st) => updateSettings(st, patch));
  return <SettingsGroup>
    <SettingRow rowId="shell" title={tr('Powłoka')} htmlFor="settings-shell">
      <Select id="settings-shell" value={settings.shell} onChange={(e) => setSetting({ shell: e.target.value as ShellKind })}>
        {shellsForPlatform(window.mc.platform).map((shell) => <option key={shell.code} value={shell.code}>{shell.name}</option>)}
      </Select>
    </SettingRow>
    <SettingRow rowId="copy-on-select" title={tr('Kopiuj zaznaczony tekst')} hint={tr('Tekst zaznaczony myszą w terminalu od razu trafia do schowka.')} htmlFor="settings-copy-on-select">
      <Switch id="settings-copy-on-select" label={tr('Kopiuj zaznaczony tekst')} checked={settings.copyOnSelect !== false} onChange={(on) => setSetting({ copyOnSelect: on ? undefined : false })} />
    </SettingRow>
    <SettingRow rowId="ssh-theme" title={tr('Motyw terminala SSH')} htmlFor="settings-ssh-theme">
      <Select id="settings-ssh-theme" value={sshThemeById(settings.sshTheme).id} onChange={(e) => setSetting({ sshTheme: e.target.value as SshThemeId })}>
        {SSH_THEMES.map((theme) => <option key={theme.id} value={theme.id}>{sshThemeName(theme, tr)}</option>)}
      </Select>
    </SettingRow>
    <SettingRow rowId="ssh-restore" title={tr('Przywracaj połączenia SSH')} htmlFor="settings-ssh-restore" hint={tr('Po ponownym uruchomieniu unimux.')}>
      <Switch id="settings-ssh-restore" label={tr('Przywracaj połączenia SSH')} checked={settings.sshRestoreSessions === true} onChange={(on) => setSetting({ sshRestoreSessions: on })} />
    </SettingRow>
    <SettingRow rowId="forget-remembered-key-passphrases" title={tr('Zapamiętane hasła kluczy')}>
      <Button aria-label={`${tr('Zapomnij')}: ${tr('Zapamiętane hasła kluczy')}`} onClick={() => void window.mc.ssh.forgetPassphrases().then(() => toast(tr('Zapomniano zapamiętane hasła kluczy')))}>{tr('Zapomnij')}</Button>
    </SettingRow>
    <CommandHistoryRow />
  </SettingsGroup>;
}
