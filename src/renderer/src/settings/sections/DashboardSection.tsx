// Settings, section "Pulpit" (1.3.0, plan 11): the pause of every refresh script and the scripts of the cards, with what the
// user allowed. Agents add the scripts; here the user can only pause, run and allow them.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { SettingRow, SettingsCard, SettingsGroup, settingsRowAttrs } from '../../components/SettingRow';
import { refreshNow, useDashboard, userChange } from '../../dashboard/dashboardStore';
import { cardOwner, useOwnerNames, useOwnerRoutines, useOwnerThreads } from '../../dashboard/owners';
import { commandText, failReason } from '../../dashboard/scriptText';
import { useI18n } from '../../i18n';
import { update, useStore } from '../../store';
import { Badge, Button, EmptyState, IconButton, Item, PanelList, Skeleton, Switch, Tooltip, type Tone } from '../../ui';
import { intervalText, type ScriptInfo } from '../../../../shared/dashboard';
import { formatAgo, type MessageKey } from '../../../../shared/i18n';
import { updateSettings } from '../../../../shared/state';
import '../../dashboard/dashboard.css';

/** The ages of the last runs are counted again this often. */
const CLOCK_MS = 60_000;

const CONSENT: Readonly<Record<ScriptInfo['consent'], { label: MessageKey; tone: Tone }>> = {
  allowed: { label: 'Zgoda udzielona', tone: 'ok' },
  pending: { label: 'Czeka na Twoją zgodę', tone: 'warning' },
  changed: { label: 'Skrypt się zmienił', tone: 'warning' },
  missing: { label: 'Wymaga zgody', tone: 'warning' },
};

const settingsRow = (id: string) => settingsRowAttrs('dashboard', id);

/** The searchable row of the list, also while it is being read. */
function ScriptsRow({ children }: { children: ReactNode }) {
  const { tr } = useI18n();
  return (
    <section {...settingsRow('scripts')} className="settings-group">
      <h3 className="settings-group-title">{tr('Skrypty odświeżania')}</h3>
      <SettingsCard>{children}</SettingsCard>
    </section>
  );
}

/** How the last run went; the badge says it when the script waits for the user. */
function LastRun({ script, now }: { script: ScriptInfo; now: number }) {
  const { tr, language } = useI18n();
  const last = script.lastRefresh;
  if (!last || last.kind === 'consent') return null;
  const at = new Date(last.at).toLocaleString(language);
  if (last.ok) return <span className="dash-script-line" title={at}>{tr('Odświeżono {time}', { time: formatAgo(language, last.at, now) })}</span>;
  const text = tr('Ostatnie odświeżenie nie powiodło się: {reason}', { reason: tr(failReason(last)) });
  return <span className="dash-script-line is-failed" title={[text, last.message, at].filter(Boolean).join('\n')}>{text}</span>;
}

function ScriptItem({ script, allPaused, readOnly, now }: { script: ScriptInfo; allPaused: boolean; readOnly: boolean; now: number }) {
  const { tr, language } = useI18n();
  const { cardId, paused } = script;
  const command = commandText(script.argv);
  const consent = CONSENT[script.consent];
  const allowed = script.consent === 'allowed';
  // The core starts and asks nothing while the card or every script is paused.
  const stopped = paused || allPaused;
  return (
    <Item
      testId={`dashboard-script-${cardId}`}
      title={<span title={script.cardTitle}>{script.cardTitle}</span>}
      description={<>
        <span className="dash-script-line">
          {[script.ownerLabel, tr('co {interval}', { interval: intervalText(script.everySeconds, language) }), paused ? tr('Odświeżanie wstrzymane') : ''].filter(Boolean).join(' \u00b7 ')}
        </span>
        <Tooltip content={command}><code className="dash-script-line dash-script-command">{command}</code></Tooltip>
        <LastRun script={script} now={now} />
      </>}
      meta={<Badge tone={consent.tone}>{tr(consent.label)}</Badge>}
      actions={readOnly ? undefined : <>
        {allowed ? null : <Button size="sm" disabled={stopped} testId="dashboard-script-consent" onClick={() => { void refreshNow(cardId); }}>{tr('Pokaż zgodę')}</Button>}
        <IconButton size="sm" icon={paused ? 'play' : 'pause'} label={tr(paused ? 'Wznów odświeżanie' : 'Wstrzymaj odświeżanie')} testId="dashboard-script-pause"
          onClick={() => { void userChange({ kind: 'pauseRefresh', id: cardId, paused: !paused }); }} />
        <IconButton size="sm" icon="refresh" label={tr('Odśwież teraz')} disabled={stopped || !allowed} testId="dashboard-script-run" onClick={() => { void refreshNow(cardId); }} />
      </>}
    />
  );
}

