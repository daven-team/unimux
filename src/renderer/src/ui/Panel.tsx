import { createContext, useCallback, useLayoutEffect, useRef, type FocusEvent, type HTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Panel.css';

type NativeDivProps = Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style' | 'children' | 'title' | 'role'>;

export type PanelHeaderProps = CommonProps & NativeDivProps & {
  title: ReactNode;
  /** A muted line under the title (a path, a count, a state). */
  subtitle?: ReactNode;
  /** Icon buttons on the right. */
  actions?: ReactNode;
  /** The way back, before the title. */
  lead?: ReactNode;
  /** What the content says after the title (a type, a count); it takes the room between the title and the actions. */
  extra?: ReactNode;
  ref?: Ref<HTMLDivElement>;
};

/** The 36 px head of a side panel or a page section: the title and an optional subtitle on the left, actions on the right. */
export function PanelHeader({ title, subtitle, actions, lead, extra, testId, className, ref, ...rest }: PanelHeaderProps) {
  return (
    <div {...rest} ref={ref} className={cx('ui-panel-header', subtitle != null && 'ui-panel-header--subtitle', !!lead && 'ui-panel-header--lead', extra != null && 'ui-panel-header--extra', className)} data-testid={testId}>
      {lead}
      <div className="ui-panel-header__text">
        <h2 className="ui-panel-header__title">{title}</h2>
        {subtitle != null ? <div className="ui-panel-header__subtitle">{subtitle}</div> : null}
      </div>
      {extra}
      {actions != null ? <div className="ui-panel-header__actions">{actions}</div> : null}
    </div>
  );
}

export type PanelToolbarProps = CommonProps & NativeDivProps & { children?: ReactNode; ref?: Ref<HTMLDivElement> };

/** A row under a PanelHeader for a search field, filters and small buttons; it wraps when the panel is narrow. */
export function PanelToolbar({ children, testId, className, ref, ...rest }: PanelToolbarProps) {
  return <div {...rest} ref={ref} className={cx('ui-panel-toolbar', className)} data-testid={testId}>{children}</div>;
}

export type PanelListRole = 'list' | 'listbox' | 'tree';

/** The role of the PanelList an Item sits in; null outside any PanelList. */
export const PanelListContext = createContext<PanelListRole | null>(null);

/** Marks the element of an Item that takes focus and keys (the row, or its option inside a listbox). */
export const ITEM_FOCUS_ATTR = 'data-ui-item-focus';

export type PanelListProps = CommonProps & NativeDivProps & {
  ariaLabel: string;
  /** 'list' (default): rows are list items, each clickable row is a tab stop. 'listbox' and 'tree': one tab stop on the
   * focused, else the selected, else the first row; the arrows move between rows. */
  role?: PanelListRole;
  /** The panel scrolls as a whole: the list is as high as its rows, and they stand 8 px from its edges as what is over them. */
  flows?: boolean;
  /** It stands on the page itself: the words of its rows line up with the title, only their fill goes past it, and the page scrolls. */
  onPage?: boolean;
  children?: ReactNode;
  ref?: Ref<HTMLDivElement>;
};

/** The row a key moves to from `index` (Up back, Down on, no wrap; Home and End), or null for other keys. */
export function listTarget(key: string, index: number, count: number): number | null {
  if (count === 0) return null;
  if (key === 'ArrowUp') return Math.max(0, index - 1);
  if (key === 'ArrowDown') return Math.min(count - 1, index + 1);
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/** The focusable rows that belong to `list` itself (rows of a list nested inside it are left to that list). */
function rowsOf(list: HTMLElement): HTMLElement[] {
  return [...list.querySelectorAll<HTMLElement>(`[${ITEM_FOCUS_ATTR}]`)].filter((row) => row.closest('.ui-panel-list') === list);
}

/** Leaves exactly one row of a listbox or tree in the tab order: the focused one, else the selected one, else the first. */
function syncTabStop(list: HTMLElement, preferred?: HTMLElement): void {
  const rows = rowsOf(list);
  const active = list.ownerDocument.activeElement;
  const stop = (preferred && rows.includes(preferred) ? preferred : null)
    ?? rows.find((row) => row === active)
    ?? rows.find((row) => row.getAttribute('aria-selected') === 'true')
    ?? rows[0];
  for (const row of rows) row.tabIndex = row === stop ? 0 : -1;
}

/**
 * A scrolling column of Items. As a 'listbox' or 'tree' it keeps one tab stop and moves focus with Up, Down, Home and
 * End; as a 'list' every clickable row is its own tab stop and the same keys move between rows too.
 */
export function PanelList({ ariaLabel, role = 'list', flows = false, onPage = false, children, testId, className, ref, onKeyDown, onFocus, ...rest }: PanelListProps) {
  const own = useRef<HTMLDivElement | null>(null);
  const roving = role !== 'list';
  const setRef = useCallback((el: HTMLDivElement | null) => {
    own.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) (ref as { current: HTMLDivElement | null }).current = el;
  }, [ref]);

  // React never sets tabIndex on the rows of a roving list, so this is the only writer; rows that come, go or change
  // selection inside memoized children are caught by the observer.
  useLayoutEffect(() => {
    const list = own.current;
    if (!list || !roving) return;
    syncTabStop(list);
    const observer = new MutationObserver(() => syncTabStop(list));
    observer.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
    return () => observer.disconnect();
  }, [roving]);

  const handleFocus = (e: FocusEvent<HTMLDivElement>) => {
    onFocus?.(e);
    const list = own.current;
    if (roving && list && e.target instanceof HTMLElement && e.target.hasAttribute(ITEM_FOCUS_ATTR)) syncTabStop(list, e.target);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(e);
    const list = own.current;
    if (e.defaultPrevented || !list || !(e.target instanceof HTMLElement) || !e.target.hasAttribute(ITEM_FOCUS_ATTR)) return;
    const rows = rowsOf(list);
    const index = rows.indexOf(e.target);
    if (index < 0) return;
    const next = listTarget(e.key, index, rows.length);
    if (next === null) return;
    e.preventDefault();
    rows[next].focus();
  };

  return (
    <PanelListContext.Provider value={role}>
      <div {...rest} ref={setRef} role={role} aria-label={ariaLabel} className={cx('ui-panel-list', flows && 'ui-panel-list--flows', onPage && 'ui-panel-list--page', className)} data-testid={testId} onKeyDown={handleKeyDown} onFocus={handleFocus}>
        {children}
      </div>
    </PanelListContext.Provider>
  );
}
