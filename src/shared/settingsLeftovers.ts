// The settings that have no row of their own any more. A value the user has changed still works, so it stands in Settings >
// Zaawansowane behind one closed row until the user puts the defaults back; nothing is reset by itself. No key is deleted: 1.2.8
// reads its own. What still has its switch where it works is none of them: whose tabs the strip shows (the list of all tabs) and
// the items of the SSH bar (its menu). The bar itself is: hidden, it has no menu to bring it back.
import { defaultCellGap } from './appearance';
import { defaultAlerts, type AlertSettings } from './alerts';
import { DEFAULT_BACKGROUND_LOAD } from './backgroundLoad';
import { AGENT_MODE_DEFAULTS, agentModeSettingsOf, normalizeAgentModeSettings, PER_REQUEST_DEFAULT, perRequestOf, type AgentModeCaps, type AgentModeSettings } from './chat';
import { memberWorktreesOn } from './conductor';
import { DEFAULT_DELEGATION, delegationOf } from './delegation';
import type { MessageKey } from './i18n';
import type { AppPlatform } from './platform';
import { defaultState, updateSettings } from './state';
import type { AppState, Cell, Settings } from './types';
import { DEFAULT_UPDATE_MODE } from './updateMode';

export type LeftoverId =
  | 'updates' | 'cellGap' | 'background-load'
  | 'alert-focused' | 'alert-actions' | 'alert-flash' | 'taskbar-badge'
  | 'delegation-mode' | 'memberWorktrees'
  | 'maxLiveSessions' | 'idleStopMinutes' | 'approvalTimeoutMinutes' | 'archiveAfterDays'
  | 'capsPerProject' | 'capsMaxDepth' | 'capsPerMinute' | 'capsPerDay' | 'capsPerRequest'
  | 'ssh-bar' | 'cells-with-the-bar-hidden' | 'ssh-autocomplete' | 'ssh-path-complete';

export interface Leftover {
  /** The id of the row in the sections it was in, so old links find it. */
  id: LeftoverId;
  titleKey: MessageKey;
  platform?: 'mac';
  isChanged(s: AppState): boolean;
  /** `s` with the value this row has in `from`; everything else stays. */
  take(s: AppState, from: AppState): AppState;
}

function setting(id: LeftoverId, titleKey: MessageKey, key: keyof Settings, isChanged: (settings: Settings) => boolean): Leftover {
  return { id, titleKey, isChanged: ({ settings }) => isChanged(settings), take: (s, from) => updateSettings(s, { [key]: from.settings[key] }) };
}

function alert(id: LeftoverId, titleKey: MessageKey, key: 'notifyWhenFocused' | 'notificationActions' | 'flashWindow' | 'taskbarBadge'): Leftover {
  const standard: AlertSettings = defaultAlerts();
  return {
    id, titleKey,
    ...(key === 'taskbarBadge' ? { platform: 'mac' as const } : {}),
    isChanged: ({ settings }) => settings.alerts[key] !== standard[key],
    take: (s, from) => updateSettings(s, { alerts: { ...s.settings.alerts, [key]: from.settings.alerts[key] } }),
  };
}

/** Changes `settings.agentMode` only where it holds something: an absent one stays absent. */
const withAgentMode = (s: AppState, patch: Partial<AgentModeSettings>): AppState =>
  updateSettings(s, { agentMode: normalizeAgentModeSettings({ ...agentModeSettingsOf(s.settings), ...patch }) });

function agentNumber(id: LeftoverId & keyof AgentModeSettings, titleKey: MessageKey): Leftover {
  return {
    id, titleKey,
    isChanged: ({ settings }) => agentModeSettingsOf(settings)[id] !== AGENT_MODE_DEFAULTS[id],
    take: (s, from) => withAgentMode(s, { [id]: agentModeSettingsOf(from.settings)[id] }),
  };
}

function cap(id: LeftoverId, titleKey: MessageKey, key: keyof AgentModeCaps): Leftover {
  return {
    id, titleKey,
    isChanged: ({ settings }) => agentModeSettingsOf(settings).caps[key] !== AGENT_MODE_DEFAULTS.caps[key],
    take: (s, from) => withAgentMode(s, { caps: { ...agentModeSettingsOf(s.settings).caps, [key]: agentModeSettingsOf(from.settings).caps[key] } }),
  };
}

const isBarHidden = (cell: Cell): boolean => cell.ssh !== undefined && cell.sshBarHidden === true;
const cellsOf = (s: AppState): Cell[] => s.projects.flatMap((p) => p.tabs.flatMap((t) => t.cells));
function withBar(cell: Cell, isShown: boolean): Cell {
  if (cell.ssh === undefined || isShown !== isBarHidden(cell)) return cell;
  const { sshBarHidden: _hidden, ...rest } = cell;
  return isShown ? rest : { ...rest, sshBarHidden: true };
}

