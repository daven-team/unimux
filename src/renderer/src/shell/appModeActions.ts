// The app mode of the window (1.3.0, plan 03 SH-1): which workspace the main area shows, the CLI grid or the Agent chat.
// The saved `settings.appMode` counts only while the `agentMode` feature is on (shared/appMode.ts `effectiveAppMode`);
// while it is off every reader sees 'cli' and every writer is a no-op, so a saved 'agent' never leaves an empty workspace.
import { effectiveAppMode, type AppMode } from '../../../shared/appMode';
import { updateSettings } from '../../../shared/state';
import { featureOn, useFeature } from '../features';
import { getS, getUi, setUi, update, useStore } from '../store';
import { NO_PAGE } from './railView';

/** The mode the window shows (effective: 'cli' while Agent mode is switched off). */
export function useAppMode(): AppMode {
  const saved = useStore((st) => st.s.settings.appMode);
  return effectiveAppMode(saved, useFeature('agentMode'));
}

/** The mode the window shows, outside React. */
export function getAppMode(): AppMode {
  return effectiveAppMode(getS().settings.appMode, featureOn('agentMode'));
}

/**
 * Saves the mode; does nothing while Agent mode is switched off or when the mode is already the saved one. Going to Agent
 * mode by any route (switch, shortcut, palette) also retires the intro card, so it does not come back on the way to CLI.
 */
export function setAppMode(mode: AppMode): void {
  if (!featureOn('agentMode')) return;
  if (getS().settings.appMode === mode) return;
  update((st) => updateSettings(st, mode === 'agent' ? { appMode: mode, agentModeIntroDismissed: true } : { appMode: mode }));
}

/** The user chose the mode (the switch, its key, the palette, the intro card): the work of that mode comes to the front, so a page over it closes. */
export function chooseAppMode(mode: AppMode): void {
  if (!featureOn('agentMode')) return;
  if (getUi().railView !== null) setUi(NO_PAGE);
  setAppMode(mode);
}

/** Switches to the other mode (the `mode.toggle` shortcut and the palette entry). */
export function toggleAppMode(): void {
  chooseAppMode(getAppMode() === 'agent' ? 'cli' : 'agent');
}

/** Hides the Agent mode intro card for good (every way of closing it). */
export function dismissAgentModeIntro(): void {
  if (getS().settings.agentModeIntroDismissed === true) return;
  update((st) => updateSettings(st, { agentModeIntroDismissed: true }));
}
