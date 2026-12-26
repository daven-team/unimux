// Settings, section "Zaawansowane": what a few users need. A list is one row with its count and opens on a page of its own; under
// the card stands what is less safe than the default and what an earlier version had set. The row ids are in settings/registry.ts.
import { useEffect, useState } from 'react';
import { MediaSpaceRow } from '../../agent/MediaSpaceRow';
import { openSkillsView } from '../../catalog/views';
import { SettingLink, SettingRow, SettingsGroup } from '../../components/SettingRow';
import { useFeatureFlags } from '../../features';
import { useI18n } from '../../i18n';
import { setRoutinesOn, useRoutinesOn } from '../../routines/routineActions';
import { useSshStore } from '../../sshStore';
import { update, useStore } from '../../store';
import { Button, NumberField, Select, Switch } from '../../ui';
import { delegationOf, MAX_AGENTS_MAX, MAX_AGENTS_MIN } from '../../../../shared/delegation';
import { trustedHosts } from '../../../../shared/linkTrust';
import { readOnlyStoreNote, storageLabel } from '../../../../shared/ssh';
import { updateSettings } from '../../../../shared/state';
import { DEFAULT_SCROLLBACK_LINES, normalizeScrollback, SCROLLBACK_CHOICES } from '../../../../shared/terminalLimits';
import type { Settings } from '../../../../shared/types';
import { restartUnimux, setBehaviour, useBehaviour } from '../behaviour';
import { questionsStayOn } from '../registry';
import { serviceShown } from '../services';
import { Leftovers } from './Leftovers';

/** What a call answers once; null until then and when it fails. */
function useAnswer<T>(isAsked: boolean, ask: () => Promise<T>): T | null {
  const [answer, setAnswer] = useState<T | null>(null);
  useEffect(() => {
    if (!isAsked) return;
    let isShown = true;
    ask().then((value) => { if (isShown) setAnswer(value); }, () => undefined);
    return () => { isShown = false; };
  }, [isAsked]);
  return answer;
}

/** Drawing without the graphics card; it counts from the next start. */
function GraphicsRow() {
  const { tr } = useI18n();
  const { now } = useBehaviour();
  const [isChanged, setChanged] = useState(false);
  const title = tr('Używaj karty graficznej');
  const restart = restartUnimux();
  return (
    <SettingRow rowId="graphics" title={title} htmlFor="settings-graphics" hint={tr('Wyłącz, gdy widzisz czarne plamy lub migotanie. Działa po ponownym uruchomieniu.')}>
      {isChanged && restart && <Button onClick={restart}>{tr('Uruchom ponownie')}</Button>}
      <Switch id="settings-graphics" label={title} checked={now?.graphics !== 'off'} disabled={now === null} onChange={(on) => {
        setChanged(!isChanged);
        void setBehaviour({ graphics: on ? null : 'off' });
      }} />
    </SettingRow>
  );
}

function VaultRow() {
  const { tr } = useI18n();
  const vault = useSshStore((st) => st.vault);
  const status = useAnswer(true, () => window.mc.ssh.storageStatus());
  const note = readOnlyStoreNote('vault', !!vault?.readOnly || !!status?.vaultReadOnly, status?.vaultFile);
  const hint = note ? <span role="alert" data-testid="ssh-banner-warn">{tr(note, { file: status?.vaultFile ?? '' })}</span>
    : vault?.storage === 'unavailable' ? tr('Klucze i hasła znikają po zamknięciu aplikacji.') : undefined;
  return <SettingRow rowId="ssh-vault" title={tr('Sejf haseł')} hint={hint}><span className="setting-value">{tr(storageLabel(vault?.storage ?? 'unavailable'))}</span></SettingRow>;
}