/** The scripts of the cards; `allPaused` is the pause of every script. A `readOnly` dashboard runs and changes nothing. */
export function DashboardScriptsList({ scripts, allPaused = false, readOnly = false }: { scripts: readonly ScriptInfo[]; allPaused?: boolean; readOnly?: boolean }) {
  const { tr } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, [scripts]);
  return (
    <ScriptsRow>
      {readOnly ? <p className="settings-note">{tr('Pulpit jest teraz tylko do odczytu.')}</p> : null}
      {scripts.length === 0 ? <EmptyState icon="terminal" title={tr('Żaden agent nie dodał jeszcze skryptu odświeżania.')} /> : (
        <PanelList ariaLabel={tr('Skrypty odświeżania')} className="dash-script-list">
          {scripts.map((script) => <ScriptItem key={script.cardId} script={script} allPaused={allPaused} readOnly={readOnly} now={now} />)}
        </PanelList>
      )}
    </ScriptsRow>
  );
}

/** The scripts, read again after every change of the dashboard and every question; null until the first answer. */
function useScripts(): { scripts: readonly ScriptInfo[] | null; failed: boolean } {
  const [state, setState] = useState<{ scripts: readonly ScriptInfo[] | null; failed: boolean }>({ scripts: null, failed: false });
  useEffect(() => {
    let newest = 0;
    const read = () => {
      const mine = ++newest;
      window.mc.dashboard.scripts().then(
        (scripts) => { if (mine === newest) setState({ scripts, failed: false }); },
        () => { if (mine === newest) setState((st) => ({ ...st, failed: true })); },
      );
    };
    const offs = [window.mc.on('dashboard:changed', read), window.mc.on('dashboard:consent', read)];
    read();
    return () => { newest = -1; for (const off of offs) off(); };
  }, []);
  return state;
}

const NONE: readonly ScriptInfo[] = [];

export function DashboardSection() {
  const { tr } = useI18n();
  const s = useStore((st) => st.s);
  const sessionTitles = useStore((st) => st.ui.sessionTitles);
  const allPaused = s.settings.dashboardScriptsPaused === true;
  const { scripts, failed } = useScripts();
  const readOnly = useDashboard()?.readOnly === true;
  const threads = useOwnerThreads(scripts ?? NONE);
  const nameOf = useOwnerNames(scripts ?? NONE);
  const routines = useOwnerRoutines(scripts ?? NONE);
  // The owners are called what the cards of the Dashboard call them.
  const shown = useMemo(
    () => scripts?.map((script) => ({ ...script, ownerLabel: cardOwner(script, s, sessionTitles, threads, tr, nameOf, routines).label })) ?? null,
    [scripts, s, sessionTitles, threads, tr, nameOf, routines],
  );

  return <>
    <SettingsGroup>
      <SettingRow rowId="scriptsPaused" title={tr('Wstrzymaj wszystkie skrypty odświeżania')} htmlFor="settings-dashboard-scriptsPaused"
        hint={tr('Nie działa wtedy żaden skrypt pulpitu, harmonogramu ani przepływu pracy. Karty zachowują ostatnie wartości.')}>
        <Switch id="settings-dashboard-scriptsPaused" label={tr('Wstrzymaj wszystkie skrypty odświeżania')} checked={allPaused}
          onChange={(paused) => update((st) => updateSettings(st, { dashboardScriptsPaused: paused || undefined }))} />
      </SettingRow>
    </SettingsGroup>
    {shown ? <DashboardScriptsList scripts={shown} allPaused={allPaused} readOnly={readOnly} /> : (
      <ScriptsRow>{failed ? <p className="settings-note">{tr('Nie udało się wczytać tego widoku.')}</p> : <Skeleton lines={2} />}</ScriptsRow>
    )}
  </>;
}
