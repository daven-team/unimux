import { useEffect, useRef, useState } from 'react';
import { ALERT_EVENTS, isTime, normalizeVolume, type AlertEventId, type AlertSettings, type SoundChoice } from '../../../shared/alerts';
import { isPackChosen, withSoundPack, type SoundPack } from '../../../shared/soundPack';
import { SOUND_PRESETS, getPreset } from '../../../shared/soundPresets';
import { updateSettings } from '../../../shared/state';
import type { MessageKey } from '../../../shared/i18n';
import { previewSound, previewVolume } from '../alerts';
import { useI18n } from '../i18n';
import { findSoundPacks, loadSoundPack } from '../soundPacks';
import { getS, toast, update, useStore } from '../store';
import { Input, Select, Slider, Switch } from '../ui';
import { SettingRow, SettingsGroup } from './SettingRow';
import './alertsSettings.css';

const EVENT_LABELS: Record<AlertEventId, MessageKey> = {
  done: 'Gotowe',
  attention: 'Potrzebują Cię',
  error: 'Błąd',
};

/** Value of the sound select for a choice: off, system, file or preset:<id>. */
const selectValue = (sound: SoundChoice) => (sound.kind === 'preset' ? `preset:${sound.id}` : sound.kind);

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** Settings, section "Powiadomienia": the switch of all, a pack of sounds for all events, one row per event of an agent, the volume and the quiet hours. */
export function AlertsSettings() {
  const { tr } = useI18n();
  const alerts = useStore((st) => st.s.settings.alerts);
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

  /** A sound is heard as soon as it is chosen. */
  const play = async (event: AlertEventId, kind: SoundChoice['kind']) => {
    if (kind === 'off' || await previewSound(event)) return;
    toast(kind === 'file' ? tr('Nie udało się odtworzyć pliku, użyto dźwięku systemowego.') : tr('Nie udało się odtworzyć dźwięku, użyto dźwięku systemowego.'), 'error');
  };
  const setSound = async (event: AlertEventId, sound: SoundChoice) => {
    setEvent(event, { sound });
    await play(event, sound.kind);
  };
  const chooseSound = async (event: AlertEventId, value: string) => {
    if (value === 'pick') {
      // The choice changes only once a file was picked.
      const path = await window.mc.pickSoundFile();
      if (path) await setSound(event, { kind: 'file', path });
    } else if (value === 'off' || value === 'system') await setSound(event, { kind: value });
    else if (value.startsWith('preset:')) {
      const preset = getPreset(value.slice('preset:'.length));
      if (preset) await setSound(event, { kind: 'preset', id: preset.id });
    }
  };
  const [packs, setPacks] = useState<SoundPack[]>([]);
  useEffect(() => {
    let isShown = true;
    void findSoundPacks(getS().settings.alerts.events).then((found) => { if (isShown) setPacks(found); });
    return () => { isShown = false; };
  }, []);
  const chosenPack = packs.find((pack) => isPackChosen(pack, alerts.events));
  const choosePack = async (value: string) => {
    let pack = packs.find(({ folder }) => folder === value);
    if (value === 'pick') {
      const folder = await window.mc.pickFolder();
      if (!folder) return;
      const picked = await loadSoundPack(folder);
      if (!picked) { toast(tr('W tym folderze nie ma paczki dźwięków.'), 'error'); return; }
      setPacks((all) => [...all.filter((other) => other.folder !== picked.folder), picked]);
      pack = picked;
    }
    if (!pack) return;
    const chosen = pack;
    setAlerts((a) => ({ ...a, events: withSoundPack(a.events, chosen) }));
    const first = ALERT_EVENTS.find((event) => chosen.sounds[event] !== undefined);
    if (first) await play(first, 'file');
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
      <SettingRow rowId="alerts-enabled" title={tr('Powiadomienia i dźwięki')} htmlFor="settings-alerts-enabled">
        <Switch id="settings-alerts-enabled" label={tr('Powiadomienia i dźwięki')} checked={alerts.enabled} onChange={(enabled) => setAlerts((a) => ({ ...a, enabled }))} />
      </SettingRow>
    </SettingsGroup>
    <fieldset className="alert-fieldset" disabled={!alerts.enabled}>
    <SettingsGroup>
      <SettingRow rowId="sound-pack" title={tr('Paczka dźwięków')} htmlFor="settings-sound-pack">
        <Select id="settings-sound-pack" aria-label={tr('Paczka dźwięków')} value={chosenPack?.folder ?? 'none'} onChange={(e) => void choosePack(e.target.value)}>
          {!chosenPack && <option value="none">{tr('Brak')}</option>}
          {packs.map((pack) => <option key={pack.folder} value={pack.folder}>{pack.name}</option>)}
          <option value="pick">{tr('Wybierz folder...')}</option>
        </Select>
      </SettingRow>
      {ALERT_EVENTS.map((event) => {
        const { notify, sound } = alerts.events[event];
        const label = tr(EVENT_LABELS[event]);
        return <SettingRow key={event} rowId={`alert-${event}`} title={label} htmlFor={`settings-alert-notify-${event}`}>
          <Select id={`settings-alert-sound-${event}`} aria-label={tr('Dźwięk: {event}', { event: label })} value={selectValue(sound)} onChange={(e) => void chooseSound(event, e.target.value)}>
            <option value="off">{tr('Bez dźwięku')}</option>
            {SOUND_PRESETS.map((preset) => <option key={preset.id} value={`preset:${preset.id}`}>{tr(preset.label)}</option>)}
            <option value="system">{tr('Sygnał systemu')}</option>
            {sound.kind === 'file' && <option value="file">{fileName(sound.path)}</option>}
            <option value="pick">{tr('Własny plik...')}</option>
          </Select>
          <Switch id={`settings-alert-notify-${event}`} label={tr('Powiadomienie systemowe: {event}', { event: label })} checked={notify} onChange={(on) => setEvent(event, { notify: on })} />
        </SettingRow>;
      })}
      <SettingRow rowId="alert-volume" title={tr('Głośność')} htmlFor="settings-alert-volume">
        <Slider id="settings-alert-volume" min={0} max={100} value={volumePercent} shown={`${volumePercent}%`}
          onPointerDown={() => { dragging.current = true; }}
          onPointerUp={(e) => commitVolume(Number(e.currentTarget.value))}
          onPointerCancel={(e) => commitVolume(Number(e.currentTarget.value))}
          onKeyUp={(e) => commitVolume(Number(e.currentTarget.value))}
          onBlur={(e) => commitVolume(Number(e.currentTarget.value))}
          onChange={(percent) => {
            setDraft(percent);
            window.clearTimeout(timer.current);
            // Changes that come with no pointer or key release (assistive technology) are committed after a short pause.
            if (!dragging.current) timer.current = window.setTimeout(() => commitVolume(percent), 300);
          }} />
        <span className="sr-only" role="status">{announce}</span>
      </SettingRow>
      <SettingRow rowId="quiet-enabled" title={tr('Godziny ciszy')} htmlFor="settings-quiet-enabled">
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
  </>;
}
