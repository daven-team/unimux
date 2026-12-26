// Settings, section "SSH" (D12, spec 9 step 5): where secrets are kept, forgetting remembered passphrases, the session
// restore after a restart (1.0.6, sshRestore.ts), the terminal theme, the status bar (1.0.7), the trusted host keys.
// The SSH tool lists the same known hosts (Znane hosty, useKnownHosts). A store that opened read-only (unreadable, wrong shape, malformed entry or a newer format) is explained here, with its file path.
import { knownHostsDescription, readOnlyStoreNote, storageLabel } from '../../../../shared/ssh';
import { useI18n } from '../../i18n';
import { updateSettings } from '../../../../shared/state';
import { toast, update, useStore } from '../../store';
import { useSshStore } from '../../sshStore';
import { Button, Callout, Switch } from '../../ui';
import { SettingRow, SettingsGroup } from '../SettingRow';
import { SshThemeSettings } from './SshThemePicker';
import { SshAutocompleteSettings } from './SshAutocompleteSettings';
import { SshBarSettings } from './SshBarSettings';
import { useKnownHosts } from './useKnownHosts';
import './ssh.css';

export function SshSettings() {
  const { tr, language } = useI18n();
  const vault = useSshStore((st) => st.vault);
  const restore = useStore((st) => st.s.settings.sshRestoreSessions === true);
  const { known, status, readOnly: hostsReadOnly, remove } = useKnownHosts();
  const vaultReadOnly = !!vault?.readOnly || !!status?.vaultReadOnly;
  const vaultNote = readOnlyStoreNote('vault', vaultReadOnly, status?.vaultFile);
  const hostsNote = readOnlyStoreNote('knownHosts', hostsReadOnly, status?.knownHostsFile);
  return <>
    <SettingsGroup>
      <SettingRow rowId="ssh-vault" title={tr('Sejf SSH')} hint={vault?.storage === 'unavailable' ? tr('Szyfrowanie systemowe jest niedostępne - klucze i hasła są trzymane tylko do zamknięcia aplikacji') : undefined}>
        <span>{tr(storageLabel(vault?.storage ?? 'unavailable'))}</span>
      </SettingRow>
      {vaultNote && <div role="alert"><Callout tone="warning" testId="ssh-banner-warn">{tr(vaultNote, { file: status?.vaultFile ?? '' })}</Callout></div>}
      <SettingRow rowId="forget-remembered-key-passphrases" title={tr('Zapomnij zapamiętane hasła kluczy')} hint={tr('Hasła kluczy wpisane z opcją „Pamiętaj do zamknięcia aplikacji”.')}>
        <Button onClick={() => void window.mc.ssh.forgetPassphrases().then(() => toast(tr('Zapomniano zapamiętane hasła kluczy')))}>{tr('Zapomnij')}</Button>
      </SettingRow>
    </SettingsGroup>
    <SettingsGroup title={tr('Przywracanie sesji')}>
      <SettingRow rowId="ssh-restore" title={tr('Przywracaj sesje SSH po ponownym uruchomieniu')} htmlFor="settings-ssh-restore"
        hint={tr('Komórki SSH połączone w chwili zamknięcia aplikacji łączą się ponownie po jej uruchomieniu (z pytaniem o klucz hosta lub hasło, gdy jest potrzebne) i wracają do ostatniego katalogu. Pozostałe komórki czekają na połączenie. Host z opcją „Łącz ponownie po uruchomieniu aplikacji” łączy się zawsze.')}>
        <Switch id="settings-ssh-restore" checked={restore} label={tr('Przywracaj sesje SSH po ponownym uruchomieniu')}
          onChange={(on) => update((st) => updateSettings(st, { sshRestoreSessions: on }))} />
      </SettingRow>
    </SettingsGroup>
    <SshThemeSettings />
    <SshBarSettings />
    <SettingsGroup title={tr('Znane hosty')}
      description={tr(knownHostsDescription(status?.knownHostsFile), { file: status?.knownHostsFile ?? '' })}>
      {hostsNote && <div role="alert"><Callout tone="warning" testId="ssh-banner-warn">{tr(hostsNote, { file: status?.knownHostsFile ?? '' })}</Callout></div>}
      {known && !known.length && <p className="ssh-dim">{tr('Brak znanych hostów')}</p>}
      {!!known?.length && (
        <table data-testid="ssh-known" className="ssh-known">
          <tbody>
            {known.map((k) => (
              <tr key={k.id}>
                <td>{k.display}</td><td>{k.keyType}</td><td><code data-testid="ssh-fingerprint" className="ssh-fingerprint">{k.fingerprint}</code></td>
                <td>{k.addedAt ? new Date(k.addedAt).toLocaleDateString(language) : '-'}</td>
                <td><Button size="sm" disabled={hostsReadOnly} aria-label={tr('Usuń {host}', { host: k.display })} onClick={() => remove(k.id)}>{tr('Usuń')}</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </SettingsGroup>
    <SshAutocompleteSettings />
  </>;
}
