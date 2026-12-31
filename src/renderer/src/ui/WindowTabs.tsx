import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Badge } from './Badge';
import { Clip } from './Clip';
import { Icon } from './Icon';
import { IconButton } from './IconButton';
import type { IconName } from './icons/registry';
import type { CommonProps } from './types';
import { useUiText } from './text';
import { cx } from './cx';
import './WindowTabs.css';

export type WindowTab = { id: string; label: string; icon?: IconName; badge?: ReactNode; testId?: string };

export type WindowTabsProps = CommonProps & {
  value: string;
  tabs: readonly WindowTab[];
  onChange: (id: string) => void;
  ariaLabel: string;
  /** Each tab can be closed: with the button on it, the middle button of the mouse, or Delete. */
  onClose?: (id: string) => void;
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
 * Open things: files, results, pages, any number of them. (Views of one place are a SegmentedControl with `tabs`.) One tab stop,
 * on the chosen tab; Left and Right move and activate, Home and End jump to the ends. The row scrolls and keeps the chosen tab
 * in view, also when it gets narrower or the tabs before it wider. A string or number badge is drawn as a Badge.
 */
export function WindowTabs({ value, tabs, onChange, ariaLabel, onClose, testId, className }: WindowTabsProps) {
  const tr = useUiText();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = tabs.findIndex((t) => t.id === value);
  const tabStop = selected >= 0 ? selected : 0;
  const ids = tabs.map((t) => t.id).join('\n');
  useLayoutEffect(() => {
    const tab = buttons.current[selected];
    const row = tab?.closest('[role="tablist"]');
    if (!tab || !row) return;
    // Not scrollIntoView, which also scrolls the page around the row.
    const show = () => {
      const at = tab.getBoundingClientRect();
      const view = row.getBoundingClientRect();
      if (at.left < view.left) row.scrollLeft -= view.left - at.left;
      else if (at.right > view.right) row.scrollLeft += Math.min(at.right - view.right, at.left - view.left);
    };
    show();
    if (typeof ResizeObserver === 'undefined') return;
    // Only on a change of a size, not on each render: the user can scroll the row away from the chosen tab.
    const observer = new ResizeObserver(show);
    observer.observe(row);
    for (const each of row.children) observer.observe(each);
    return () => observer.disconnect();
  }, [selected, ids]);
  const choose = (index: number) => {
    const tab = tabs[index];
    if (!tab) return;
    buttons.current[index]?.focus();
    if (tab.id !== value) onChange(tab.id);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (onClose && e.key === 'Delete' && !e.repeat) { e.preventDefault(); onClose(tabs[index].id); return; }
    const next = tabTarget(e.key, index, tabs.length);
    if (next === null) return;
    e.preventDefault();
    choose(next);
  };
  return (
    <div role="tablist" aria-label={ariaLabel} aria-orientation="horizontal" className={cx('ui-window-tabs', className)} data-testid={testId}>
      {tabs.map((tab, index) => {
        const button = (
          <button
            key={tab.id}
            ref={(el) => { buttons.current[index] = el; }}
            type="button"
            role="tab"
            aria-selected={index === selected}
            aria-keyshortcuts={onClose && 'Delete'}
            tabIndex={index === tabStop ? 0 : -1}
            className={cx('ui-window-tabs__tab', index === selected && 'is-selected')}
            data-testid={tab.testId}
            onClick={() => choose(index)}
            onAuxClick={onClose && ((e) => { if (e.button === 1) onClose(tab.id); })}
            onKeyDown={(e) => onKeyDown(e, index)}
          >
            {tab.icon ? <Icon name={tab.icon} size={14} /> : null}
            <Clip>{tab.label}</Clip>
            {tab.badge == null ? null : typeof tab.badge === 'string' || typeof tab.badge === 'number' ? <Badge>{tab.badge}</Badge> : tab.badge}
          </button>
        );
        // The button is for the pointer: a tab holds no other control for the keys and the screen reader.
        return onClose ? (
          <span key={tab.id} role="presentation" className="ui-window-tabs__closable">
            {button}
            <span aria-hidden="true" className="ui-window-tabs__close"><IconButton icon="close" size="xs" label={tr('Zamknij kartę')} tabIndex={-1} onClick={() => onClose(tab.id)} /></span>
          </span>
        ) : button;
      })}
    </div>
  );
}
