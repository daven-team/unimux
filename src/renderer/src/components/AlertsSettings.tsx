import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ALERT_EVENTS, isTime, normalizeVolume, type AlertEventId, type AlertSettings, type SoundChoice } from '../../../shared/alerts';
import { SOUND_PRESETS, getPreset } from '../../../shared/soundPresets';
import { updateSettings } from '../../../shared/state';
import type { MessageKey } from '../../../shared/i18n';
import { previewVolume, testAlert } from '../alerts';
import { useI18n } from '../i18n';
import { getS, toast, update, useStore } from '../store';
import { Button, Input, Select, Switch } from '../ui';
import { SettingRow, SettingsGroup } from './SettingRow';
import { openAccountSettings } from './UsageAutoSwitch';
import './alertsSettings.css';
import './percentSlider.css';

const EVENT_LABELS: Record<AlertEventId, MessageKey> = {
  done: 'Skończył pracę',
  attention: 'Potrzebuje Ciebie',
  error: 'Błąd',
};

/** Value of the sound select for a choice: off, system, file or preset:<id>. */
const selectValue = (sound: SoundChoice) => (sound.kind === 'preset' ? `preset:${sound.id}` : sound.kind);

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/**
 * The "Notifications and sounds" settings: one row per agent event, volume, the active-window option and quiet hours.
 * 1.1.2: the limit warnings and the account switcher moved to their own section (AccountsSettings).
 */
