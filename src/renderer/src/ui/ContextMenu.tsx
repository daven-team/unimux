// The app's context menus: one menu at a time per window, opened from anywhere with `openMenu` (at a point) or `openMenuAt`
// (under an element) and drawn by the one `<ContextMenuHost />` of the window as a floating `Menu`. Items may still be the
// 1.2.8 shape (LegacyMenuItem); they are normalized on open. A press outside the menu, leaving the window, choosing an item
// or Esc closes it; Esc gives the focus back to what had it before. A menu opened while a modal dialog is open renders into
// the dialog panel, so it paints above it and stays inside the aria-modal element.
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { Menu, normalizeMenuItems, type MenuCloseReason } from './Menu';
import { POPOVER_GAP } from './Popover';
import type { LegacyMenuItem, MenuItem } from './types';

/**
 * owner: who opened the menu (the title bar's menu bar marks its menus, useMenuOwner). onSide: Left / Right while the menu
 * is open (the menu bar moves to the neighbouring menu).
 */
export interface MenuOptions { owner?: string; onSide?: (dir: -1 | 1) => void }

interface OpenMenu {
  /** A new menu per open: the Menu remounts (focus, submenu and Esc layer start fresh). */
  seq: number;
  anchor: DOMRect;
  items: MenuItem[];
  returnFocus: HTMLElement | null;
  options: MenuOptions;
  /** The modal dialog panel the menu renders into, or null for the body. */
  host: HTMLElement | null;
}

const useMenu = create<{ menu: OpenMenu | null }>(() => ({ menu: null }));
let seq = 0;

/** The panel of the top modal dialog, if one is open. */
function modalHost(): HTMLElement | null {
  const dialogs = document.querySelectorAll<HTMLElement>('.ui-dialog[aria-modal="true"]');
  return dialogs.length ? dialogs[dialogs.length - 1] : null;
}

function show(anchor: DOMRect, items: readonly (MenuItem | LegacyMenuItem)[], options: MenuOptions): void {
  const previous = useMenu.getState().menu;
  const focus = document.activeElement;
  // Switching from one open menu to another (the menu bar) keeps what had the focus before the first one.
  const returnFocus = focus instanceof HTMLElement && !focus.closest('.ui-menu') ? focus : previous?.returnFocus ?? null;
  useMenu.setState({ menu: { seq: ++seq, anchor, items: normalizeMenuItems(items), returnFocus, options, host: modalHost() } });
}

/** Opens a menu with its top-left corner at the point (x, y), flipped or moved to stay inside the window. */
export function openMenu(x: number, y: number, items: readonly (MenuItem | LegacyMenuItem)[], options: MenuOptions = {}): void {
  // A zero-size anchor just above the point: the menu opens below it at the popover gap, so its corner is the point.
  const top = y - POPOVER_GAP;
  show({ left: x, right: x, top, bottom: top, width: 0, height: 0, x, y: top, toJSON: () => ({}) } as DOMRect, items, options);
}

/** Opens a menu under `el` (above it when there is no room below). */
export function openMenuAt(el: HTMLElement, items: readonly (MenuItem | LegacyMenuItem)[], options: MenuOptions = {}): void {
  show(el.getBoundingClientRect(), items, options);
}

/** The owner of the open menu (null: none open, or one without an owner). */
export const useMenuOwner = (): string | null => useMenu((s) => s.menu?.options.owner ?? null);
export const menuOwner = (): string | null => useMenu.getState().menu?.options.owner ?? null;
export const closeMenu = (): void => useMenu.setState({ menu: null });

/** Draws the open context menu; mounted once per window. */
export function ContextMenuHost() {
  const menu = useMenu((s) => s.menu);
  if (!menu) return null;
  return createPortal(<OpenContextMenu key={menu.seq} menu={menu} />, menu.host ?? document.body);
}

function OpenContextMenu({ menu }: { menu: OpenMenu }) {
  useOutsideClose();
  const onClose = (reason: MenuCloseReason) => {
    closeMenu();
    if (reason === 'escape') requestAnimationFrame(() => { if (menu.returnFocus?.isConnected) menu.returnFocus.focus({ preventScroll: true }); });
  };
  return (
    <Menu
      items={menu.items}
      anchor={menu.anchor}
      placement="bottom-start"
      autoFocus="first"
      onClose={onClose}
      onSide={menu.options.onSide}
      testId="context-menu"
      contextTestIds
    />
  );
}

/**
 * A press outside every open menu (the menu bar's titles excepted: they open, switch and close menus themselves) or leaving
 * the window closes the menu.
 */
function useOutsideClose(): void {
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (e.target instanceof Element && (e.target.closest('[data-menubar]') || e.target.closest('.ui-menu'))) return;
      closeMenu();
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('blur', closeMenu);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('blur', closeMenu);
    };
  }, []);
}
