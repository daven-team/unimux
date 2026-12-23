// Settings > SSH, "Podpowiedzi poleceń": the switch of the SSH command autocomplete and the per-host command history
// behind it (kept by main on this computer only), which can be cleared host by host or all at once. A history file that
// opened read-only (newer version, not a history file, unreadable) is explained here with its path, like the vault's.
import { useEffect, useState } from 'react';
import type { SshHistoryStatus } from '../../../../shared/commandHistory';
import { updateSettings } from '../../../../shared/state';
import { useI18n } from '../../i18n';
import { askChoice, toast, update, useStore } from '../../store';
import { forgetHistory } from '../../terminals/sshAutocomplete';
import { Button, Callout, Switch } from '../../ui';
import { SettingRow, SettingsGroup } from '../SettingRow';

export function SshAutocompleteSettings() {
  const { tr } = useI18n();
  const enabled = useStore((st) => st.s.settings.sshAutocomplete !== false);
  const pathComplete = useStore((st) => st.s.settings.sshPathComplete !== false);
  const hosts = useStore((st) => st.s.sshHosts);
  const [status, setStatus] = useState<SshHistoryStatus | null>(null);
  const load = () => void window.mc.sshHistory.status().then(setStatus, () => setStatus({ counts: {}, readOnly: false, file: '' }));
  useEffect(load, []);
  const counts = status?.counts;
  const readOnly = !!status?.readOnly;
  const withHistory = hosts.filter((h) => (counts?.[h.id] ?? 0) > 0);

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

  return (
    <SettingsGroup title={tr('Podpowiedzi poleceń')} description={tr('Historia poleceń jest zapisywana tylko na tym komputerze, osobno dla każdego hosta, i nigdzie nie jest wysyłana. Polecenia zaczynające się od spacji oraz tekst wpisywany bez echa (hasła) nie są zapisywane.')}>
      <SettingRow rowId="ssh-autocomplete" title={tr('Podpowiedzi poleceń w terminalach SSH')} htmlFor="settings-ssh-autocomplete"
        hint={tr('Podczas pisania polecenia pod kursorem pojawiają się pasujące polecenia z historii hosta i jednowierszowe prompty z Biblioteki. Klawisze należą do powłoki; gdy lista jest widoczna, strzałka w dół wchodzi w nią, strzałka w prawo dopełnia szary tekst za kursorem, a Esc ją zamyka. Nie działa w programach pełnoekranowych (vim, htop, tmux).')}>
        <Switch id="settings-ssh-autocomplete" checked={enabled} label={tr('Podpowiedzi poleceń w terminalach SSH')}
          onChange={(on) => update((st) => updateSettings(st, { sshAutocomplete: on }))} />
      </SettingRow>
      <SettingRow rowId="ssh-path-complete" title={tr('Dopełnianie ścieżek z serwera')} htmlFor="settings-ssh-path-complete"
        hint={tr('Gdy wpisywane słowo jest ścieżką (po cd, ls, cat, vim, nano i podobnych poleceniach albo zawiera „/”), lista pokazuje pasujące pliki i foldery z serwera, foldery najpierw. Tab wstawia kolejne dopasowanie, Shift+Tab poprzednie, a Enter uruchamia polecenie. Folder jest odczytywany przez to samo połączenie SSH (polecenie ls), bez ponownego logowania.')}>
        <Switch id="settings-ssh-path-complete" checked={enabled && pathComplete} disabled={!enabled} label={tr('Dopełnianie ścieżek z serwera')}
          onChange={(on) => update((st) => updateSettings(st, { sshPathComplete: on }))} />
      </SettingRow>
      {readOnly && status?.file && (
        <div role="alert"><Callout tone="warning">
          {tr('Historia poleceń jest tylko do odczytu: plik {file} jest nieczytelny, ma nieprawidłowy format albo pochodzi z nowszej wersji aplikacji. Nowe polecenia nie są zapisywane, historii nie można wyczyścić, a plik pozostaje nietknięty. Napraw lub usuń ten plik i uruchom aplikację ponownie.', { file: status.file })}
        </Callout></div>
      )}
      {counts && !withHistory.length && <p className="ssh-dim">{tr('Brak zapisanej historii poleceń')}</p>}
      {withHistory.map((h) => (
        <SettingRow rowId={`history-${h.id}`} key={h.id} title={h.label} hint={tr('Poleceń w historii: {count}', { count: counts![h.id] })}>
          <Button disabled={readOnly} aria-label={`${tr('Wyczyść historię poleceń')}: ${h.label}`} onClick={() => void clear(h.id)}>{tr('Wyczyść')}</Button>
        </SettingRow>
      ))}
      {withHistory.length > 1 && (
        <SettingRow rowId="clear-all-command-history" title={tr('Wyczyść całą historię poleceń')}>
          <Button variant="danger" disabled={readOnly} onClick={() => void clear(null)}>{tr('Wyczyść')}</Button>
        </SettingRow>
      )}
    </SettingsGroup>
  );
}
