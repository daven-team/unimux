import { useState } from 'react';
import { cx } from '../ui/cx';
import { MenuBar } from './MenuBar';
import brandIcon from '../../../../resources/icon-64.png';
import './titleBar.css';

/** Supplied brand artwork, shared with the installer and update splash. */
export function Logo({ size = 18 }: { size?: number }) {
  return (
    <img src={brandIcon} width={size} height={size} alt="" aria-hidden="true" draggable={false} style={{ flex: 'none', display: 'block', objectFit: 'contain' }} />
  );
}

/** The left end of the title bar: the menu bar, whose first menu is the logo. A press on the logo gives it a short pop. */
export function Brand({ collapsed }: { collapsed: boolean }) {
  // The key restarts the pop at every press; the animation ends by itself.
  const [presses, setPresses] = useState(0);
  return (
    <div data-testid="brand" className={cx('titlebar-brand', collapsed && 'is-collapsed', presses > 0 && 'is-fx')}>
      <MenuBar onLogoPress={() => setPresses((n) => n + 1)} logo={<span key={presses} data-testid="brand-mark" className="brand-mark"><Logo size={20} /></span>} />
    </div>
  );
}
