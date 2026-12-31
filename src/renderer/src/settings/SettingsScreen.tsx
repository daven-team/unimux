// Settings over the whole window. The app under them stays as it is, inert (App.tsx), and goes on working. They close with the
// X alone: no Escape, no press beside them. The other way out is something that leads elsewhere (`leaveSettings`): the page then
// waits out of sight with what was typed in it, and the X puts it away for good.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { LazyScreen } from '../components/LazyScreen';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { cx } from '../ui/cx';
import { IconButton } from '../ui/IconButton';
import { closeFloating } from '../ui/layers';
import { closeSettings } from './openSettings';
import './settingsScreen.css';

export const loadSettingsPage = () => import('../components/SettingsPage').then((m) => ({ default: m.SettingsPage }));

/** As long as the way out in settingsScreen.css (--dur-fast). */
const LEAVE_MS = 100;

/** The parts of the window that Settings cover (App.tsx). */
const COVERED = '[data-under-settings]';

export function SettingsScreen() {
  const { tr } = useI18n();
  const isOpen = useStore((st) => st.ui.settingsActive);
  const [shown, setShown] = useState<'open' | 'leaving' | 'waiting' | null>(null);
  if (isOpen && shown !== 'open') setShown('open');
  if (!isOpen && shown === 'open') setShown('leaving');
  const screen = useRef<HTMLElement>(null);
  /** What had the focus in the app last: a menu or the palette that opened Settings is gone by the time they close. */
  const opener = useRef<HTMLElement | null>(null);
  const isClosedByX = useRef(false);

  useEffect(() => {
    const note = (e: FocusEvent) => { if (e.target instanceof HTMLElement && e.target.closest(COVERED)) opener.current = e.target; };
    document.addEventListener('focusin', note);
    return () => document.removeEventListener('focusin', note);
  }, []);

  useLayoutEffect(() => {
    if (isOpen) {
      isClosedByX.current = false;
      closeFloating();
      // The bar of a spoken conversation stands over them, and its button may be held.
      if (!document.activeElement?.closest('.voice-box')) screen.current?.focus({ preventScroll: true });
    } else if (isClosedByX.current) {
      const el = opener.current?.isConnected ? opener.current : document.querySelector<HTMLElement>('[data-testid="titlebar-settings"]');
      el?.focus({ preventScroll: true });
    }
  }, [isOpen]);

  useEffect(() => {
    if (shown !== 'leaving') return;
    const timer = window.setTimeout(() => setShown(isClosedByX.current ? null : 'waiting'), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);

  if (shown === null) return null;
  return (
    <section ref={screen} data-testid="settings-screen" aria-label={tr('Ustawienia')} tabIndex={-1} inert={shown !== 'open'} hidden={shown === 'waiting'}
      className={cx('settings-screen', shown === 'leaving' && 'is-leaving')}>
      {/* The window is dragged here, and its own buttons stay free. */}
      <div data-testid="settings-drag" className="titlebar" />
      <div className="settings-screen-page">
        <IconButton icon="close" testId="settings-close" className="settings-close" label={tr('Zamknij ustawienia')}
          onClick={() => { isClosedByX.current = true; closeSettings(); }} />
        <LazyScreen load={loadSettingsPage} />
      </div>
    </section>
  );
}
