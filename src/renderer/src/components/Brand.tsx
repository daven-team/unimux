import { useEffect, useRef, useState } from 'react';
import { cx } from '../ui/cx';
import { MenuBar } from './MenuBar';
import brandIcon from '../../../../resources/icon-64.png';
import './titleBar.css';

/** The colour moments of the logo, in turn (titleBar.css maps each onto a chart colour token). */
const THEMES = ['aurora', 'rainbow', 'ocean', 'sunset', 'violet'];

/** Supplied brand artwork, shared with the installer and update splash. */
export function Logo({ size = 18 }: { size?: number }) {
  return (
    <img src={brandIcon} width={size} height={size} alt="" aria-hidden="true" draggable={false} style={{ flex: 'none', display: 'block', objectFit: 'contain' }} />
  );
}

/** The left end of the title bar: the menu bar, whose first menu is the logo. A press on the logo plays its colour moment. */
export function Brand({ collapsed }: { collapsed: boolean }) {
  const [effect, setEffect] = useState({ theme: 'aurora', run: 0, active: false });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const animate = () => {
    clearTimeout(timer.current);
    setEffect((previous) => ({ theme: THEMES[(THEMES.indexOf(previous.theme) + 1) % THEMES.length], run: previous.run + 1, active: true }));
    timer.current = setTimeout(() => setEffect((previous) => ({ ...previous, active: false })), 2400);
  };
  return (
    <div data-testid="brand" className={cx('titlebar-brand', collapsed && 'is-collapsed', effect.active && 'is-fx', `brand-fx-${effect.theme}`)}>
      <MenuBar onLogoPress={animate} logo={<>
        {/* The run key restarts the animations at every press. */}
        <span key={effect.run} data-testid="brand-mark" className="brand-mark"><Logo size={20} /></span>
        {effect.active && <span key={`burst-${effect.run}`} className="brand-burst" aria-hidden />}
      </>} />
    </div>
  );
}
