// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { axeViolations, mount, press } from './helpers/dom';

// A non-literal path keeps the renderer's .tsx out of the node typecheck project (as in ui-basics.test.ts).
const base = '../src/renderer/src/ui/';
let ui: any; let h: any; let useState: any;
beforeAll(async () => { vi.stubGlobal('mc', { platform: 'win32' }); ui = await import(/* @vite-ignore */ `${base}index`); ({ createElement: h, useState } = await import('react')); });

/** One press as a browser sends it: `pointerdown`, then (after React has flushed what it set off) `mousedown`. */
async function pressOn(el: Element): Promise<void> {
  await act(async () => { el.dispatchEvent(new (globalThis.PointerEvent ?? MouseEvent)('pointerdown', { bubbles: true })); });
  await act(async () => { el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
}

describe('Dialog', () => {
  it('is a labelled modal dialog that traps focus and closes on Esc and the scrim', async () => {
    const onClose = vi.fn();
    const m = await mount(h(ui.Dialog, { open: true, onClose, title: 'Projekt', testId: 'dialog-project' }, h('input', { 'aria-label': 'a' }), h('button', null, 'b')));
    const dialog = document.querySelector('[data-testid="dialog-project"]')!;
    expect([dialog.getAttribute('role'), dialog.getAttribute('aria-modal')]).toEqual(['dialog', 'true']);
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)!.textContent).toBe('Projekt');
    expect(dialog.contains(document.activeElement)).toBe(true);
    await press(document.activeElement!, 'Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
    await pressOn(dialog.parentElement!);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(await axeViolations(document.body)).toEqual([]);
    await m.unmount();
  });
  it('with a side has the title over it, the body beside it and the X last, and stays one dialog', async () => {
    const onClose = vi.fn();
    const list = h(ui.PanelList, { role: 'listbox', ariaLabel: 'Wersje' }, h(ui.Item, { title: '1.3.0', selected: true, onClick: vi.fn() }), h(ui.Item, { title: '1.2.8', onClick: vi.fn() }));
    const m = await mount(h(ui.Dialog, { open: true, onClose, title: 'Co nowego', size: 'xl', side: list, testId: 'dialog-two' }, h('button', null, 'Aktualizuj')));
    const part = (name: string) => document.querySelector(`[data-testid="dialog-two${name}"]`)!;
    const dialog = part('');
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)).toBe(part('-title'));
    expect([part('-side').firstElementChild === part('-title'), part('-side').contains(part('-body')), dialog.querySelectorAll('[role="dialog"]').length]).toEqual([true, false, 0]);
    // The order of Tab is the order on the screen: the list, the content, the X.
    expect([...dialog.querySelectorAll<HTMLElement>('[role="option"], button')].map((el) => el.textContent || el.getAttribute('aria-label'))).toEqual(['1.3.0', '1.2.8', 'Aktualizuj', 'Zamknij']);
    expect(dialog.querySelector('[role="option"]')).toBe(document.activeElement);
    // What opens inside goes to the panel itself: the columns cut what sticks out of them.
    expect(await axeViolations(document.body)).toEqual([]);
    (part('-close') as HTMLButtonElement).click();
    expect(onClose).toHaveBeenCalledOnce();
    await m.unmount();
  });
  it('keeps its X with an action of its own when not dismissable', async () => {
    const onClose = vi.fn();
    const onCloseButton = vi.fn();
    const m = await mount(h(ui.Dialog, { open: true, onClose, onCloseButton, title: 'X', dismissable: false, testId: 'dialog-asks' }, h('button', null, 'b')));
    await press(document.activeElement!, 'Escape');
    expect(onCloseButton).not.toHaveBeenCalled();
    (document.querySelector('[data-testid="dialog-asks-close"]') as HTMLButtonElement).click();
    expect([onCloseButton.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 0]);
    await m.unmount();
  });
  it('ignores Esc and the scrim when not dismissable', async () => {
    const onClose = vi.fn();
    const m = await mount(h(ui.Dialog, { open: true, onClose, title: 'X', dismissable: false, testId: 'dialog-fixed' }, h('button', null, 'b')));
    await press(document.activeElement!, 'Escape');
    await pressOn(document.querySelector('[data-testid="dialog-fixed"]')!.parentElement!);
    expect(onClose).not.toHaveBeenCalled();
    await m.unmount();
  });
});

