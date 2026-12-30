// The slim strip at the right edge of the main window, the mirror of the rail on the left: an icon for each tab of the right
// panel (shared/rightPanel.ts `tabsFor`). It is always there, so a tool is one click away while the panel is closed, and the
// panel itself has only the name of what it shows. The tools keep their places in both modes; what only some work has stands
// after them, under a line. A click on the icon of the open tab closes the panel.
import { Fragment, useRef, type KeyboardEvent } from 'react';
import { isSteadyTab, tabsFor } from '../../../shared/rightPanel';
import { railFocusTarget } from '../../../shared/sidebarPanels';
import { activeProject } from '../../../shared/state';
import { featureFlags } from '../features';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { cx } from '../ui/cx';
import { Icon } from '../ui/Icon';
import { toggleStripTab } from './homes';
import { RIGHT_TABS, tabTitle } from './rightRegistry';
import { useFrame, useRightPanel } from './rightPanelStore';
import './toolStrip.css';

export const RIGHT_PANEL_ID = 'right-panel-content';

export function ToolStrip() {
  const { tr } = useI18n();
  const { strip, work, view, right } = useFrame((frame) => frame);
  const isGroupChat = useRightPanel((st) => st.isGroupChat);
  const hasProject = useStore((st) => !!activeProject(st.s));
  const list = useRef<HTMLDivElement>(null);
  if (strip === 0) return null;
  const ctx = { hasProject, platform: window.mc.platform, features: featureFlags() };
  const tabs = tabsFor(work);
  const selected = right > 0 ? view.tab : null;
  const tabStop = selected ?? tabs[0];
  const firstOther = tabs.find((tab) => !isSteadyTab(tab));
  const onKeyDown = (e: KeyboardEvent) => {
    const icons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
    const target = railFocusTarget(icons.length, icons.indexOf(document.activeElement as HTMLButtonElement), e.key);
    if (target === null) return;
    e.preventDefault();
    icons[target]?.focus();
  };
  return (
    <div ref={list} data-testid="tool-strip" className="tool-strip" role="tablist" aria-orientation="vertical" aria-label={tr('Panel po prawej')} style={{ width: strip }} onKeyDown={onKeyDown}>
      {tabs.map((tab) => {
        const { icon, badge: Count, unavailableReason } = RIGHT_TABS[tab];
        const isOn = tab === selected;
        const label = tr(tabTitle(tab, isGroupChat));
        const reason = isOn ? null : unavailableReason?.(ctx) ?? null;
        return (
          <Fragment key={tab}>
            {tab === firstOther && <span data-testid="tool-strip-divider" className="rail-divider" aria-hidden="true" />}
            <button
              type="button"
              role="tab"
              data-testid={`right-tab-${tab}`}
              className={cx('rail-tile', isOn && 'on')}
              aria-selected={isOn}
              aria-controls={isOn ? RIGHT_PANEL_ID : undefined}
              aria-disabled={reason ? true : undefined}
              aria-label={label}
              aria-describedby={Count && `right-tab-${tab}-count`}
              title={reason ? tr(reason) : isOn && view.detail === null ? `${label} · ${tr('Kliknij ponownie, aby zwinąć panel')}` : label}
              tabIndex={tab === tabStop ? 0 : -1}
              onClick={() => { if (!reason) toggleStripTab(tab); }}
            ><Icon name={icon} size={20} />{Count && <span id={`right-tab-${tab}-count`} className="rail-count"><Count /></span>}</button>
          </Fragment>
        );
      })}
    </div>
  );
}