export function AdvancedSection() {
  const { tr, language } = useI18n();
  const flags = useFeatureFlags();
  const state = useStore((st) => st.s);
  const { settings, profiles } = state;
  const hasRoutines = useRoutinesOn();
  const folders = useAnswer(flags.agentMode, () => window.mc.chat.trustedFolders());
  const scripts = useAnswer(flags.dashboard, () => window.mc.dashboard.scripts());
  const setSetting = (patch: Partial<Settings>) => update((st) => updateSettings(st, patch));
  const count = (n: number | undefined) => (n === undefined ? undefined : n === 0 ? tr('Brak') : String(n));
  const hosts = trustedHosts(settings.trustedLinkHosts).length;

  return <>
    <SettingsGroup>
      <SettingLink rowId="profiles" title={tr('Własne polecenia terminala')} value={count(profiles.length)} page="profiles" />
      <SettingLink rowId="mcpServers" title={tr('Własne serwery MCP')} value={count(settings.mcpServers?.length ?? 0)} page="mcpServers" />
      <SettingRow rowId="delegation-max" title={tr('Najwięcej agentów naraz')} htmlFor="settings-delegation-max">
        <NumberField id="settings-delegation-max" className="setting-number" min={MAX_AGENTS_MIN} max={MAX_AGENTS_MAX} value={delegationOf(state).maxAgents}
          onChange={(maxAgents) => update((st) => updateSettings(st, { delegation: { ...delegationOf(st), maxAgents } }))} />
      </SettingRow>
      {flags.agentMode && <SettingLink rowId="trustedFolders" title={tr('Zaufane foldery')} value={count(folders?.length)} page="trustedFolders" />}
      {hosts > 0 && <SettingLink rowId="links-opened-without-asking" title={tr('Zaufane strony')} value={count(hosts)} page="trustedLinks" />}
      {flags.dashboard && <SettingLink rowId="scripts" title={tr('Skrypty kart')} value={settings.dashboardScriptsPaused ? tr('Wstrzymane') : count(scripts?.length)} page="scripts" />}
      {flags.agentMode && (
        <SettingRow rowId="routinesEnabled" title={tr('Uruchamiaj zadania z harmonogramu')} htmlFor="settings-routinesEnabled" hint={tr('Harmonogram uruchamia agentów bez Ciebie i zużywa Twoją subskrypcję.')}>
          <Switch id="settings-routinesEnabled" label={tr('Uruchamiaj zadania z harmonogramu')} checked={hasRoutines} onChange={setRoutinesOn} />
        </SettingRow>
      )}
      {flags.agentMode && <SettingLink rowId="skills" title={tr('Umiejętności')} onOpen={openSkillsView} />}
      <SettingLink rowId="agent-sql-ask" title={tr('Zapytania SQL, które zawsze pytają')} value={settings.agentSqlAskFunctions?.length || undefined} page="sqlAsk" />
      <SettingRow rowId="scrollback" title={tr('Historia terminala (wiersze)')} htmlFor="settings-scrollback">
        <Select id="settings-scrollback" value={settings.scrollbackLines} onChange={(e) => setSetting({ scrollbackLines: normalizeScrollback(Number(e.target.value)) })}>
          {SCROLLBACK_CHOICES.map((lines) => <option key={lines} value={lines}>
            {lines === DEFAULT_SCROLLBACK_LINES ? tr('{count} (domyślnie)', { count: lines.toLocaleString(language) }) : lines.toLocaleString(language)}
          </option>)}
        </Select>
      </SettingRow>
      {flags.agentMode && <MediaSpaceRow />}
      {flags.usageLedger && <SettingLink rowId="usage" title={tr('Historia użycia')} page="usage" />}
      <VaultRow />
      <SettingRow rowId="data-folder" title={tr('Folder danych')}>
        <Button testId="settings-data-folder" aria-label={`${tr('Otwórz')}: ${tr('Folder danych')}`} onClick={() => window.mc.openDataFolder()}>{tr('Otwórz')}</Button>
      </SettingRow>
      {serviceShown('graphics', flags) && <GraphicsRow />}
    </SettingsGroup>
    <UnsafeRows />
    <Leftovers />
  </>;
}

/** The questions the user had turned off: they stand in the open until they are on again and Settings is opened anew. */
function UnsafeRows() {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const areQuestionsOn = useStore((st) => questionsStayOn(st.s));
  const setSetting = (patch: Partial<Settings>) => update((st) => updateSettings(st, patch));
  // Turned on again, a row stays until the page is left: the switch does not vanish under the pointer.
  const [shown] = useState({ tools: !settings.agentToolsConfirm, close: !settings.confirmCloseWorking });
  const hasTools = shown.tools || !settings.agentToolsConfirm;
  const hasClose = shown.close || !settings.confirmCloseWorking;
  if (!hasTools && !hasClose) return null;
  const tools = tr('Pytaj przed usuwaniem, pushem i zapisem na serwerach');
  const close = tr('Pytaj przed zamknięciem pracujących agentów');
  return <SettingsGroup>
    {hasTools && (
      <SettingRow rowId="agent-tools-confirm" title={tools} htmlFor={areQuestionsOn ? undefined : 'settings-agent-tools-confirm'}>
        {areQuestionsOn ? <span className="setting-value">{tr('Włączone')}</span>
          : <Switch id="settings-agent-tools-confirm" label={tools} checked={settings.agentToolsConfirm} onChange={(agentToolsConfirm) => setSetting({ agentToolsConfirm })} />}
      </SettingRow>
    )}
    {hasClose && (
      <SettingRow rowId="confirm-close" title={close} htmlFor="settings-confirm-close">
        <Switch id="settings-confirm-close" label={close} checked={settings.confirmCloseWorking} onChange={(confirmCloseWorking) => setSetting({ confirmCloseWorking })} />
      </SettingRow>
    )}
  </SettingsGroup>;
}
