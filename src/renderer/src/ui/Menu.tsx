// Menu: a list of actions on the popover surface (role="menu"). Items are `menuitem` buttons (`menuitemcheckbox` when
// they carry `checked`), separators, section headers and rows of colour swatches. The keyboard follows the menu pattern:
// Up / Down (and Tab) move past disabled items and separators, Home / End jump to the ends, Enter / Space select and
// close, Right opens a submenu and Left closes it, a letter jumps to the next item starting with it. Every open menu is
// its own layer (layers.ts), so Esc closes only the top one: a submenu before its menu, a menu before the dialog under it.
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from './Icon';
import { useLayer } from './layers';
import { placePopover, POPOVER_GAP, type Placement } from './Popover';
import { useUiText } from './text';
import type { CommonProps, MenuItem } from './types';
import { cx } from './cx';
import './SectionLabel.css';
import './Swatches.css';
import './Menu.css';

/** Why a menu closes: an item was chosen, or Esc (the opener then gets the focus back). */
export type MenuCloseReason = 'select' | 'escape';

export type MenuProps = CommonProps & {
  items: readonly MenuItem[];
  /** Called once an item is chosen (before its `onSelect`; `isPointer`: with the mouse, not the keyboard) and on Esc. */
  onClose: (reason: MenuCloseReason, isPointer?: boolean) => void;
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
  /** For a menu that opened without a press: it would lie over the row it belongs to, and the press meant for the row would land in it. */
  onCovers?: () => void;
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
export function Menu({ items, onClose, ariaLabel, anchor = null, placement = 'bottom-start', autoFocus = 'menu', onSide, onCovers, inline = false, demoStates, contextTestIds = false, testId, className }: MenuProps) {
  const tr = useUiText();
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const covers = useRef(onCovers);
  covers.current = onCovers;
  useLayer(!inline, () => close.current('escape'));
  const floating = !inline && anchor !== null;
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [sub, setSub] = useState<OpenSub | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!floating || !anchor || !el) return;
    // The buttons of the window stay free, but for the menus of the title bar itself.
    const bar = document.querySelector('.titlebar')?.getBoundingClientRect().bottom ?? 0;
    const top = anchor.top >= bar ? bar : 0;
    el.style.setProperty('--menu-top', `${top}px`);
    const at = placePopover(anchor, { width: el.offsetWidth, height: el.offsetHeight }, { width: window.innerWidth, height: window.innerHeight, top }, placement);
    if (covers.current && at.x < anchor.right - POPOVER_GAP && at.x + el.offsetWidth > anchor.left + POPOVER_GAP) { covers.current(); return; }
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

  const lead = items.some((item) => 'id' in item && (item.icon !== undefined || item.media !== undefined || item.checked !== undefined));
  const openItem = sub ? items[sub.index] : null;
  const subItems = openItem && 'id' in openItem && openItem.submenu?.length ? openItem.submenu : null;

  const row = (item: MenuItem, index: number): ReactNode => {
    if ('separator' in item) return <div key={index} role="separator" className="ui-menu__separator" />;
    if ('header' in item) return <div key={index} role="presentation" className="ui-section-label ui-menu__header" data-testid={contextTestIds ? 'context-menu-header' : undefined}>{item.header}</div>;
    if ('colors' in item) {
      return (
        <div key={index} role="group" aria-label={tr('Kolor')} className="ui-menu__colors" onMouseEnter={() => setSub(null)}>
          {item.colors.map((color) => (
            <button
              key={color}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="ui-swatch ui-menu__color"
              aria-label={tr('Kolor {color}', { color })}
              title={color}
              style={{ background: color }}
              onClick={(e) => { close.current('select', e.detail > 0); item.onPick(color); }}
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
        aria-labelledby={item.description ? `${id}-${index}-label` : undefined}
        aria-describedby={item.description ? `${id}-${index}-description` : undefined}
        aria-disabled={item.disabled || undefined}
        aria-haspopup={hasSub ? 'menu' : undefined}
        aria-expanded={hasSub ? open : undefined}
        tabIndex={-1}
        data-sub={hasSub ? index : undefined}
        data-action={item.id}
        data-testid={contextTestIds ? item.testId ?? 'context-menu-item' : item.testId}
        className={cx('ui-menu__item', item.danger && 'ui-menu__item--danger', open && 'is-open', demo === 'hover' && 'is-hover', demo === 'focus' && 'is-focus')}
        onMouseEnter={(e) => {
          if (!hasSub) { if (sub) setSub(null); return; }
          if (!item.disabled && !open) openSub(index, e.currentTarget, false);
        }}
        onClick={(e) => {
          if (item.disabled) return;
          if (hasSub) { openSub(index, e.currentTarget, true); return; }
          // Enter and Space click the item from code: such a click has no detail.
          close.current('select', e.detail > 0);
          item.onSelect?.();
        }}
      >
        {lead ? (
          <span className="ui-menu__lead" aria-hidden="true">
            {checkbox ? (item.checked ? <Icon name="check" size={16} /> : null) : item.media ?? (item.icon ? <Icon name={item.icon} size={16} /> : null)}
          </span>
        ) : null}
        <span className="ui-menu__label">
          {item.swatch ? <span className="ui-menu__swatch" style={{ background: item.swatch }} aria-hidden="true" /> : null}
          {item.description ? <span id={`${id}-${index}-label`}>{item.label}</span> : item.label}
          {item.description ? <span id={`${id}-${index}-description`} className="ui-menu__description">{item.description}</span> : null}
        </span>
        {item.shortcut ? <span className="ui-menu__shortcut" data-testid={contextTestIds ? 'context-menu-hint' : undefined}>{item.shortcut}</span> : null}
        {hasSub ? <span className="ui-menu__arrow" aria-hidden="true"><Icon name="chevron-right" size={14} /></span> : null}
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
        className={cx('ui-menu', lead && 'ui-menu--lead', items.some((item) => 'id' in item && item.media !== undefined) && 'ui-menu--media', floating && 'is-floating', floating && !position && 'is-measuring', inline && 'is-inline', className)}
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
          onCovers={sub.focus ? undefined : () => setSub(null)}
          onClose={(reason, isPointer) => (reason === 'escape' ? closeSub(sub.index, true) : close.current(reason, isPointer))}
          onSide={(dir) => (dir < 0 ? closeSub(sub.index, true) : onSide?.(dir))}
          testId={contextTestIds ? 'context-menu-sub' : undefined}
          contextTestIds={contextTestIds}
        />
      ) : null}
    </>
  );
}