export function AlertsSettings() {
  const { tr } = useI18n();
  const alerts = useStore((st) => st.s.settings.alerts);
  const [testing, setTesting] = useState<AlertEventId | null>(null);
  // The slider keeps a local draft while it is dragged; the state edit (and the preview) happen once it is released.
  const [draft, setDraft] = useState<number | null>(null);
  const [announce, setAnnounce] = useState('');
  const dragging = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const setAlerts = (change: (current: AlertSettings) => AlertSettings) =>
    update((st) => updateSettings(st, { alerts: change(st.settings.alerts) }));
  const setEvent = (event: AlertEventId, patch: Partial<AlertSettings['events'][AlertEventId]>) =>
    setAlerts((a) => ({ ...a, events: { ...a.events, [event]: { ...a.events[event], ...patch } } }));

  const pickFile = async (event: AlertEventId) => {
    const path = await window.mc.pickSoundFile();
    if (path) setEvent(event, { sound: { kind: 'file', path } });
  };
  const chooseSound = (event: AlertEventId, value: string) => {
    if (value === 'file') { void pickFile(event); return; } // the choice changes only once a file was picked
    if (value === 'off' || value === 'system') setEvent(event, { sound: { kind: value } });
    else if (value.startsWith('preset:')) {
      const preset = getPreset(value.slice('preset:'.length));
      if (preset) setEvent(event, { sound: { kind: 'preset', id: preset.id } });
    }
  };
  const test = async (event: AlertEventId) => {
    setTesting(event);
    try {
      const kind = getS().settings.alerts.events[event].sound.kind;
      if (!(await testAlert(event))) {
        toast(kind === 'file' ? tr('Nie udało się odtworzyć pliku, użyto dźwięku systemowego.') : tr('Nie udało się odtworzyć dźwięku, użyto dźwięku systemowego.'), 'error');
      }
    } finally {
      setTesting(null);
    }
  };
  const savedPercent = Math.round(alerts.volume * 100);
  const volumePercent = draft ?? savedPercent;
  const commitVolume = (percent: number) => {
    window.clearTimeout(timer.current);
    dragging.current = false;
    setDraft(null);
    if (percent === savedPercent) return;
    const volume = normalizeVolume(percent / 100, alerts.volume);
    setAlerts((a) => ({ ...a, volume }));
    setAnnounce(tr('Głośność ustawiona na {value}%', { value: percent }));
    void previewVolume(volume);
  };
  const quiet = alerts.quietHours;
  const setQuiet = (patch: Partial<typeof quiet>) => setAlerts((a) => ({ ...a, quietHours: { ...a.quietHours, ...patch } }));

  return <>
    <SettingsGroup>
      <SettingRow rowId="alerts-enabled" title={tr('Powiadomienia i dźwięki')} htmlFor="settings-alerts-enabled" hint={tr('Wyłącz, aby agenci niczego nie sygnalizowali: ani okienkami, ani dźwiękiem. Ustawienia poniżej zostają zapamiętane.')}>
        <Switch id="settings-alerts-enabled" label={tr('Powiadomienia i dźwięki')} checked={alerts.enabled} onChange={(enabled) => setAlerts((a) => ({ ...a, enabled }))} />
      </SettingRow>
    </SettingsGroup>
    <fieldset className="alert-fieldset" disabled={!alerts.enabled}>
    <SettingsGroup title={tr('Zdarzenia agentów')} description={tr('Dwie niezależne rzeczy dla każdego zdarzenia: okienko powiadomienia w rogu ekranu (przełącznik) i dźwięk (lista). Domyślnie włączone jest jedno i drugie. Dotyczy agentów Claude i Codex. Test odtwarza dźwięk i pokazuje przykładowe okienko.')}>
      <div className="alert-events" role="group" aria-label={tr('Powiadomienia i dźwięki')}>
        <div className="alert-event-head" aria-hidden="true"><span /><span>{tr('Okienko w rogu ekranu')}</span><span>{tr('Dźwięk')}</span></div>
        {ALERT_EVENTS.map((event) => {
          const config = alerts.events[event];
          const label = tr(EVENT_LABELS[event]);
          return <div key={event} data-testid={`alert-event-row-${event}`} className="alert-event-row" role="group" aria-label={label} data-event={event}>
            <label className="alert-event-name" htmlFor={`settings-alert-notify-${event}`}><span className={`alert-dot ${event}`} />{label}</label>
            <Switch id={`settings-alert-notify-${event}`} label={tr('Powiadomienie systemowe: {event}', { event: label })} checked={config.notify} onChange={(notify) => setEvent(event, { notify })} />
            <div className="alert-event-sound">
              <Select id={`settings-alert-sound-${event}`} aria-label={tr('Dźwięk: {event}', { event: label })}
                value={selectValue(config.sound)} onChange={(e) => chooseSound(event, e.target.value)}>
                <option value="off">{tr('Bez dźwięku')}</option>
                {SOUND_PRESETS.map((preset) => <option key={preset.id} value={`preset:${preset.id}`}>{tr(preset.label)}</option>)}
                <option value="system">{tr('Sygnał systemu (bez regulacji głośności)')}</option>
                <option value="file">{tr('Własny plik...')}</option>
              </Select>
              <Button testId="alert-test" disabled={testing === event} aria-label={tr('Test: {event}', { event: label })}
                onClick={() => void test(event)}>{tr('Test')}</Button>
            </div>
            {config.sound.kind === 'file' && <div className="alert-file">
              <span title={config.sound.path}>{fileName(config.sound.path)}</span>
              <Button size="sm" aria-label={tr('Wybierz plik dla zdarzenia: {event}', { event: label })} onClick={() => void pickFile(event)}>{tr('Wybierz plik...')}</Button>
            </div>}
          </div>;
        })}
      </div>
    </SettingsGroup>
    <SettingsGroup title={tr('Ogólne')}>
      <SettingRow rowId="alert-volume" title={tr('Głośność')} htmlFor="settings-alert-volume">
        <span className="threshold-slider">
        <input id="settings-alert-volume" type="range" min={0} max={100} value={volumePercent} aria-valuetext={`${volumePercent}%`}
          style={{ '--fill': volumePercent / 100 } as CSSProperties}
          onPointerDown={() => { dragging.current = true; }}
          onPointerUp={(e) => commitVolume(Number(e.currentTarget.value))}
          onPointerCancel={(e) => commitVolume(Number(e.currentTarget.value))}
          onKeyUp={(e) => commitVolume(Number(e.currentTarget.value))}
          onBlur={(e) => commitVolume(Number(e.currentTarget.value))}
          onChange={(e) => {
            const percent = Number(e.target.value);
            setDraft(percent);
            window.clearTimeout(timer.current);
            // Changes that come with no pointer or key release (assistive technology) are committed after a short pause.
            if (!dragging.current) timer.current = window.setTimeout(() => commitVolume(percent), 300);
          }} />
        <span className="threshold-slider-value" aria-hidden="true">{volumePercent}%</span>
        </span>
        <span className="sr-only" role="status">{announce}</span>
      </SettingRow>
      <SettingRow rowId="alert-focused" title={tr('Powiadamiaj i graj dźwięk także w aktywnym oknie')} htmlFor="settings-alert-focused" hint={tr('Domyślnie, gdy patrzysz na komórkę w aktywnym oknie aplikacji, nie dostajesz ani powiadomienia, ani dźwięku. Po włączeniu dostaniesz je zawsze, gdy agent skończy pracę, potrzebuje Ciebie albo zgłosi błąd.')}>
        <Switch id="settings-alert-focused" label={tr('Powiadamiaj i graj dźwięk także w aktywnym oknie')} checked={alerts.notifyWhenFocused} onChange={(notifyWhenFocused) => setAlerts((a) => ({ ...a, notifyWhenFocused }))} />
      </SettingRow>
      <SettingRow rowId="alert-actions" title={tr('Przyciski w powiadomieniach o zgodę')} htmlFor="settings-alert-actions" hint={tr('Gdy agent prosi o zgodę na użycie narzędzia, powiadomienie ma przyciski Zezwól, Odrzuć i Pokaż. Zezwól i Odrzuć odpowiadają tylko wtedy, gdy to samo okno zgody jest wciąż otwarte i nic w komórce się nie zmieniło; inaczej tylko pokazują komórkę. Dotyczy Claude Code i Codex.')}>
        <Switch id="settings-alert-actions" label={tr('Przyciski w powiadomieniach o zgodę')} checked={alerts.notificationActions} onChange={(notificationActions) => setAlerts((a) => ({ ...a, notificationActions }))} />
      </SettingRow>
      <SettingRow rowId="alert-flash" title={tr('Zwróć uwagę na okno, gdy agent potrzebuje Ciebie')} htmlFor="settings-alert-flash" hint={tr('Tylko gdy okno nie jest aktywne. Windows: przycisk aplikacji na pasku zadań miga, aż przejdziesz do okna. macOS: ikona w Docku podskakuje raz.')}>
        <Switch id="settings-alert-flash" label={tr('Zwróć uwagę na okno, gdy agent potrzebuje Ciebie')} checked={alerts.flashWindow} onChange={(flashWindow) => setAlerts((a) => ({ ...a, flashWindow }))} />
      </SettingRow>
      <SettingRow rowId="quiet-enabled" title={tr('Godziny ciszy')} htmlFor="settings-quiet-enabled" hint={`${tr('Nie powiadamiaj i nie graj dźwięku w godzinach ciszy')}. ${tr('Ciche godziny mogą przechodzić przez północ, np. od 22:00 do 07:00.')}`}>
        <div className="alert-quiet">
          <label htmlFor="settings-quiet-start">{tr('Od')}</label>
          <Input id="settings-quiet-start" type="time" value={quiet.start} disabled={!quiet.enabled} onChange={(start) => { if (isTime(start)) setQuiet({ start }); }} />
          <label htmlFor="settings-quiet-end">{tr('Do')}</label>
          <Input id="settings-quiet-end" type="time" value={quiet.end} disabled={!quiet.enabled} onChange={(end) => { if (isTime(end)) setQuiet({ end }); }} />
        </div>
        <Switch id="settings-quiet-enabled" label={tr('Godziny ciszy')} checked={quiet.enabled} onChange={(enabled) => setQuiet({ enabled })} />
      </SettingRow>
    </SettingsGroup>
    </fieldset>
    {/* 1.1.2: the limit warnings and the switcher have their own section now; this row leads there. */}
    <SettingsGroup>
      <SettingRow rowId="limit-warnings-and-the-account-switcher" title={tr('Ostrzeżenia o limitach i Switcher kont')} hint={tr('Są teraz w sekcji „Konta i limity”.')}>
        <Button onClick={() => openAccountSettings('settings-limits-enabled')}>{tr('Otwórz')}</Button>
      </SettingRow>
    </SettingsGroup>
    {/* 1.1.2: the Dock badge only (the Windows taskbar overlay is gone). */}
    {window.mc.platform === 'darwin' && <SettingsGroup title={tr('Pasek zadań i Dock')}>
      <SettingRow rowId="taskbar-badge" title={tr('Liczba agentów czekających na Ciebie')} htmlFor="settings-taskbar-badge" hint={tr('Plakietka z liczbą na ikonie w Docku. Liczą się agenci, którzy czekają na zgodę albo odpowiedź, we wszystkich oknach; wyciszone komórki nie.')}>
        <Switch id="settings-taskbar-badge" label={tr('Liczba agentów czekających na Ciebie')} checked={alerts.taskbarBadge} onChange={(taskbarBadge) => setAlerts((a) => ({ ...a, taskbarBadge }))} />
      </SettingRow>
    </SettingsGroup>}
  </>;
}
