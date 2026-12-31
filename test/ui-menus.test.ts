// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hover, leave, mount as mountNode, press, type Mounted } from './helpers/dom';

// A non-literal path keeps the renderer's .tsx out of the node typecheck project (as in ui-basics.test.ts).
const base = '../src/renderer/src/ui/';
let ui: any; let h: any;
beforeAll(async () => { vi.stubGlobal('mc', { platform: 'win32' }); ui = await import(/* @vite-ignore */ `${base}index`); h = (await import('react')).createElement; });
// Every tree is unmounted after its test, so no menu (and no Esc layer) of one test is left for the next.
const mounted: Mounted[] = [];
const mount = async (node: any) => { const m = await mountNode(node); mounted.push(m); return m; };
afterEach(async () => {
  vi.useRealTimers();
  for (const m of mounted.splice(0)) await m.unmount();
  await act(async () => { ui.closeMenu(); });
});

describe('menus', () => {
  it('moves with arrows past disabled items and selects with Enter', async () => {
    const a = vi.fn(); const c = vi.fn(); const onClose = vi.fn();
    const { container } = await mount(h(ui.Menu, { onClose, items: [{ id: 'a', label: 'A', onSelect: a }, { id: 'b', label: 'B', disabled: true }, { separator: true }, { id: 'c', label: 'C', onSelect: c, checked: true }] }));
    const menu = container.querySelector('[role="menu"]')!;
    await press(menu, 'ArrowDown'); await press(menu, 'ArrowDown');
    expect(document.activeElement!.textContent).toContain('C');
    expect(document.activeElement!.getAttribute('role')).toBe('menuitemcheckbox');
    await press(document.activeElement!, 'Enter');
    expect([c.mock.calls.length, onClose.mock.calls.length, a.mock.calls.length]).toEqual([1, 1, 0]);
  });
  it('a dialog that a chosen item opens gives the focus back to what had it before the menu', async () => {
    const { useState } = await import('react');
    const Page = () => {
      const [isOpen, setIsOpen] = useState(false);
      return h('div', null,
        h('button', { onContextMenu: () => ui.openMenu(5, 5, [{ id: 'edit', label: 'Edit', onSelect: () => setIsOpen(true) }]) }, 'row'),
        h(ui.ContextMenuHost),
        h(ui.Dialog, { open: isOpen, onClose: () => setIsOpen(false), title: 'Editor' }, h('input')));
    };
    const { container } = await mount(h(Page));
    const row = container.querySelector('button')!;
    row.focus();
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })); });
    expect(document.activeElement!.textContent).toBe('Edit');
    await press(document.activeElement!, 'Enter');
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.contains(document.activeElement)).toBe(true);
    await press(dialog, 'Escape');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(row);
  });
  it('Esc closes only the top layer', async () => {
    const closeDialog = vi.fn(); const closeMenu = vi.fn(); const outer = vi.fn();
    document.addEventListener('keydown', outer);
    await mount(h(ui.Dialog, { open: true, onClose: closeDialog, title: 'D' }, h(ui.Popover, { open: true, anchor: { left: 0, right: 10, top: 0, bottom: 10, width: 10, height: 10 } as DOMRect, onClose: closeMenu }, h(ui.Menu, { onClose: closeMenu, items: [{ id: 'x', label: 'X' }] }))));
    await press(document.querySelector('[role="menu"]')!, 'Escape');
    expect([closeMenu.mock.calls.length, closeDialog.mock.calls.length, outer.mock.calls.length]).toEqual([1, 0, 0]);
    document.removeEventListener('keydown', outer);
  });
  it('HoverCard opens after 250 ms and closes 80 ms after leaving', async () => {
    vi.useFakeTimers();
    const { container } = await mount(h(ui.HoverCard, { trigger: h('button', null, 'ring'), content: h('div', { 'data-testid': 'card' }, 'limits') }));
    await hover(container.querySelector('button')!);
    await vi.advanceTimersByTimeAsync(249);
    expect(document.querySelector('[data-testid="card"]')).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(document.querySelector('[data-testid="card"]')).not.toBeNull();
    await leave(container.querySelector('button')!);
    await vi.advanceTimersByTimeAsync(80);
    expect(document.querySelector('[data-testid="card"]')).toBeNull();
  });
  it('HoverCard opens from its handle, stays while held and gives the focus back without opening again', async () => {
    vi.useFakeTimers();
    const handle: { current: any } = { current: null };
    const card = () => document.querySelector('[data-testid="card"]');
    const node = (hold: boolean) => h(ui.HoverCard, { handle, hold, trigger: h('button', null, 'ring'), content: h('button', { 'data-testid': 'card' }, 'limits') });
    const { container, rerender } = await mount(node(false));
    const ring = container.querySelector('button')!;
    await act(async () => { handle.current.open(); });
    expect(card()).not.toBeNull();
    // A menu opened from the card holds it; when the menu is gone, the card goes too unless the pointer is back on it.
    await rerender(node(true));
    await leave(document.querySelector('.ui-hovercard')!);
    await vi.advanceTimersByTimeAsync(500);
    expect(card()).not.toBeNull();
    await rerender(node(false));
    await vi.advanceTimersByTimeAsync(80);
    expect(card()).toBeNull();
    await act(async () => { handle.current.open(); });
    (card() as HTMLElement).focus();
    await press(card()!, 'Escape');
    expect([document.activeElement, card()]).toEqual([ring, null]);
  });
  it('a quiet HoverCard does not open from the pointer or the focus, and tells when it is closed on purpose', async () => {
    vi.useFakeTimers();
    try {
      const handle: { current: any } = { current: null }; const onClose = vi.fn();
      const node = (quiet: boolean) => h(ui.HoverCard, { handle, quiet, onClose, trigger: h('button', null, 'ring'), content: h('div', { 'data-testid': 'card' }, 'limits') });
      const { container, rerender } = await mount(node(true));
      const button = container.querySelector('button')!; const card = () => document.querySelector('[data-testid="card"]');
      const hover = async (to: 'pointerover' | 'pointerout') => act(async () => { button.dispatchEvent(new MouseEvent(to, { bubbles: true })); vi.advanceTimersByTime(300); });
      await hover('pointerover');
      await act(async () => { button.focus(); });
      expect(card()).toBeNull();
      await hover('pointerout');
      await rerender(node(false));
      await hover('pointerover');
      expect(card()).not.toBeNull();
      await hover('pointerout');
      expect([card(), onClose.mock.calls.length]).toEqual([null, 0]);
      await act(async () => { handle.current.open(); });
      await act(async () => { document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
      expect([card(), onClose.mock.calls.length]).toEqual([null, 1]);
    } finally { vi.useRealTimers(); }
  });
  it.each([['the mouse', 1], ['the keyboard', 0]])('a held HoverCard after an item is chosen with %s from its menu', async (_, detail) => {
    vi.useFakeTimers();
    const handle: { current: any } = { current: null };
    const node = (hold: boolean) => h('div', null, h(ui.ContextMenuHost),
      h(ui.HoverCard, { handle, hold, trigger: h('button', null, 'ring'), content: h('button', { 'data-testid': 'card' }, 'more') }));
    const { rerender } = await mount(node(false));
    const card = () => document.querySelector<HTMLElement>('[data-testid="card"]');
    await act(async () => { handle.current.open(); });
    const more = card()!;
    more.focus();
    await act(async () => { ui.openMenuAt(more, [{ id: 'copy', label: 'Copy' }]); });
    await rerender(node(true));
    await leave(document.querySelector('.ui-hovercard')!);
    await act(async () => { document.activeElement!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail })); });
    await rerender(node(false));
    await vi.advanceTimersByTimeAsync(400);
    // The mouse is away from the card, so it closes; the keyboard goes on where it was.
    expect(card()).toBe(detail ? null : more);
    if (!detail) expect(document.activeElement).toBe(more);
  });
  it('opens a menu through the context menu host with its shared test ids, and closes on a choice', async () => {
    const copy = vi.fn();
    await mount(h(ui.ContextMenuHost));
    await act(async () => { ui.openMenu(20, 30, [{ header: 'Plik' }, { id: 'copy', label: 'Kopiuj', onSelect: copy, shortcut: 'Ctrl+C' }, { separator: true }, { colors: ['#123456'], onPick: () => {} }]); });
    const menu = document.querySelector('[data-testid="context-menu"]')!;
    expect(menu.getAttribute('role')).toBe('menu');
    expect(menu.querySelector('[data-testid="context-menu-header"]')!.textContent).toBe('Plik');
    const item = menu.querySelector<HTMLElement>('[data-testid="context-menu-item"]')!;
    expect([item.firstChild!.textContent, menu.querySelector('[data-testid="context-menu-hint"]')!.textContent]).toEqual(['Kopiuj', 'Ctrl+C']);
    expect(document.activeElement).toBe(item);
    await act(async () => { item.click(); });
    expect([copy.mock.calls.length, document.querySelector('[data-testid="context-menu"]')]).toEqual([1, null]);
  });
  it('leaves the title bar free, but for the menus of the bar itself', async () => {
    const bar = document.body.appendChild(document.createElement('div'));
    bar.className = 'titlebar';
    bar.getBoundingClientRect = () => ({ bottom: 36 }) as DOMRect;
    await mount(h(ui.ContextMenuHost));
    const opens = async (y: number) => {
      await act(async () => { ui.openMenu(20, y, [{ id: 'copy', label: 'Kopiuj' }]); });
      const { style } = document.querySelector<HTMLElement>('[data-testid="context-menu"]')!;
      return [style.top, style.getPropertyValue('--menu-top')];
    };
    try {
      expect([await opens(41), await opens(12)]).toEqual([['44px', '36px'], ['12px', '0px']]);
    } finally {
      bar.remove();
    }
  });
  it('opens a submenu with Right, closes it with Left or Esc and keeps the menu open', async () => {
    const deep = vi.fn(); const onClose = vi.fn();
    await mount(h(ui.Menu, { onClose, autoFocus: 'first', items: [{ id: 'more', label: 'More', submenu: [{ id: 'deep', label: 'Deep', onSelect: deep }] }, { id: 'other', label: 'Other' }] }));
    const parent = document.activeElement as HTMLElement;
    expect(parent.getAttribute('aria-haspopup')).toBe('menu');
    await press(parent, 'ArrowRight');
    expect(document.activeElement!.textContent).toBe('Deep');
    await press(document.activeElement!, 'ArrowLeft');
    expect([document.activeElement, document.querySelectorAll('[role="menu"]').length]).toEqual([parent, 1]);
    await press(parent, 'Enter');
    await press(document.activeElement!, 'Escape');
    expect([document.activeElement, document.querySelectorAll('[role="menu"]').length, onClose.mock.calls.length]).toEqual([parent, 1, 0]);
    await press(parent, 'ArrowRight');
    await press(document.activeElement!, 'Enter');
    expect([deep.mock.calls.length, onClose.mock.calls]).toEqual([1, [['select', false]]]);
  });
  it('opens a submenu under the pointer only where it leaves its row in sight, and with a click in any case', async () => {
    const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!;
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 300 });
    try {
      await mount(h(ui.Menu, { onClose: () => {}, items: [{ id: 'more', label: 'More', submenu: [{ id: 'deep', label: 'Deep' }] }, { id: 'other', label: 'Other' }] }));
      const row = document.querySelector<HTMLElement>('[data-action="more"]')!;
      const count = () => document.querySelectorAll('[role="menu"]').length;
      const at = (left: number) => { row.getBoundingClientRect = () => ({ left, right: left + 200, top: 0, bottom: 32, width: 200, height: 32 }) as DOMRect; };
      vi.stubGlobal('innerWidth', 1000);
      at(12);
      await hover(row);
      expect(count()).toBe(2);
      await hover(document.querySelector('[data-action="other"]')!);
      // No room on either side: it would lie over the row, and the press meant for the row would land in it.
      vi.stubGlobal('innerWidth', 400);
      await hover(row);
      expect(count()).toBe(1);
      await act(async () => { row.click(); });
      expect([count(), document.activeElement!.textContent]).toEqual([2, 'Deep']);
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', width);
      vi.stubGlobal('innerWidth', 1024);
    }
  });
  it('jumps to the next item starting with a typed letter', async () => {
    await mount(h(ui.Menu, { onClose: () => {}, items: [{ id: 'a', label: 'Kopiuj' }, { id: 'b', label: 'Wklej' }, { id: 'c', label: 'Kolor' }] }));
    const menu = document.querySelector('[role="menu"]')!;
    await press(menu, 'k');
    expect(document.activeElement!.textContent).toBe('Kopiuj');
    await press(document.activeElement!, 'k');
    expect(document.activeElement!.textContent).toBe('Kolor');
  });
  it('keeps the surface on a submenu of a menu inside a popover', async () => {
    const rect = { left: 0, right: 10, top: 0, bottom: 10, width: 10, height: 10 } as DOMRect;
    await mount(h(ui.Popover, { open: true, anchor: rect, onClose: () => {} }, h(ui.Menu, { onClose: () => {}, autoFocus: 'first', items: [{ id: 'more', label: 'More', submenu: [{ id: 'deep', label: 'Deep' }] }] })));
    await press(document.activeElement!, 'ArrowRight');
    const [menu, submenu] = Array.from(document.querySelectorAll('.ui-popover > [role="menu"]'));
    expect(submenu.classList.contains('is-floating')).toBe(true);
    // The rule that drops the menu's own surface inside a popover matches the menu, not its floating submenu.
    const css = readFileSync(join(__dirname, '../src/renderer/src/ui/Menu.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const selector = /(\.ui-popover > \.ui-menu[^{]*)\{/.exec(css)![1].trim();
    expect([menu.matches(selector), submenu.matches(selector)]).toEqual([true, false]);
  });
  it('raises a context menu opened from inside a popover to the popover layer', async () => {
    const rect = { left: 0, right: 10, top: 0, bottom: 10, width: 10, height: 10 } as DOMRect;
    await mount(h('div', null, h(ui.ContextMenuHost), h(ui.Popover, { open: true, anchor: rect, onClose: () => {} }, h('button', { 'data-testid': 'inside' }, 'x'))));
    await act(async () => { ui.openMenuAt(document.querySelector<HTMLElement>('[data-testid="inside"]')!, [{ id: 'a', label: 'A' }]); });
    expect(document.querySelector('[data-testid="context-menu"]')!.parentElement!.className).toBe('ui-context-menu-layer');
    await act(async () => { ui.closeMenu(); });
    await act(async () => { ui.openMenu(5, 5, [{ id: 'a', label: 'A' }]); });
    expect(document.querySelector('[data-testid="context-menu"]')!.parentElement).toBe(document.body);
  });
});
