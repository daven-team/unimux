// The app's context menus: one menu at a time per window, opened from anywhere with `openMenu` (at a point) or `openMenuAt`
// (under an element) and drawn by the one `<ContextMenuHost />` of the window as a floating `Menu`. A press outside
// the menu, leaving the window, choosing an item or Esc closes it; the last two give the focus back to what had it before. A menu
// opened while a modal dialog is open renders into the dialog panel, so it paints above it and stays inside the aria-modal
// element. A menu opened from inside a Popover or HoverCard (--z-popover) is raised to their layer, so it does not paint
// under them.
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { Menu, type MenuCloseReason } from './Menu';
import { POPOVER_GAP } from './Popover';
import type { MenuItem } from './types';

/**
 * owner: who opened the menu (the title bar's menu bar marks its menus, useMenuOwner). onSide: Left / Right while the menu
 * is open (the menu bar moves to the neighbouring menu).
 */
export interface MenuOptions { owner?: string; onSide?: (dir: -1 | 1) => void; /** Names the menu for screen readers. */ label?: string }

interface OpenMenu {
  /** A new menu per open: the Menu remounts (focus, submenu and Esc layer start fresh). */
  seq: number;
  anchor: DOMRect;
  items: readonly MenuItem[];
  returnFocus: HTMLElement | null;
  options: MenuOptions;
  /** The modal dialog panel the menu renders into, or null for the body. */
  host: HTMLElement | null;
  /** Opened from inside a Popover or HoverCard: the menu goes to their layer. */
  overPopover: boolean;
}

const useMenu = create<{ menu: OpenMenu | null }>(() => ({ menu: null }));
let seq = 0;

/** The panel of the top modal dialog, if one is open. */
function modalHost(): HTMLElement | null {
  const dialogs = document.querySelectorAll<HTMLElement>('.ui-dialog[aria-modal="true"]');
  return dialogs.length ? dialogs[dialogs.length - 1] : null;
}

/** Whether the opener (or what has the focus) sits inside an open Popover or HoverCard. */
function insidePopover(opener: Element | null): boolean {
  return [opener, document.activeElement].some((el) => !!el?.closest('.ui-popover'));
}

function show(anchor: DOMRect, items: readonly MenuItem[], options: MenuOptions, opener: Element | null): void {
  const previous = useMenu.getState().menu;
  const focus = document.activeElement;
  // Switching from one open menu to another (the menu bar) keeps what had the focus before the first one.
  const returnFocus = focus instanceof HTMLElement && !focus.closest('.ui-menu') ? focus : previous?.returnFocus ?? null;
  useMenu.setState({ menu: { seq: ++seq, anchor, items, returnFocus, options, host: modalHost(), overPopover: insidePopover(opener) } });
}

/** Opens a menu with its top-left corner at the point (x, y), flipped or moved to stay inside the window. */
export function openMenu(x: number, y: number, items: readonly MenuItem[], options: MenuOptions = {}): void {
  // A zero-size anchor just above the point: the menu opens below it at the popover gap, so its corner is the point.
  const top = y - POPOVER_GAP;
  // The element under the point is what was right-clicked (jsdom has no elementFromPoint).
  const opener = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null;
  show({ left: x, right: x, top, bottom: top, width: 0, height: 0, x, y: top, toJSON: () => ({}) } as DOMRect, items, options, opener);
}

/** Opens a menu under `el` (above it when there is no room below). */
export function openMenuAt(el: HTMLElement, items: readonly MenuItem[], options: MenuOptions = {}): void {
  show(el.getBoundingClientRect(), items, options, el);
}

/** The owner of the open menu (null: none open, or one without an owner). */
export const useMenuOwner = (): string | null => useMenu((s) => s.menu?.options.owner ?? null);
export const menuOwner = (): string | null => useMenu.getState().menu?.options.owner ?? null;
export const closeMenu = (): void => useMenu.setState({ menu: null });

/** Draws the open context menu; mounted once per window. */
export function ContextMenuHost() {
  const menu = useMenu((s) => s.menu);
  if (!menu) return null;
  const open = <OpenContextMenu key={menu.seq} menu={menu} />;
  // The layer wrapper has `display: contents`; it raises the menu and its submenus together.
  return createPortal(menu.overPopover ? <div className="ui-context-menu-layer">{open}</div> : open, menu.host ?? document.body);
}

function OpenContextMenu({ menu }: { menu: OpenMenu }) {
  useOutsideClose();
  const onClose = (reason: MenuCloseReason, isPointer = false) => {
    const giveBack = () => { if (menu.returnFocus?.isConnected) menu.returnFocus.focus({ preventScroll: true }); };
    // Before the action of the item runs: a dialog it opens finds there where the focus goes when it closes.
    // Not into a hover card after a click: the focus would hold the card open with the pointer already away from it.
    if (reason === 'select' && !(isPointer && menu.returnFocus?.closest('.ui-hovercard'))) giveBack();
    closeMenu();
    if (reason === 'escape') requestAnimationFrame(giveBack);
  };
  return (
    <Menu
      items={menu.items}
      anchor={menu.anchor}
      placement="bottom-start"
      autoFocus="first"
      onClose={onClose}
      onSide={menu.options.onSide}
      ariaLabel={menu.options.label}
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
