/** The pause of every script (`settings.dashboardScriptsPaused`): no card starts or asks for one, and no automation runs one. */
import type { MessageKey } from '../../../shared/i18n';
import { updateSettings } from '../../../shared/state';
import { useI18n } from '../i18n';
import { update, useStore } from '../store';
import { Button } from '../ui/Button';

export const PAUSED: MessageKey = 'Odświeżanie kart i skrypty automatyzacji są wstrzymane.';

export const useAllPaused = (): boolean => useStore((st) => st.s.settings.dashboardScriptsPaused) === true;
export const pauseAll = (isPaused: boolean): void => update((st) => updateSettings(st, { dashboardScriptsPaused: isPaused || undefined }));

/** One line while they are paused, with the way back. */
export function PausedNote({ onResume }: { onResume: () => void }) {
  const { tr } = useI18n();
  return (
    <div className="dash-note" data-testid="dashboard-paused">
      <span>{tr(PAUSED)}</span>
      <Button size="sm" testId="dashboard-resume" onClick={onResume}>{tr('Wznów')}</Button>
    </div>
  );
}
