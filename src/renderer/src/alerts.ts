// Raises the alerts (OS notification and sound) for agent status changes. The decision itself is pure (shared/alerts).
import { ALERT_EVENTS, alertEventOf, createAlertSoundThrottle, createTurnDedupe, decideAlert, type AlertDecision, type AlertEventId } from '../../shared/alerts';
import { alertNotice, createAlertBurst, groupAlerts, type AlertItem } from '../../shared/alertBurst';
import { activeProject, activeTab, findCell, getProfile } from '../../shared/state';
import { waitKindOf, waitState } from '../../shared/waiting';
import { SHELL_NOTICE_MS, shouldNotify, type CellStatus, type HookInfo, type StatusCause, type StatusReason } from '../../shared/status';
import { playAlertSound } from './alertSound';
import { cellTitle } from './cellNames';
import { tr } from './i18n';
import { getS, getUi } from './store';
import { freshTurnTook } from './turnTimer';
import { statusLog, terminals } from './terminals/TerminalManager';
import { noticeActions } from '../../shared/permissionAction';

function isVisible(cellId: string): boolean {
  const tab = activeTab(activeProject(getS()));
  if (!tab?.cells.some((c) => c.id === cellId)) return false;
  const max = getUi().maximizedCellId;
  return !max || max === cellId;
}

/** Notifications wait about a second for others: a burst of turn ends becomes one notification per event. */
const burst = createAlertBurst<AlertItem>((items) => {
  for (const group of groupAlerts(items)) {
    const notice = alertNotice(tr, group);
    // 1.0.9: a single cell's permission dialog gets Zezwól / Odmów / Pokaż; its token is taken now, when the toast goes out.
    const enabled = getS().settings.alerts.notificationActions;
    const token = enabled && notice.cellId && group.length === 1 && group[0].event === 'attention' ? terminals.permissionToken(notice.cellId) : null;
    // A chat thread has no cell the buttons could answer or show.
    const actions = notice.cellId ? noticeActions({ event: group[0].event, cells: group.length, enabled, token }) : {};
    window.mc.notify({ ...notice, ...actions });
  }
}, { setTimer: (fn, ms) => window.setTimeout(fn, ms), clearTimer: (timer) => window.clearTimeout(timer as number) });

/** Raises an alert that `decision` lets through (a notification, a sound or both), of a cell or of a chat thread. */
export function raiseAgentAlert(item: AlertItem, decision: AlertDecision): void {
  if (decision.notify) burst.push(item);
  if (decision.sound) void playAlertSound(decision.event, decision.sound);
  // 1.0.9: the taskbar button flashes (the Dock icon bounces once) when the window is not focused; main checks the focus.
  if (decision.event === 'attention' && getS().settings.alerts.flashWindow && !document.hasFocus()) window.mc.flashAttention();
}

const allowSound = createAlertSoundThrottle();
const firstOfTurn = createTurnDedupe();

/** Called for every status change of a cell; raises whatever the alert settings and the status rules allow. */
export function alertForStatus(
  cellId: string, status: CellStatus, prev: CellStatus, cause: StatusCause, reason: StatusReason, hooked: boolean, info?: HookInfo,
): void {
  if (status !== 'waiting') return;
  const s = getS();
  const found = findCell(s, cellId);
  if (!found) return;
  const isAgent = getProfile(s, found.cell.profileId).cli !== 'shell';
  // 1.3.1: what a long command of a shell came to.
  const ran = isAgent ? undefined : terminals.commandTook(cellId);
  const longCommand = ran !== undefined && ran >= SHELL_NOTICE_MS;
  const detail = terminals.detail(cellId);
  const exitCode = longCommand && detail?.kind === 'exit-code' ? detail.code : undefined;
  if (exitCode) reason = 'error';
  // One finished / error alert per turn, so a redraw after minimize / restore that revives the status cannot alert again.
  const duplicate = shouldNotify(prev, status, cause, hooked) && !firstOfTurn(cellId, alertEventOf(cause, reason), info?.turn);
  const decision = decideAlert(s.settings.alerts, {
    prev, status, cause, hooked, reason, agent: isAgent, longCommand, now: new Date(), allowSound,
    muted: found.cell.muted === true, duplicate,
    userLooking: document.hasFocus() && isVisible(cellId),
  });
  if (decision.suppressed) statusLog.markAlert(cellId, decision.suppressed);
  if (!decision.notify && !decision.sound) return;
  statusLog.markAlert(cellId);
  const wait = decision.event === 'attention' ? waitKindOf(status, detail, undefined) : undefined;
  const state = wait && waitState(wait.kind);
  raiseAgentAlert({
    event: decision.event, cellId, label: cellTitle(found.cell, s, getUi().sessionTitles, tr), errorCode: info?.error, exitCode,
    took: longCommand ? ran : decision.event === 'done' ? freshTurnTook(cellId) : undefined,
    asks: state === 'permission' || state === 'question' ? state : undefined, tool: wait?.tool,
    projectId: found.project.id, projectName: found.project.name, tabId: found.tab.id, tabName: found.tab.name,
  }, decision);
}

let previewing = false;

/** Short preview of an event sound at `volume` after the slider was committed; never overlaps itself. System beeps are skipped (they ignore the volume). */
export async function previewVolume(volume: number): Promise<void> {
  if (previewing) return;
  const { events } = getS().settings.alerts;
  const event = ALERT_EVENTS.find((e) => events[e].sound.kind === 'preset' || events[e].sound.kind === 'file');
  if (!event) return;
  previewing = true;
  try {
    await playAlertSound(event, events[event].sound, volume);
  } finally {
    setTimeout(() => { previewing = false; }, 700);
  }
}

/** Plays the sound just chosen for an event, exactly as it will play; false when something else had to stand in for it. */
export function previewSound(event: AlertEventId): Promise<boolean> {
  const { events, volume } = getS().settings.alerts;
  return playAlertSound(event, events[event].sound, volume);
}
