// Menu: a list of actions on the popover surface (role="menu"). Items are `menuitem` buttons (`menuitemcheckbox` when
// they carry `checked`), separators, section headers and rows of colour swatches. The keyboard follows the menu pattern:
// Up / Down (and Tab) move past disabled items and separators, Home / End jump to the ends, Enter / Space select and
// close, Right opens a submenu and Left closes it, a letter jumps to the next item starting with it. Every open menu is
// its own layer (layers.ts), so Esc closes only the top one: a submenu before its menu, a menu before the dialog under it.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from './Icon';
import { useLayer } from './layers';
import { placePopover, type Placement } from './Popover';
import { useUiText } from './text';
import type { CommonProps, LegacyMenuItem, MenuItem } from './types';
import { cx } from './cx';
import './Menu.css';

/** An action row of a menu (the variant with an id). */
type ActionItem = Extract<MenuItem, { id: string }>;

/**
 * Turns 1.2.8 menu items into design system ones: `{ label, onClick, hint, color, icon }` becomes
 * `{ id: 'item-<index>', label, onSelect: onClick, shortcut: hint, swatch: color }` (a ReactNode icon is kept as the
 * internal `iconNode`), `{ sep: true }` becomes `{ separator: true }`; headers, colour rows and items that already have
 * an id stay as they are. Submenus are normalized too.
 */
export function normalizeMenuItems(items: readonly (MenuItem | LegacyMenuItem)[]): MenuItem[] {
  return items.map((item, index): MenuItem => {
    if ('sep' in item) return { separator: true };
    if ('separator' in item || 'header' in item || 'colors' in item || 'id' in item) return item;
    const out: ActionItem = { id: `item-${index}`, label: item.label };
    if ('onClick' in item) {
      out.onSelect = item.onClick;
      if (item.hint !== undefined) out.shortcut = item.hint;
      if (item.color !== undefined) out.swatch = item.color;
      if (item.danger !== undefined) out.danger = item.danger;
      if (item.testId !== undefined) out.testId = item.testId;
    } else {
      out.submenu = normalizeMenuItems(item.submenu);
    }
    if (item.disabled !== undefined) out.disabled = item.disabled;
    if (item.icon !== undefined && item.icon !== null && item.icon !== false) out.iconNode = item.icon;
    return out;
  });
}

/** Why a menu closes: an item was chosen, or Esc (the opener then gets the focus back). */
export type MenuCloseReason = 'select' | 'escape';

export type MenuProps = CommonProps & {
  items: readonly MenuItem[];
  /** Called once an item is chosen (before its `onSelect`) and on Esc. */
  onClose: (reason: MenuCloseReason) => void;
  /** Names the menu for screen readers. */
  ariaLabel?: string;
  /** Floating: the menu is fixed next to this rectangle (a point is a zero-size one), flipped and kept inside the window. */
  anchor?: DOMRect | null;
  /** Where a floating menu opens against its anchor (default `bottom-start`). */
  placement?: Placement;
  /** On open: focus the menu itself (default, arrows then start at the first item), its first item, or nothing. */
  autoFocus?: 'menu' | 'first' | 'none';
  /** Left and Right that have nothing to do in the menu (a menu bar moves to its neighbouring menu). */
  onSide?: (dir: -1 | 1) => void;
  /** Gallery only: drawn in place, without the Esc layer and without taking the focus. */
  inline?: boolean;
  /** Items (by id) drawn in their hover or keyboard focus state: in the gallery, and the one Enter picks while a field keeps the focus. */
  demoStates?: Readonly<Record<string, 'hover' | 'focus'>>;
  /**
   * The context menu host's test ids, which the real-app scripts select by: `context-menu-item` for items without their
   * own `testId`, `context-menu-header`, `context-menu-hint` and `context-menu-sub` (the submenu). A submenu keeps them.
   */
  contextTestIds?: boolean;
};