describe('useConfirm', () => {
  it('resolves true on confirm and false on cancel', async () => {
    let ask: any;
    const Probe = () => { ask = ui.useConfirm(); return null; };
    await mount(h('div', null, h(Probe), h(ui.ConfirmHost)));
    const yes = ask({ title: 'Usunąć?', message: 'Na pewno', confirmLabel: 'Usuń', tone: 'danger' });
    await vi.waitFor(() => expect(document.querySelector('[data-testid="confirm-ok"]')).not.toBeNull());
    expect(document.querySelector('[data-testid="confirm-ok"]')!.className).toContain('ui-button--danger');
    (document.querySelector('[data-testid="confirm-ok"]') as HTMLButtonElement).click();
    await expect(yes).resolves.toBe(true);
    const no = ask({ title: 'T', message: 'M', confirmLabel: 'OK' });
    await vi.waitFor(() => expect(document.querySelector('[data-testid="confirm-cancel"]')).not.toBeNull());
    (document.querySelector('[data-testid="confirm-cancel"]') as HTMLButtonElement).click();
    await expect(no).resolves.toBe(false);
  });
  it.each([false, true])('a held Enter presses no button of it (cautious: %s)', async (cautious) => {
    const onConfirm = vi.fn(); const onCancel = vi.fn();
    const m = await mount(h(ui.ConfirmDialog, { open: true, title: 'T', message: 'M', confirmLabel: 'OK', cautious, onConfirm, onCancel }));
    const focused = document.activeElement as HTMLElement;
    expect(focused.dataset.testid).toBe(cautious ? 'confirm-cancel' : 'confirm-ok');
    // The browser clicks a focused button on keydown, unless it is prevented.
    const held = async (repeat: boolean) => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, repeat });
      await act(async () => { focused.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    expect([await held(true), await held(false)]).toEqual([true, false]);
    await press(document.querySelector('[data-testid="dialog-confirm"]')!, 'Enter', { repeat: true });
    expect([onConfirm.mock.calls.length, onCancel.mock.calls.length]).toEqual([0, 0]);
    await m.unmount();
  });
});

describe('placePopover', () => {
  const anchor = { left: 100, right: 160, top: 100, bottom: 120, width: 60, height: 20, x: 100, y: 100 } as DOMRect;
  it('opens below and flips above when there is no room', () => {
    expect(ui.placePopover(anchor, { width: 200, height: 100 }, { width: 1000, height: 800 }, 'bottom-start')).toEqual({ x: 100, y: 124, placement: 'bottom-start' });
    expect(ui.placePopover(anchor, { width: 200, height: 100 }, { width: 1000, height: 200 }, 'bottom-start').placement).toBe('top-start');
  });
  it('stays 8 px inside the viewport', () => {
    expect(ui.placePopover(anchor, { width: 950, height: 50 }, { width: 1000, height: 800 }, 'bottom-start').x).toBe(42);
    // Without room on either side it goes no higher than what is not free there.
    expect(ui.placePopover(anchor, { width: 200, height: 150 }, { width: 1000, height: 200, top: 36 }, 'bottom-start').y).toBe(44);
  });
});

