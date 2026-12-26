// The scripts that refresh the cards, from "..." of the Dashboard, with what the user allowed. Agents add the scripts; here the
// user can only pause, run and allow them.
import { useEffect, useMemo, useRef, useState } from 'react';
import { intervalText, type ScriptInfo } from '../../../shared/dashboard';
import { formatAgo, type MessageKey } from '../../../shared/i18n';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Badge, Button, Dialog, EmptyState, IconButton, Item, PanelList, Skeleton, Tooltip, type Tone } from '../ui';
import { refreshNow, useDashboard, userChange } from './dashboardStore';
import { cardOwner, useOwnerNames, useOwnerRoutines, useOwnerThreads } from './owners';
import { PausedNote, pauseAll, useAllPaused } from './pause';
import { commandText, failReason } from './scriptText';
import { useScripts } from './useScripts';
import './dashboard.css';

/** The ages of the last runs are counted again this often. */
const CLOCK_MS = 60_000;

const CONSENT: Readonly<Record<ScriptInfo['consent'], { label: MessageKey; tone: Tone }>> = {
  allowed: { label: 'Zgoda udzielona', tone: 'ok' },
  pending: { label: 'Czeka na Twoją zgodę', tone: 'accent' },
  changed: { label: 'Skrypt się zmienił', tone: 'accent' },
  missing: { label: 'Wymaga zgody', tone: 'accent' },
};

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
  if (scripts.length === 0) return <EmptyState icon="terminal" title={tr('Żaden agent nie dodał jeszcze skryptu odświeżania.')} />;
  return (
    <PanelList ariaLabel={tr('Skrypty odświeżania')} className="dash-script-list">
      {scripts.map((script) => <ScriptItem key={script.cardId} script={script} allPaused={allPaused} readOnly={readOnly} now={now} />)}
    </PanelList>
  );
}

const NONE: readonly ScriptInfo[] = [];

export function ScriptsDialog({ onClose }: { onClose: () => void }) {
  const { tr } = useI18n();
  const s = useStore((st) => st.s);
  const sessionTitles = useStore((st) => st.ui.sessionTitles);
  const allPaused = useAllPaused();
  const { scripts, failed } = useScripts();
  const readOnly = useDashboard()?.readOnly === true;
  const threads = useOwnerThreads(scripts ?? NONE);
  const nameOf = useOwnerNames(scripts ?? NONE);
  const routines = useOwnerRoutines(scripts ?? NONE);
  // The owners are called what the cards call them.
  const shown = useMemo(
    () => scripts?.map((script) => ({ ...script, ownerLabel: cardOwner(script, s, sessionTitles, threads, tr, nameOf, routines).label })) ?? null,
    [scripts, s, sessionTitles, threads, tr, nameOf, routines],
  );
  const body = useRef<HTMLDivElement>(null);
  const resume = (): void => {
    // The button goes with its line.
    body.current?.closest<HTMLElement>('.ui-dialog')?.focus();
    pauseAll(false);
  };
  return (
    <Dialog open size="lg" title={tr('Skrypty odświeżania')} testId="dialog-dashboard-scripts" onClose={onClose}>
      <div ref={body}>{allPaused && <PausedNote testId="dashboard-scripts-paused" resumeTestId="dashboard-scripts-resume" onResume={resume} />}</div>
      {shown ? <DashboardScriptsList scripts={shown} allPaused={allPaused} readOnly={readOnly} />
        : failed ? <p className="dash-note">{tr('Nie udało się wczytać tego widoku.')}</p> : <Skeleton lines={2} />}
    </Dialog>
  );
}