const ITEMS = '[role^="menuitem"]:not([aria-disabled="true"])';

type OpenSub = { index: number; anchor: DOMRect; focus: boolean };

/** One menu. A floating one (with `anchor`) places itself; otherwise it lays out in place (inside a Popover, the gallery). */
export function Menu({ items, onClose, ariaLabel, anchor = null, placement = 'bottom-start', autoFocus = 'menu', onSide, inline = false, demoStates, contextTestIds = false, testId, className }: MenuProps) {
  const tr = useUiText();
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayer(!inline, () => close.current('escape'));
  const floating = !inline && anchor !== null;
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [sub, setSub] = useState<OpenSub | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!floating || !anchor || !el) return;
    const at = placePopover(anchor, { width: el.offsetWidth, height: el.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }, placement);
    setPosition({ x: at.x, y: at.y });
  }, [floating, anchor, placement]);

  /** The items the keyboard stops at, in order (a submenu is a separate element, so it is not among them). */
  const enabled = (): HTMLElement[] => Array.from(ref.current?.querySelectorAll<HTMLElement>(ITEMS) ?? []);

  // A floating menu takes the focus once it is placed (an element hidden while it is measured cannot take it).
  const ready = !floating || position !== null;
  useEffect(() => {
    const el = ref.current;
    if (inline || !ready || !el || autoFocus === 'none') return;
    const target = autoFocus === 'first' ? enabled()[0] ?? el : el;
    target.focus({ preventScroll: true });
  }, [inline, ready, autoFocus]);

  const openSub = (index: number, el: HTMLElement, focus: boolean) => setSub({ index, anchor: el.getBoundingClientRect(), focus });
  /** Closes the submenu; `refocus` puts the focus back on its item (Left and Esc in the submenu). */
  const closeSub = (index: number, refocus: boolean) => {
    setSub(null);
    if (refocus) ref.current?.querySelector<HTMLElement>(`[data-sub="${index}"]`)?.focus({ preventScroll: true });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.nativeEvent.isComposing) return;
    const list = enabled();
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const index = active ? list.indexOf(active) : -1;
    const move = (dir: 1 | -1) => {
      if (!list.length) return;
      const next = index < 0 ? (dir > 0 ? 0 : list.length - 1) : (index + dir + list.length) % list.length;
      list[next].focus();
    };
    let handled = true;
    switch (e.key) {
      case 'ArrowDown': move(1); break;
      case 'ArrowUp': move(-1); break;
      case 'Tab': move(e.shiftKey ? -1 : 1); break;
      case 'Home': list[0]?.focus(); break;
      case 'End': list[list.length - 1]?.focus(); break;
      case 'Enter':
      case ' ':
        // The item's own click path: select and close, or open its submenu with the focus in it.
        if (index >= 0) list[index].click();
        break;
      case 'ArrowRight':
        if (active && index >= 0 && active.dataset.sub !== undefined) active.click();
        else if (onSide) onSide(1);
        else handled = false;
        break;
      case 'ArrowLeft':
        if (onSide) onSide(-1);
        else handled = false;
        break;
      default: {
        if (e.key.length !== 1) { handled = false; break; }
        // Type to jump: the next item (after the focused one, wrapping) whose label starts with the letter.
        const letter = e.key.toLocaleLowerCase();
        const order = list.map((_, i) => list[(index + 1 + i) % list.length]);
        order.find((el) => (el.textContent ?? '').trim().toLocaleLowerCase().startsWith(letter))?.focus();
      }
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const lead = items.some((item) => 'id' in item && (item.icon !== undefined || item.iconNode !== undefined || item.checked !== undefined));
  const openItem = sub ? items[sub.index] : null;
  const subItems = openItem && 'id' in openItem && openItem.submenu?.length ? openItem.submenu : null;

  const row = (item: MenuItem, index: number): ReactNode => {
    if ('separator' in item) return <div key={index} role="separator" className="ui-menu__separator" />;
    if ('header' in item) return <div key={index} role="presentation" className="ui-menu__header" data-testid={contextTestIds ? 'context-menu-header' : undefined}>{item.header}</div>;
    if ('colors' in item) {
      return (
        <div key={index} role="group" aria-label={tr('Kolor')} className="ui-menu__colors" onMouseEnter={() => setSub(null)}>
          {item.colors.map((color) => (
            <button
              key={color}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="ui-menu__color"
              aria-label={tr('Kolor {color}', { color })}
              title={color}
              style={{ background: color }}
              onClick={() => { close.current('select'); item.onPick(color); }}
            />
          ))}
        </div>
      );
    }
    const hasSub = !!item.submenu?.length;
    const open = sub?.index === index;
    const demo = demoStates?.[item.id];
    const checkbox = item.checked !== undefined;
    return (
      <button
        key={item.id}
        type="button"
        role={checkbox ? 'menuitemcheckbox' : 'menuitem'}
        aria-checked={checkbox ? item.checked : undefined}
        aria-disabled={item.disabled || undefined}
        aria-haspopup={hasSub ? 'menu' : undefined}
        aria-expanded={hasSub ? open : undefined}
        tabIndex={-1}
        data-sub={hasSub ? index : undefined}
        data-testid={contextTestIds ? item.testId ?? 'context-menu-item' : item.testId}
        className={cx('ui-menu__item', item.danger && 'ui-menu__item--danger', open && 'is-open', demo === 'hover' && 'is-hover', demo === 'focus' && 'is-focus')}
        onMouseEnter={(e) => {
          if (!hasSub) { if (sub) setSub(null); return; }
          if (!item.disabled && !open) openSub(index, e.currentTarget, false);
        }}
        onClick={(e) => {
          if (item.disabled) return;
          if (hasSub) { openSub(index, e.currentTarget, true); return; }
          close.current('select');
          item.onSelect?.();
        }}
      >
        {lead ? (
          <span className="ui-menu__lead" aria-hidden="true">
            {checkbox ? (item.checked ? <Icon name="check" size={14} /> : null) : item.icon ? <Icon name={item.icon} size={14} /> : item.iconNode}
          </span>
        ) : null}
        <span className="ui-menu__label">
          {item.swatch ? <span className="ui-menu__swatch" style={{ background: item.swatch }} aria-hidden="true" /> : null}
          {item.label}
        </span>
        {item.shortcut ? <span className="ui-menu__shortcut" data-testid={contextTestIds ? 'context-menu-hint' : undefined}>{item.shortcut}</span> : null}
        {hasSub ? <span className="ui-menu__arrow" aria-hidden="true"><Icon name="chevron-right" size={12} /></span> : null}
      </button>
    );
  };

  return (
    <>
      <div
        ref={ref}
        role="menu"
        aria-label={ariaLabel}
        aria-orientation="vertical"
        tabIndex={-1}
        className={cx('ui-menu', lead && 'ui-menu--lead', floating && 'is-floating', floating && !position && 'is-measuring', inline && 'is-inline', className)}
        style={floating && position ? { left: position.x, top: position.y } : undefined}
        data-testid={testId}
        onKeyDown={onKeyDown}
        onContextMenu={(e) => e.preventDefault()}
      >
        {items.map(row)}
      </div>
      {sub && subItems && openItem && 'id' in openItem ? (
        <Menu
          items={subItems}
          ariaLabel={openItem.label}
          anchor={sub.anchor}
          placement="right-start"
          autoFocus={sub.focus ? 'first' : 'none'}
          onClose={(reason) => (reason === 'escape' ? closeSub(sub.index, true) : close.current(reason))}
          onSide={(dir) => (dir < 0 ? closeSub(sub.index, true) : onSide?.(dir))}
          testId={contextTestIds ? 'context-menu-sub' : undefined}
          contextTestIds={contextTestIds}
        />
      ) : null}
    </>
  );
}