/** In the order they are listed. `agentTools` is none: whoever had it off gets the tools and is asked (shared/agentTools.ts). */
export const LEFTOVERS: readonly Leftover[] = [
  setting('updates', 'Sposób instalowania aktualizacji', 'updateMode', (s) => s.updateMode !== DEFAULT_UPDATE_MODE),
  {
    id: 'cellGap', titleKey: 'Odstęp między komórkami',
    isChanged: ({ settings: { appearance: a } }) => a?.cellGap !== undefined && a.cellGap !== defaultCellGap(a.density),
    // An absent gap stays absent: it follows the density.
    take: (s, from) => {
      const { cellGap: _own, ...rest } = s.settings.appearance ?? {};
      const cellGap = from.settings.appearance?.cellGap;
      return updateSettings(s, { appearance: cellGap === undefined ? rest : { ...rest, cellGap } });
    },
  },
  setting('background-load', 'Wczytywanie sesji w tle po uruchomieniu', 'backgroundLoad', (s) => s.backgroundLoad !== DEFAULT_BACKGROUND_LOAD),
  alert('alert-focused', 'Powiadamiaj i graj dźwięk także w aktywnym oknie', 'notifyWhenFocused'),
  alert('alert-actions', 'Przyciski w powiadomieniach o zgodę', 'notificationActions'),
  alert('alert-flash', 'Zwróć uwagę na okno, gdy agent czeka na Ciebie', 'flashWindow'),
  alert('taskbar-badge', 'Liczba agentów czekających na Ciebie', 'taskbarBadge'),
  {
    id: 'delegation-mode', titleKey: 'Kiedy agent tworzy innych agentów',
    isChanged: (s) => delegationOf(s).mode !== DEFAULT_DELEGATION.mode,
    take: (s, from) => updateSettings(s, { delegation: { ...delegationOf(s), mode: delegationOf(from).mode } }),
  },
  setting('memberWorktrees', 'Osobna kopia plików dla agentów pomocniczych', 'memberWorktrees', (s) => !memberWorktreesOn(s)),
  agentNumber('maxLiveSessions', 'Najwięcej czatów pracujących naraz'),
  agentNumber('idleStopMinutes', 'Zatrzymuj bezczynne czaty po (min)'),
  agentNumber('approvalTimeoutMinutes', 'Czas na odpowiedź na prośbę o zgodę (min)'),
  agentNumber('archiveAfterDays', 'Archiwizuj nieużywane czaty po (dniach, 0 = nigdy)'),
  cap('capsPerProject', 'Agenci uruchamiani przez agentów: najwięcej w projekcie', 'perProject'),
  cap('capsMaxDepth', 'Agenci uruchamiani przez agentów: najwięcej poziomów', 'maxDepth'),
  cap('capsPerMinute', 'Agenci uruchamiani przez agentów: najwięcej na minutę', 'perMinute'),
  cap('capsPerDay', 'Agenci uruchamiani przez agentów: najwięcej na dzień', 'perDay'),
  {
    ...cap('capsPerRequest', 'Zadania agentów: najwięcej na jedną Twoją wiadomość', 'perRequest'),
    isChanged: ({ settings }) => perRequestOf(agentModeSettingsOf(settings).caps) !== PER_REQUEST_DEFAULT,
  },
  setting('ssh-bar', 'Pasek stanu pod terminalami SSH', 'sshStatusBar', (s) => s.sshStatusBar === false),
  {
    id: 'cells-with-the-bar-hidden', titleKey: 'Komórki SSH z ukrytym paskiem stanu',
    isChanged: (s) => cellsOf(s).some(isBarHidden),
    take: (s, from) => {
      const hidden = new Set(cellsOf(from).filter(isBarHidden).map((cell) => cell.id));
      return { ...s, projects: s.projects.map((p) => ({ ...p, tabs: p.tabs.map((t) => ({ ...t, cells: t.cells.map((cell) => withBar(cell, !hidden.has(cell.id))) })) })) };
    },
  },
  setting('ssh-autocomplete', 'Podpowiedzi poleceń w terminalach SSH', 'sshAutocomplete', (s) => s.sshAutocomplete === false),
  setting('ssh-path-complete', 'Dopełnianie ścieżek z serwera', 'sshPathComplete', (s) => s.sshPathComplete === false),
];

/** The rows the user of an earlier version had changed. */
export const changedLeftovers = (s: AppState, platform: AppPlatform): Leftover[] =>
  LEFTOVERS.filter((row) => (row.platform !== 'mac' || platform === 'darwin') && row.isChanged(s));

/** `s` with the changed rows of `changed` as they are in `from`; what else was set meanwhile stays. */
const taken = (s: AppState, changed: AppState, from: AppState, platform: AppPlatform): AppState =>
  changedLeftovers(changed, platform).reduce((state, row) => row.take(state, from), s);

/** All of them as a fresh install has them; nothing else changes. */
export const resetLeftovers = (s: AppState, platform: AppPlatform): AppState => taken(s, s, defaultState(), platform);

/** The way back from a reset: `s` with those rows as `before` had them. */
export const restoreLeftovers = (s: AppState, before: AppState, platform: AppPlatform): AppState => taken(s, before, before, platform);
