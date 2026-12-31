// Settings, "Działanie aplikacji": whether agents may use the programs of this computer. Only there with the switch
// `computerControl` of the build.
import { useEffect, useState } from 'react';
import type { ControlStatus } from '../../../../shared/control';
import type { MessageKey } from '../../../../shared/i18n';
import { updateSettings } from '../../../../shared/state';
import { SettingRow, SettingsGroup } from '../../components/SettingRow';
import { useI18n } from '../../i18n';
import { update, useStore } from '../../store';
import { Switch } from '../../ui';

const WORDS: Readonly<Record<ControlStatus, MessageKey>> = {
  ready: 'Gotowe do użycia',
  windows: 'Działa tylko w systemie Windows.',
  paused: 'Automatyzacja jest wstrzymana.',
  keys: 'Inne programy zajęły skróty, którymi zatrzymuje się agenta: Ctrl+Alt+Esc, Ctrl+Alt+Shift+Esc i Ctrl+Alt+End.',
};

/** What it can do, that it always asks, and what a question cannot tell. Longer than a hint may be: who switches it on has to know all of it. */
const ABOUT = 'Agent w czacie może uruchomić program, kliknąć w nim i wpisać tekst. O każdy taki krok pyta i pokazuje, czego dotyczy. Program może zrobić więcej, niż mówi jego przycisk. Listę otwartych programów widzi bez pytania. Przeglądarek, terminali, menedżerów haseł i ustawień systemu agent nie używa.' satisfies MessageKey;

export function ControlSection() {
  const { tr } = useI18n();
  const isOn = useStore((st) => st.s.settings.computerUse === true);
  const isPaused = useStore((st) => st.s.automation.paused);
  const [status, setStatus] = useState<ControlStatus | null>(null);
  useEffect(() => {
    let isHere = true;
    void window.mc.control.status().then((now) => isHere && setStatus(now), () => undefined);
    return () => { isHere = false; };
  }, [isOn, isPaused]);

  const title = tr('Agenci mogą używać programów na tym komputerze');
  if (status === 'windows') {
    return <SettingsGroup title={tr('Sterowanie komputerem')}><SettingRow rowId="control" title={tr(WORDS.windows)}>{null}</SettingRow></SettingsGroup>;
  }
  return (
    <SettingsGroup title={tr('Sterowanie komputerem')} description={isOn && status && <span role="status">{tr(WORDS[status])}</span>}>
      <SettingRow rowId="control" title={title} hint={tr(ABOUT)} htmlFor="settings-control">
        <Switch id="settings-control" label={title} checked={isOn} onChange={(on) => update((st) => updateSettings(st, { computerUse: on || undefined }))} />
      </SettingRow>
    </SettingsGroup>
  );
}
