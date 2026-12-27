/** The pause of all that starts by itself (`automation.paused`). There is one: whoever begins or ends it, on any page, does it for all of them. */
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { errorText, tr as trNow, useI18n } from './i18n';
import { getS, toast, useStore } from './store';
import { Button } from './ui/Button';
import { requestConfirm } from './ui/ConfirmDialog';
import { cx } from './ui/cx';
import type { MenuItem } from './ui/types';
import './pause.css';

export const usePaused = (): boolean => useStore((st) => st.s.automation.paused);
/** The cards also stand still for `settings.dashboardScriptsPaused` of an earlier build, which the end of the pause takes away. */
export const useCardsPaused = (): boolean => useStore((st) => st.s.automation.paused || st.s.settings.dashboardScriptsPaused === true);

/** Whether it is done; an error is told. */
export async function setPaused(paused: boolean): Promise<boolean> {
  try {
    await window.mc.automation('set_paused', { paused });
    return true;
  } catch (error) {
    toast(errorText(String(error).replace(/^Error: /, '')), 'error');
    return false;
  }
}

/** Before the user starts what would only wait during a pause: true when it can start. */
export async function resumeToStart(): Promise<boolean> {
  if (!getS().automation.paused) return true;
  const isYes = await requestConfirm({
    title: trNow('Wznowić automatyzacje?'), message: trNow('Są wstrzymane, więc to teraz nie ruszy.'), confirmLabel: trNow('Wznów'), cancelLabel: trNow('Nie teraz'),
  });
  return isYes && setPaused(false);
}

/** `children`: what the button does beside the end of the pause. `place` begins the test ids. */
export function PausedLine({ place, onResume, disabled, className, children }: { place: string; onResume: () => void; disabled?: boolean; className?: string; children?: ReactNode }) {
  const { tr } = useI18n();
  return (
    <div className={cx('paused-line', className)} data-testid={`${place}-paused`}>
      <span>{tr('Automatyzacje są wstrzymane.')}</span>
      <Button size="sm" testId={`${place}-resume`} disabled={disabled} onClick={onResume}>{tr('Wznów')}</Button>
      {children}
    </div>
  );
}

interface PagePause {
  place: string;
  isPaused: boolean;
  /** For screen readers. */
  say: (words: string) => void;
  /** What the button of the line says beside that. */
  words?: ReactNode;
  /** More than the end of the pause; false when it failed. */
  resume?: () => Promise<boolean>;
}

/** The pause as a page has it: `item` for its "..." and `line` while it lasts. `frame` is the page. */
export function usePagePause({ place, isPaused, say, words, resume = () => setPaused(false) }: PagePause): { frame: RefObject<HTMLElement | null>; item: MenuItem | null; line: ReactNode } {
  const { tr } = useI18n();
  const frame = useRef<HTMLElement>(null);
  /** The line and the item go with what was pressed: the keyboard goes on from the other one. */
  const moveTo = useRef<'line' | 'more' | null>(null);
  const pause = async (): Promise<void> => {
    moveTo.current = 'line';
    if (await setPaused(true)) say(tr('Automatyzacje są wstrzymane.'));
    else moveTo.current = null;
  };
  const end = async (): Promise<void> => {
    moveTo.current = 'more';
    if (await resume()) say(tr('Automatyzacje znów działają.'));
    else moveTo.current = null;
  };
  useEffect(() => {
    const target = moveTo.current;
    if (target === null || (target === 'line') !== isPaused) return;
    moveTo.current = null;
    frame.current?.querySelector<HTMLElement>(target === 'line' ? '.paused-line button' : '.ui-page__buttons > :last-child')?.focus({ preventScroll: true });
  });
  return {
    frame,
    item: isPaused ? null : { id: 'pause-all', label: tr('Wstrzymaj wszystko'), icon: 'pause', testId: `${place}-pause-all`, onSelect: () => void pause() },
    line: isPaused ? <PausedLine place={place} onResume={() => void end()}>{words}</PausedLine> : null,
  };
}