describe('layers', () => {
  it('Esc closes only the top layer and reaches no document listener', async () => {
    const outer = vi.fn(); const inner = vi.fn(); const doc = vi.fn();
    document.addEventListener('keydown', doc);
    const m = await mount(h(ui.Dialog, { open: true, onClose: outer, title: 'A' }, h(ui.ConfirmDialog, { open: true, title: 'B', message: 'm', confirmLabel: 'OK', onConfirm: () => {}, onCancel: inner })));
    await press(document.activeElement!, 'Escape');
    expect([outer.mock.calls.length, inner.mock.calls.length, doc.mock.calls.length]).toEqual([0, 1, 0]);
    document.removeEventListener('keydown', doc);
    await m.unmount();
  });
  it('a passive popover leaves Esc to the field the user types in, and closes on it otherwise', async () => {
    const onClose = vi.fn(); const typed = vi.fn(); const dialogClose = vi.fn();
    const tree = (dialog: boolean) => h('div', null,
      h('input', { 'data-testid': 'typing', onKeyDown: (e: any) => { if (e.key === 'Escape') typed(); } }),
      h(ui.Popover, { open: true, anchor: document.body.getBoundingClientRect(), onClose, passive: true, ariaLabel: 'Nowość' }, h('button', { 'data-testid': 'inside' }, 'a')),
      dialog ? h(ui.Dialog, { open: true, onClose: dialogClose, title: 'X' }, h('button', { 'data-testid': 'in-dialog' }, 'b')) : null);
    const m = await mount(tree(false));
    await press(document.querySelector('[data-testid="typing"]')!, 'Escape');
    expect([typed.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 0]);
    await press(document.querySelector('[data-testid="inside"]')!, 'Escape');
    await press(document.body, 'Escape');
    expect(onClose).toHaveBeenCalledTimes(2);
    await m.unmount();
    const both = await mount(tree(true));
    await press(document.querySelector('[data-testid="in-dialog"]')!, 'Escape');
    expect([dialogClose.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 2]);
    await both.unmount();
  });
  it('a search field with text keeps Esc inside a dialog', async () => {
    const onClose = vi.fn(); const onChange = vi.fn();
    const m = await mount(h(ui.Dialog, { open: true, onClose, title: 'S', testId: 'dialog-search' }, h(ui.SearchField, { value: 'abc', onChange })));
    await press(document.querySelector('[data-testid="dialog-search"] input')!, 'Escape');
    expect(onChange).toHaveBeenLastCalledWith('');
    expect(onClose).not.toHaveBeenCalled();
    await m.unmount();
  });
  it('gives focus back to the opener when the dialog closes', async () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const dialog = (open: boolean) => h(ui.Dialog, { open, onClose: () => {}, title: 'F' }, h('button', null, 'x'));
    const m = await mount(dialog(true));
    expect(document.activeElement).not.toBe(opener);
    await m.rerender(dialog(false));
    expect(document.activeElement).toBe(opener);
    await m.unmount();
    opener.remove();
  });
  it('gives focus back to the opener when the dialog had an autoFocus control', async () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const dialog = (open: boolean) => h(ui.Dialog, { open, onClose: () => {}, title: 'F' }, h('input', { 'aria-label': 'n', autoFocus: true }));
    const m = await mount(dialog(true));
    expect(document.activeElement?.tagName).toBe('INPUT');
    await m.rerender(dialog(false));
    expect(document.activeElement).toBe(opener);
    await m.unmount();
    opener.remove();
  });
  it('a press on the scrim with a popover open inside the dialog closes only the popover', async () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    const dialogClose = vi.fn(); const popoverClose = vi.fn();
    const Harness = () => {
      const [pop, setPop] = useState(true);
      return h(ui.Dialog, { open: true, onClose: dialogClose, title: 'D', testId: 'dialog-pop' }, h('button', null, 'x'),
        h(ui.Popover, { open: pop, anchor, onClose: () => { popoverClose(); setPop(false); }, testId: 'pop' }, h('span', null, 'in')));
    };
    const m = await mount(h(Harness));
    // Rendered inside the dialog panel: above it, and inside the aria-modal element.
    expect(document.querySelector('[data-testid="dialog-pop"] [data-testid="pop"]')).not.toBeNull();
    const scrim = document.querySelector('[data-testid="dialog-pop"]')!.parentElement!;
    expect(scrim.className).toBe('ui-dialog-scrim');
    await pressOn(scrim);
    expect([popoverClose.mock.calls.length, dialogClose.mock.calls.length]).toEqual([1, 0]);
    expect(document.querySelector('[data-testid="pop"]')).toBeNull();
    await pressOn(scrim);
    expect([popoverClose.mock.calls.length, dialogClose.mock.calls.length]).toEqual([1, 1]);
    await m.unmount();
    anchor.remove();
  });
  it('a select list opened inside a dialog renders inside the dialog panel', async () => {
    // jsdom has no layout: the list scrolls its active option into view.
    const scroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = () => {};
    const m = await mount(h(ui.Dialog, { open: true, onClose: () => {}, title: 'S', testId: 'dialog-select' },
      h(ui.Select, { value: 'a', onChange: () => {}, 'aria-label': 'pick' }, h('option', { value: 'a' }, 'A'), h('option', { value: 'b' }, 'B'))));
    await act(async () => { (document.querySelector('[data-testid="select-trigger"]') as HTMLButtonElement).click(); });
    expect(document.querySelector('[data-testid="dialog-select"] [data-testid="select-popup"]')).not.toBeNull();
    await m.unmount();
    Element.prototype.scrollIntoView = scroll;
  });
  it('a popover closes on a press outside it, not inside or on its anchor', async () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    const onClose = vi.fn();
    const m = await mount(h(ui.Popover, { open: true, anchor, onClose, testId: 'pop' }, h('span', null, 'in')));
    const down = async (el: Element) => { await act(async () => { el.dispatchEvent(new (globalThis.PointerEvent ?? MouseEvent)('pointerdown', { bubbles: true })); }); };
    await down(document.querySelector('[data-testid="pop"] span')!);
    await down(anchor);
    expect(onClose).not.toHaveBeenCalled();
    await down(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
    await m.unmount();
    anchor.remove();
  });
});
