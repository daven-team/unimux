// @vitest-environment jsdom
// The parts of the set that ended hand-made copies: segments with the roles of tabs, window tabs, a box for code, the names
// of groups, suggestions under a field, radios, a slider and swatches.
import { act } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const uiBase = '../src/renderer/src/ui/';
let ui: any; let h: any;
beforeAll(async () => { vi.stubGlobal('mc', { platform: 'win32' }); ui = await import(/* @vite-ignore */ `${uiBase}index`); h = (await import('react')).createElement; });
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });

describe('SegmentedControl as tabs', () => {
  it('has the roles of tabs, a badge with each and the same keys', async () => {
    const onChange = vi.fn();
    const { container } = await mount(h(ui.SegmentedControl, { tabs: true, ariaLabel: 'Czaty', value: 'all', onChange, options: [{ value: 'all', label: 'Wszystkie' }, { value: 'unread', label: 'Nieprzeczytane', badge: 3, testId: 'unread' }] }));
    const list = container.querySelector('[role="tablist"]')!;
    const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabs.map((t) => [t.getAttribute('aria-selected'), t.hasAttribute('aria-checked'), t.tabIndex])).toEqual([['true', false, 0], ['false', false, -1]]);
    expect(tabs[1].querySelector('.ui-badge')!.textContent).toBe('3');
    await press(tabs[0], 'ArrowRight');
    expect(onChange).toHaveBeenLastCalledWith('unread');
    expect(document.activeElement).toBe(tabs[1]);
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('CodeBox', () => {
  it('is reached by the keys when it is named, and says that it was copied', async () => {
    const onCopy = vi.fn();
    const { container } = await mount(h(ui.CodeBox, { label: 'Polecenie', onCopy, testId: 'code' }, 'npm test'));
    const text = container.querySelector<HTMLElement>('[data-testid="code"] pre')!;
    expect([text.textContent, text.tabIndex, text.getAttribute('aria-label')]).toEqual(['npm test', 0, 'Polecenie']);
    const button = container.querySelector('button')!;
    expect(button.getAttribute('aria-label')).toBe('Kopiuj');
    await click(button);
    expect([onCopy.mock.calls.length, button.getAttribute('aria-label'), container.querySelector('[role="status"]')!.textContent]).toEqual([1, 'Skopiowano', 'Skopiowano']);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('without a name and without copying it is only text', async () => {
    const { container } = await mount(h(ui.CodeBox, null, 'ls'));
    expect([container.querySelector('button'), container.querySelector('pre')!.hasAttribute('tabindex')]).toEqual([null, false]);
  });
});

describe('SectionLabel', () => {
  it('is a heading only where it is asked to be one, with a count beside it', async () => {
    const { container } = await mount(h('div', null, h(ui.SectionLabel, { count: 4 }, 'Hosty'), h(ui.SectionLabel, { as: 'h3', id: 'keys' }, 'Klucze')));
    expect([container.querySelector('.ui-section-label')!.textContent, container.querySelectorAll('h3').length, container.querySelector('#keys')!.textContent]).toEqual(['Hosty4', 1, 'Klucze']);
  });
});

describe('Suggest', () => {
  const items = [{ id: 'a', label: 'main' }, { id: 'b', label: 'develop', note: '2 dni', group: 'Zdalne' }, { id: 'c', label: 'release', disabled: true }];
  it('is a list the field owns: a press picks and never takes the focus', async () => {
    const [onPick, onActive] = [vi.fn(), vi.fn()];
    const { container } = await mount(h('div', null, h('input', { 'aria-label': 'Gałąź' }), h(ui.Suggest, { id: 'list', ariaLabel: 'Gałęzie', items, active: 1, chosen: 'a', onPick, onActive })));
    const input = container.querySelector('input')!;
    input.focus();
    const options = [...container.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((o) => [o.id, o.getAttribute('aria-selected'), o.classList.contains('is-focused')])).toEqual([['list-0', 'true', false], ['list-1', 'false', true], ['list-2', 'false', false]]);
    expect(container.querySelector('[role="group"]')!.getAttribute('aria-label')).toBe('Zdalne');
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    options[1].dispatchEvent(down);
    expect([down.defaultPrevented, document.activeElement]).toEqual([true, input]);
    await click(options[1]);
    await click(options[2]);
    expect(onPick.mock.calls).toEqual([[1]]);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('without a set item says the row in use as the selected one', async () => {
    const { container } = await mount(h(ui.Suggest, { id: 'list', ariaLabel: 'Foldery', items, active: 1, onPick: vi.fn() }));
    expect([...container.querySelectorAll('[role="option"]')].map((o) => o.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
  });
  it('without items there is no list', async () => {
    const { container } = await mount(h(ui.Suggest, { id: 'none', ariaLabel: 'Nic', items: [], active: 0, onPick: vi.fn() }));
    expect(container.innerHTML).toBe('');
  });
});

describe('Radio, Slider and Swatches', () => {
  it('Radio is the native one with its label and a line under it', async () => {
    const onChange = vi.fn();
    const { container } = await mount(h('div', { role: 'radiogroup', 'aria-label': 'Sposób' },
      h(ui.Radio, { name: 'way', checked: true, onChange, label: 'Automatycznie' }),
      h(ui.Radio, { name: 'way', checked: false, onChange, label: 'Ręcznie', description: 'Pokaże polecenie' })));
    const radios = [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((r) => [r.checked, r.name])).toEqual([[true, 'way'], [false, 'way']]);
    await click(container.querySelectorAll('.ui-radio__label')[1]);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('Slider fills its track up to the value and says it in words', async () => {
    const { container } = await mount(h(ui.Slider, { 'aria-label': 'Głośność', min: 50, max: 100, value: 75, shown: '75%', onChange: vi.fn() }));
    const input = container.querySelector<HTMLInputElement>('input[type="range"]')!;
    expect([input.style.getPropertyValue('--fill'), input.getAttribute('aria-valuetext'), container.querySelector('[aria-hidden="true"]')!.textContent]).toEqual(['0.5', '75%', '75%']);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('Swatches mark the colour in use, however it is written', async () => {
    const onPick = vi.fn();
    const { container } = await mount(h(ui.Swatches, { ariaLabel: 'Kolor', colors: ['#aa0000', '#00bb00'], value: '#AA0000', onPick }));
    const dots = [...container.querySelectorAll('button')];
    expect(dots.map((d) => [d.getAttribute('aria-label'), d.getAttribute('aria-pressed')])).toEqual([['Kolor #aa0000', 'true'], ['Kolor #00bb00', 'false']]);
    await click(dots[1]);
    expect(onPick).toHaveBeenCalledWith('#00bb00');
    expect(await axeViolations(container)).toEqual([]);
  });
  it('Swatches offer no colour where it can be taken off', async () => {
    const onClear = vi.fn();
    const { container } = await mount(h(ui.Swatches, { ariaLabel: 'Kolor', colors: ['#aa0000'], onPick: vi.fn(), onClear }));
    const none = [...container.querySelectorAll('button')][1];
    expect([none.getAttribute('aria-label'), none.getAttribute('aria-pressed')]).toEqual(['Bez koloru', 'true']);
    await click(none);
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});

describe('the rows of Item', () => {
  it('are one line unless they are asked to be two or a setting', async () => {
    const { container } = await mount(h(ui.PanelList, { ariaLabel: 'Wiersze' }, h(ui.Item, { title: 'a' }), h(ui.Item, { title: 'b', density: 'two' }), h(ui.Item, { title: 'c', density: 'setting' })));
    expect([...container.querySelectorAll('.ui-item')].map((el) => [...el.classList].filter((name) => name.startsWith('ui-item--') || name === 'ui-row'))).toEqual([['ui-row', 'ui-item--line'], ['ui-row', 'ui-item--two'], ['ui-row', 'ui-item--setting']]);
  });
});
