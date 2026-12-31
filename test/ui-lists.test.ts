// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press } from './helpers/dom';
import { loadInOrder } from './helpers/load';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const uiBase = '../src/renderer/src/ui/';
let ui: any; let h: any;
beforeAll(async () => { vi.stubGlobal('mc', { platform: 'win32' }); ui = Object.assign({}, ...await loadInOrder((file) => import(/* @vite-ignore */ `${uiBase}${file}`), ['index', 'TreeRow', 'Facts', 'RowCard'])); h = (await import('react')).createElement; });

describe('lists', () => {
  it('TreeRow says its level, whether it is open and chosen; the chevron and the actions keep their clicks', async () => {
    const [choose, toggle, act, rename] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
    const { container } = await mount(h('div', { role: 'tree', 'aria-label': 'Bazy danych' },
      h(ui.TreeRow, { name: 'atlas', depth: 0, open: true, onToggle: toggle, onClick: choose, onDoubleClick: rename, tabIndex: 0, actions: h(ui.IconButton, { icon: 'edit', label: 'Edytuj', onClick: act }) }),
      h(ui.TreeRow, { name: 'products', remark: 'tabela', depth: 1, selected: true, onClick: choose, style: { top: 26 } })));
    const [atlas, products] = [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    const aria = (el: Element) => ['aria-level', 'aria-expanded', 'aria-selected'].map((name) => el.getAttribute(name));
    expect([aria(atlas), aria(products)]).toEqual([['1', 'true', 'false'], ['2', null, 'true']]);
    expect([products.style.top, parseInt(products.style.paddingLeft) > parseInt(atlas.style.paddingLeft)]).toEqual(['26px', true]);
    atlas.querySelector<HTMLElement>('.ui-tree-row__chevron')!.click();
    atlas.querySelector('button')!.click();
    expect([toggle.mock.calls.length, act.mock.calls.length, choose.mock.calls.length]).toEqual([1, 1, 0]);
    // Folded and unfolded quickly: no double click of the row, which renames in some trees.
    const twice = (el: Element) => el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    twice(atlas.querySelector('.ui-tree-row__chevron')!);
    expect(rename).not.toHaveBeenCalled();
    twice(atlas.querySelector('.ui-tree-row__name')!);
    expect(rename).toHaveBeenCalledTimes(1);
    // A row with nothing inside has no chevron to press: its place is part of the row.
    products.querySelector<HTMLElement>('.ui-tree-row__chevron')!.click();
    expect(choose).toHaveBeenCalledTimes(1);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('TreeRow in a flat list has no place for a chevron and takes the role of its list', async () => {
    const { container } = await mount(h('div', { role: 'listbox', 'aria-label': 'Hosty' }, h(ui.TreeRow, { role: 'option', name: 'web-1', second: 'alice@10.0.0.4' })));
    const row = container.querySelector('[role="option"]')!;
    expect([row.querySelector('.ui-tree-row__chevron'), row.getAttribute('aria-level'), row.textContent]).toEqual([null, null, 'web-1alice@10.0.0.4']);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('rows, heads and feet are as high as the numbers virtual lists compute with', async () => {
    const css = (name: string) => readFileSync(`src/renderer/src/ui/${name}.css`, 'utf8');
    expect(css('TreeRow')).toContain('height: var(--row-h);');
    expect(css('TreeRow')).toMatch(/--two \{[^}]*height: var\(--row-h-2\)/);
    expect(css('WorkHead')).toContain('var(--head-h)');
    expect(css('FootBar')).toContain('min-height: var(--foot-h)');
    const { ROW_H, ROW_H_2, HEAD_H, FOOT_H } = await import(/* @vite-ignore */ `${uiBase}../theme/tokens`);
    expect([ROW_H, ROW_H_2, HEAD_H, FOOT_H]).toEqual([26, 48, 36, 28]);
  });
  it('rows of a list that is too long keep their height, and the line over a row gives way to its focus', () => {
    const css = (name: string) => readFileSync(`src/renderer/src/ui/${name}.css`, 'utf8');
    expect(css('Panel')).toMatch(/\.ui-panel-list > \.ui-item \{ flex: none; \}/);
    expect(css('Card')).toMatch(/\.ui-item:is\(:focus-visible, [^{]*\{ --row-line: transparent; \}/);
  });
  it('Facts pairs names with values and leaves out what is not known', async () => {
    const { container, rerender } = await mount(h(ui.Facts, { items: [{ label: 'Koszt', value: '0,42 $' }, { label: 'Gałąź', value: null }, { label: 'Zadania', value: 0 }] }));
    expect([...container.querySelectorAll('dt, dd')].map((el) => el.textContent)).toEqual(['Koszt', '0,42 $', 'Zadania', '0']);
    expect(await axeViolations(container)).toEqual([]);
    await rerender(h(ui.Facts, { items: [{ label: 'Gałąź', value: '' }] }));
    expect(container.querySelector('dl')).toBeNull();
  });
  it('Item: the whole row clicks, actions do not', async () => {
    const onClick = vi.fn(); const act = vi.fn();
    const { container } = await mount(h(ui.PanelList, { ariaLabel: 'Projekty', role: 'listbox' },
      h(ui.Item, { title: 'Atlas', description: 'D:/atlas', selected: true, onClick, actions: h(ui.IconButton, { icon: 'close', label: 'Zamknij', onClick: act }) })));
    const row = container.querySelector('[role="option"]') as HTMLElement;
    expect(row.getAttribute('aria-selected')).toBe('true');
    (row.querySelector('.ui-item-description') as HTMLElement).click();
    (container.querySelector('button[aria-label="Zamknij"]') as HTMLButtonElement).click();
    await press(row, 'Enter');
    expect([onClick.mock.calls.length, act.mock.calls.length]).toEqual([2, 1]);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('a value stands grey at the end of its row, gives way before the name and is said whole in a tooltip while it is cut', async () => {
    const open = vi.fn();
    const { container } = await mount(h(ui.RowCard, { label: 'Praca' },
      h(ui.ItemButton, { density: 'row', title: 'Model', value: 'Opus 5.6, kontekst 1M', onClick: open }),
      h(ui.ItemButton, { density: 'row', title: 'Umiejętności', value: 0 }),
      h(ui.Item, { density: 'row', title: 'Folder', value: 'unimux' })));
    const values = [...container.querySelectorAll<HTMLElement>('.ui-item-value')];
    expect(values.map((el) => el.textContent)).toEqual(['Opus 5.6, kontekst 1M', '0', 'unimux']);
    // The one that shows a fact opens nothing: no arrow, no place in the order of Tab.
    expect([...container.querySelectorAll<HTMLElement>('.ui-item')].map((el) => [!!el.querySelector('.ui-item-arrow'), el.tabIndex])).toEqual([[true, 0], [true, 0], [false, -1]]);
    const css = readFileSync('src/renderer/src/ui/Item.css', 'utf8');
    const [, shrinks] = /\.ui-item-value \{ flex: 0 (\d+) auto; min-width: 2em;/.exec(css)!;
    expect(Number(shrinks)).toBeGreaterThan(1000);
    // jsdom has no layout: the text is wider than its box.
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue({ width: 140 } as DOMRect);
    vi.spyOn(values[0], 'getBoundingClientRect').mockReturnValue({ width: 60 } as DOMRect);
    await act(async () => { values[0].dispatchEvent(new MouseEvent('pointerover', { bubbles: true })); });
    expect(values[0].title).toBe('Opus 5.6, kontekst 1M');
    values[0].click();
    expect(open).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
    expect(await axeViolations(container)).toEqual([]);
  });
  it('RowCard names its group by a heading; one without a name is only a card', async () => {
    const row = h(ui.ItemButton, { density: 'row', title: 'Głos' });
    const { container, rerender } = await mount(h(ui.RowCard, { label: 'Na co dzień', count: 4, as: 'h4', testId: 'daily' }, row));
    const group = container.querySelector('[data-testid="daily"]')!;
    expect(group.getAttribute('role')).toBe('group');
    const name = document.getElementById(group.getAttribute('aria-labelledby')!)!;
    expect([name.tagName, name.textContent, group.querySelectorAll('.ui-card').length]).toEqual(['H4', 'Na co dzień4', 1]);
    await rerender(h(ui.RowCard, { testId: 'daily' }, row));
    expect([container.querySelector('[role="group"], h3, h4'), container.querySelectorAll('.ui-card .ui-item--row').length]).toEqual([null, 1]);
  });
  it('a card of density card is pressed as a whole, and its button does its own', async () => {
    const [show, add] = [vi.fn(), vi.fn()];
    const { container } = await mount(h(ui.PanelList, { ariaLabel: 'Kod' }, h(ui.Item, { density: 'card', title: 'Tropiciel błędów', description: 'Znajduje przyczynę błędu i ją naprawia',
      media: h(ui.ItemGlyph, { icon: 'search' }), onClick: show, keepsActions: true, actions: h(ui.Button, { size: 'sm', onClick: add }, 'Dodaj') })));
    const card = container.querySelector<HTMLElement>('.ui-item--card')!;
    expect(card.querySelector('.ui-item-media .ui-item-glyph svg')).not.toBeNull();
    card.querySelector('button')!.click();
    await press(card, 'Enter');
    expect([show.mock.calls.length, add.mock.calls.length]).toEqual([1, 1]);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('Item swapsMeta: the actions stay in the row beside the meta, and only the style puts one in the place of the other', async () => {
    const act = vi.fn();
    const { container } = await mount(h(ui.PanelList, { ariaLabel: 'Notatki' },
      h(ui.Item, { title: 'Plan', meta: '2 min', swapsMeta: true, onClick: vi.fn(), actions: h(ui.IconButton, { icon: 'pin', label: 'Przypnij', onClick: act }) })));
    // At the end of the title: the line under it has the whole row.
    expect(container.querySelector('.ui-item--swaps .ui-item-head > .ui-item-meta')!.textContent).toBe('2 min');
    // Never display: none, or Tab from the row would lose the focus, and out of the flow, or the row would grow under the pointer.
    const css = readFileSync('src/renderer/src/ui/Item.css', 'utf8');
    expect(css).not.toMatch(/ui-item--swaps[^{]*\{[^}]*display: (none|var)/);
    expect(css).toMatch(/\.ui-item--swaps > \.ui-item-actions \{ position: absolute/);
    (container.querySelector('button[aria-label="Przypnij"]') as HTMLButtonElement).click();
    expect(act).toHaveBeenCalledOnce();
    expect(await axeViolations(container)).toEqual([]);
  });
  it('a listbox keeps one tab stop that follows the arrows; list rows carry aria-current and keep their actions', async () => {
    const onClick = vi.fn(); const act = vi.fn();
    const box = await mount(h(ui.PanelList, { ariaLabel: 'Projekty', role: 'listbox' },
      h(ui.Item, { title: 'A', onClick }), h(ui.Item, { title: 'B', selected: true, onClick, actions: h(ui.IconButton, { icon: 'close', label: 'Zamknij' }) }), h(ui.Item, { title: 'C', onClick })));
    const opts = [...box.container.querySelectorAll('[role="option"]')] as HTMLElement[];
    expect(opts.map((o) => o.tabIndex)).toEqual([-1, 0, -1]);
    expect((box.container.querySelector('button[aria-label="Zamknij"]') as HTMLButtonElement).tabIndex).toBe(-1);
    opts[1].focus();
    await press(opts[1], 'ArrowDown');
    expect([document.activeElement, opts.map((o) => o.tabIndex)]).toEqual([opts[2], [-1, -1, 0]]);
    await press(opts[2], 'Home');
    expect(document.activeElement).toBe(opts[0]);
    await box.unmount();
    const list = await mount(h(ui.PanelList, { ariaLabel: 'Lista' },
      h(ui.Item, { title: 'A', selected: true, onClick, actions: h(ui.IconButton, { icon: 'close', label: 'Zamknij', onClick: act }) })));
    const item = list.container.querySelector('[role="listitem"]') as HTMLElement;
    expect([item.getAttribute('aria-current'), item.tabIndex]).toEqual(['true', 0]);
    const button = list.container.querySelector('button[aria-label="Zamknij"]') as HTMLButtonElement;
    await press(button, 'Enter');
    expect([onClick.mock.calls.length, button.tabIndex]).toEqual([0, 0]);
    expect(await axeViolations(list.container)).toEqual([]);
  });
  it('the chosen tab scrolls into a narrow row, also when the row gets narrower or the tabs wider', async () => {
    let resized = () => undefined as void;
    const observed: Element[] = [];
    vi.stubGlobal('ResizeObserver', class { constructor(f: () => void) { resized = f; } observe(el: Element) { observed.push(el); } disconnect() { observed.length = 0; } });
    let [tabWidth, rowWidth] = [100, 150];
    // jsdom has no layout: three tabs of 100 px in a row of 150 px.
    const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const isTab = this.getAttribute('role') === 'tab';
      const left = isTab ? [...this.parentElement!.children].indexOf(this) * tabWidth - this.parentElement!.scrollLeft : 0;
      return { left, right: left + (isTab ? tabWidth : rowWidth) } as DOMRect;
    });
    try {
      const row = (value: string) => h(ui.WindowTabs, { value, onChange: () => undefined, ariaLabel: 'Widok', tabs: ['a', 'b', 'c'].map((id) => ({ id, label: id })) });
      const { container, rerender } = await mount(row('a'));
      const list = container.querySelector('[role="tablist"]')!;
      expect(list.scrollLeft).toBe(0);
      await rerender(row('b'));
      expect(list.scrollLeft).toBe(50);
      await rerender(row('c'));
      expect(list.scrollLeft).toBe(150);
      await rerender(row('a'));
      expect(list.scrollLeft).toBe(0);
      [rowWidth, list.scrollLeft] = [300, 0];
      await rerender(row('b'));
      expect(list.scrollLeft).toBe(0);
      expect(observed).toEqual([list, ...list.children]);
      rowWidth = 150;
      resized();
      expect(list.scrollLeft).toBe(50);
      tabWidth = 120;
      resized();
      expect(list.scrollLeft).toBe(90);
      // Another render leaves a row that the user scrolled where it is.
      list.scrollLeft = 0;
      await rerender(row('b'));
      expect(list.scrollLeft).toBe(0);
    } finally { box.mockRestore(); vi.stubGlobal('ResizeObserver', undefined); }
  });
  it('WindowTabs move with arrows', async () => {
    const onChange = vi.fn();
    const { container } = await mount(h(ui.WindowTabs, { value: 'a', onChange, ariaLabel: 'Widok', tabs: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B', badge: '3' }] }));
    await press(container.querySelector('[role="tab"][aria-selected="true"]')!, 'ArrowRight');
    expect(onChange).toHaveBeenLastCalledWith('b');
    expect(await axeViolations(container)).toEqual([]);
  });
});
