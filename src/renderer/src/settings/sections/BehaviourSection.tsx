// Settings, section "Działanie aplikacji": what unimux does outside its window. Its settings belong to this computer
// (settings/behaviour.ts); a row shows once the part it switches is there (settings/services.ts).
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { SettingRow, SettingsGroup } from '../../components/SettingRow';
import { useFeatureFlags } from '../../features';
import { useI18n } from '../../i18n';
import { SegmentedControl, Select, Skeleton, Switch } from '../../ui';
import { Problem } from '../../ui/Problem';
import type { MessageKey } from '../../../../shared/i18n';
import type { Behaviour, DeskDisplay } from '../../../../shared/desk';
import { isOut, readBehaviour, setBehaviour, setStartWithSystem, useBehaviour, useComputer } from '../behaviour';
import { BrowserSection } from './BrowserSection';
import { ControlSection } from './ControlSection';
import { serviceShown, type ServiceId } from '../services';

type KeepAwake = NonNullable<Behaviour['keepAwake']>;
const KEEP_AWAKE: ReadonlyArray<{ value: KeepAwake; label: MessageKey }> = [
  { value: 'working', label: 'Gdy agenci pracują' },
  { value: 'always', label: 'Zawsze, gdy działa unimux' },
  { value: 'never', label: 'Nigdy' },
];

/** On which displays the island is: all of them, the main one or one of several, which are counted from the left. */
function IslandScreens({ chosen, disabled }: { chosen: string | undefined; disabled: boolean }) {
  const { tr } = useI18n();
  const [displays, setDisplays] = useState<readonly DeskDisplay[]>([]);
  useEffect(() => { void window.mc.desk.displays().then(setDisplays, () => undefined); }, []);
  const several = displays.length > 1 ? displays : [];
  const isGone = chosen !== undefined && chosen !== 'main' && !several.some(({ name }) => name === chosen);
  return (
    <Select id="settings-island-screens" value={chosen ?? ''} disabled={disabled} onChange={(e) => void setBehaviour({ island: { screens: e.target.value || null } })}>
      <option value="">{tr('Na wszystkich ekranach')}</option>
      <option value="main">{tr('Na głównym ekranie')}</option>
      {several.map(({ name, width, height }, n) => <option key={name} value={name}>{tr('Ekran {n} ({size})', { n: n + 1, size: `${width} x ${height}` })}</option>)}
      {isGone && <option value={chosen}>{tr('Ekran, który jest odłączony')}</option>}
    </Select>
  );
}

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
  const card = (rows: Partial<Record<ServiceId, ReactNode>>): ReactNode => {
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
  const [hasIsland, hasDock] = [isOut(now.island), isOut(now.dock)];
  /** One that is hidden for a while comes back with the switch. */
  const comes = (on: boolean) => (on ? { on: null, hiddenUntil: null } : { on: false });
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
      island: <Fragment key="island">
        {toggle('island', tr('Wyspa'), tr('Mała pigułka u góry ekranu.'), hasIsland, (on) => void setBehaviour({ island: comes(on) }))}
        <SettingRow rowId="island-screens" title={tr('Gdzie jest wyspa')} htmlFor="settings-island-screens">
          <IslandScreens chosen={now.island?.screens} disabled={!hasIsland} />
        </SettingRow>
      </Fragment>,
    })}
    {card({
      dock: <Fragment key="dock">
        {toggle('dock', tr('Dok agentów'), tr('Twoi agenci przy krawędzi ekranu.'), hasDock, (on) => void setBehaviour({ dock: comes(on) }))}
        <SettingRow rowId="dock-edge" title={tr('Strona doku')}>
          <SegmentedControl ariaLabel={tr('Strona doku')} testId="settings-dock-edge" disabled={!hasDock} value={now.dock?.edge ?? 'right'}
            options={[{ value: 'left', label: tr('Z lewej') }, { value: 'right', label: tr('Z prawej') }]}
            onChange={(edge) => void setBehaviour({ dock: { edge: edge === 'left' ? 'left' : null } })} />
        </SettingRow>
        {toggle('dock-auto-hide', tr('Chowaj dok, gdy coś go zasłania'), tr('Wysuwa się, gdy najedziesz na krawędź ekranu.'),
          now.dock?.autoHide === true, (on) => void setBehaviour({ dock: { autoHide: on ? true : null } }), !hasDock)}
      </Fragment>,
    })}
    {flags.agentBrowser && <BrowserSection />}
    {flags.computerControl && <ControlSection />}
  </>;
}
