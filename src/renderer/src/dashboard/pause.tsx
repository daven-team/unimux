/** The pause of every script (`settings.dashboardScriptsPaused`): no card starts or asks for one, and no automation runs one. */
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { updateSettings } from '../../../shared/state';
import { useI18n } from '../i18n';
import { update, useStore } from '../store';
import { Button } from '../ui/Button';
import type { MenuItem } from '../ui/types';

export const useAllPaused = (): boolean => useStore((st) => st.s.settings.dashboardScriptsPaused) === true;
export const pauseAll = (isPaused: boolean): void => update((st) => updateSettings(st, { dashboardScriptsPaused: isPaused || undefined }));

/** One line while they are paused, with the way back. */
export function PausedNote({ onResume, testId = 'dashboard-paused', resumeTestId = 'dashboard-resume' }: { onResume: () => void; testId?: string; resumeTestId?: string }) {
  const { tr } = useI18n();
  return (
    <div className="dash-note" data-testid={testId}>
      <span>{tr('Odświeżanie kart i skrypty automatyzacji są wstrzymane.')}</span>
      <Button size="sm" testId={resumeTestId} onClick={onResume}>{tr('Wznów')}</Button>
    </div>
  );
}

/**
 * The pause as a page has it: `item` for its "...", always there, also without a card that has a script (those of automations
 * stop too), and `note` while it lasts. `frame` is the page; `say` is for screen readers.
 */
export function usePause(say: (words: string) => void): { frame: RefObject<HTMLElement | null>; item: MenuItem; note: ReactNode } {
  const { tr } = useI18n();
  const isPaused = useAllPaused();
  const frame = useRef<HTMLElement>(null);
  const hasResumed = useRef(false);
  const pause = (): void => {
    pauseAll(true);
    say(tr('Odświeżanie kart i skrypty automatyzacji są wstrzymane.'));
  };
  const resume = (): void => {
    pauseAll(false);
    say(tr('Skrypty znów działają.'));
    hasResumed.current = true;
  };
  // The button that did it went with the note.
  useEffect(() => {
    if (isPaused || !hasResumed.current) return;
    hasResumed.current = false;
    if (!frame.current?.contains(document.activeElement)) frame.current?.querySelector<HTMLElement>('.ui-page__buttons button')?.focus({ preventScroll: true });
  });
  return {
    frame,
    item: isPaused ? { id: 'resume', label: tr('Wznów wszystkie skrypty'), icon: 'play', testId: 'dashboard-resume-all', onSelect: resume }
      : { id: 'pause', label: tr('Wstrzymaj wszystkie skrypty'), icon: 'pause', testId: 'dashboard-pause-all', onSelect: pause },
    note: isPaused ? <PausedNote onResume={resume} /> : null,
  };
}
