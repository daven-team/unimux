import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Badge } from './Badge';
import { Icon } from './Icon';
import type { IconName } from './icons/registry';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Tabs.css';

export type TabDef = { id: string; label: string; icon?: IconName; badge?: ReactNode; testId?: string };

export type TabsProps = CommonProps & {
  value: string;
  tabs: readonly TabDef[];
  onChange: (id: string) => void;
  ariaLabel: string;
};

/** The tab a key moves to from `index` (Left back, Right on, both wrapping; Home and End), or null for other keys. */
export function tabTarget(key: string, index: number, count: number): number | null {
  if (count === 0) return null;
  if (key === 'ArrowLeft') return (index - 1 + count) % count;
  if (key === 'ArrowRight') return (index + 1) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/**
 * A row of tabs (role="tablist" of role="tab" buttons) with an accent underline on the chosen one. One tab stop, on the
 * chosen tab; Left and Right move and activate, Home and End jump to the ends. The chosen tab scrolls into view. A string or
 * number badge is drawn as a Badge, any other node as given.
 */
export function Tabs({ value, tabs, onChange, ariaLabel, testId, className }: TabsProps) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = tabs.findIndex((t) => t.id === value);
  const tabStop = selected >= 0 ? selected : 0;
  useLayoutEffect(() => {
    const tab = buttons.current[selected];
    const row = tab?.parentElement;
    if (!tab || !row) return;
    // Not scrollIntoView, which also scrolls the page around the row.
    const at = tab.getBoundingClientRect();
    const view = row.getBoundingClientRect();
    if (at.left < view.left) row.scrollLeft -= view.left - at.left;
    else if (at.right > view.right) row.scrollLeft += Math.min(at.right - view.right, at.left - view.left);
  }, [selected]);
  const choose = (index: number) => {
    const tab = tabs[index];
    if (!tab) return;
    buttons.current[index]?.focus();
    if (tab.id !== value) onChange(tab.id);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = tabTarget(e.key, index, tabs.length);
    if (next === null) return;
    e.preventDefault();
    choose(next);
  };
  return (
    <div role="tablist" aria-label={ariaLabel} aria-orientation="horizontal" className={cx('ui-tabs', className)} data-testid={testId}>
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          ref={(el) => { buttons.current[index] = el; }}
          type="button"
          role="tab"
          aria-selected={index === selected}
          tabIndex={index === tabStop ? 0 : -1}
          className={cx('ui-tabs__tab', index === selected && 'is-selected')}
          data-testid={tab.testId}
          onClick={() => choose(index)}
          onKeyDown={(e) => onKeyDown(e, index)}
        >
          {tab.icon ? <Icon name={tab.icon} size={14} /> : null}
          <span className="ui-tabs__label">{tab.label}</span>
          {tab.badge == null ? null : typeof tab.badge === 'string' || typeof tab.badge === 'number' ? <Badge>{tab.badge}</Badge> : tab.badge}
        </button>
      ))}
    </div>
  );
}
