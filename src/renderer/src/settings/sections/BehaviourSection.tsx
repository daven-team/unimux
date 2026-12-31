// Settings, section "Działanie aplikacji": what unimux does outside its window. Its settings belong to this computer
// (settings/behaviour.ts); a row shows once the part it switches is there (settings/services.ts).
import type { ReactNode } from 'react';
import { SettingRow, SettingsGroup } from '../../components/SettingRow';
import { useFeatureFlags } from '../../features';
import { useI18n } from '../../i18n';
import { Select, Skeleton, Switch } from '../../ui';
import { Problem } from '../../ui/Problem';
import type { MessageKey } from '../../../../shared/i18n';
import type { Behaviour } from '../../../../shared/desk';
import { readBehaviour, setBehaviour, setStartWithSystem, useBehaviour, useComputer } from '../behaviour';
import { BrowserSection } from './BrowserSection';
import { ControlSection } from './ControlSection';
import { serviceShown, type ServiceId } from '../services';

type KeepAwake = NonNullable<Behaviour['keepAwake']>;
const KEEP_AWAKE: ReadonlyArray<{ value: KeepAwake; label: MessageKey }> = [
  { value: 'working', label: 'Gdy agenci pracują' },
  { value: 'always', label: 'Zawsze, gdy działa unimux' },
  { value: 'never', label: 'Nigdy' },
];

export function BehaviourSection() {
  const { tr } = useI18n();
  const flags = useFeatureFlags();
  const { now, isFailed } = useBehaviour();
  const computer = useComputer();
  if (!now) {
    return isFailed
      ? <Problem action={{ label: tr('Spróbuj ponownie'), onClick: () => void readBehaviour() }}>{tr('Nie udało się wczytać tego widoku.')}</Problem>
      : <Skeleton lines={3} />;
  }
  /** A card for those of its rows that are there. */
  const card = (rows: Partial<Record<ServiceId, ReactNode>>) => {
    const shown = (Object.keys(rows) as ServiceId[]).filter((id) => serviceShown(id, flags));
    return shown.length > 0 && <SettingsGroup>{shown.map((id) => rows[id])}</SettingsGroup>;
  };
  const toggle = (rowId: string, title: string, hint: string | undefined, checked: boolean, onChange: (on: boolean) => void, disabled = false) => (
    <SettingRow key={rowId} rowId={rowId} title={title} htmlFor={`settings-${rowId}`} hint={hint}>
      <Switch id={`settings-${rowId}`} label={title} checked={checked} disabled={disabled} onChange={onChange} />
    </SettingRow>
  );

  const startBlocked = computer?.startBlocked;
  const awake = now.keepAwake ?? 'working';
  return <>
    {card({
      startWithSystem: toggle('start-with-system', tr('Uruchamiaj unimux razem z systemem'),
        startBlocked === 'taskManager' ? tr('Wyłączone w Menedżerze zadań. Włącz tutaj, aby przywrócić.')
          : startBlocked === 'unavailable' ? tr('Ten komputer nie pozwala tego ustawić.') : tr('Startuje po cichu, bez otwierania okna.'),
        computer?.startWithSystem === true && startBlocked === undefined, (on) => void setStartWithSystem(on), computer === null || startBlocked === 'unavailable'),
      background: toggle('background', tr('Zostaw unimux w tle po zamknięciu okna'), tr('Agenci i zaplanowane zadania pracują dalej.'),
        now.background === true, (on) => void setBehaviour({ background: on })),
      keepAwake: (
        <SettingRow key="keep-awake" rowId="keep-awake" title={tr('Nie usypiaj komputera')} htmlFor="settings-keep-awake" hint={awake === 'never' ? undefined
          : computer?.hasBattery ? tr('Tylko przy zasilaniu z sieci. Ekran może się wyłączyć.') : tr('Ekran może się wyłączyć.')}>
          <Select id="settings-keep-awake" value={awake} onChange={(e) => {
            const value = e.target.value as KeepAwake;
            void setBehaviour({ keepAwake: value === 'working' ? null : value });
          }}>
            {KEEP_AWAKE.map(({ value, label }) => <option key={value} value={value}>{tr(label)}</option>)}
          </Select>
        </SettingRow>
      ),
    })}
    {card({
      island: toggle('island', tr('Wyspa'), tr('Mała pigułka u góry ekranu.'), now.island?.on !== false, (on) => void setBehaviour({ island: { on: on ? null : false } })),
      dock: toggle('dock', tr('Dok agentów'), tr('Twoi agenci przy krawędzi ekranu.'), now.dock?.on !== false, (on) => void setBehaviour({ dock: { on: on ? null : false } })),
    })}
    {flags.agentBrowser && <BrowserSection />}
    {flags.computerControl && <ControlSection />}
  </>;
}
