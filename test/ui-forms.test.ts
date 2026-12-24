// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, blur, mount, press, typeInto } from './helpers/dom';

// A non-literal path keeps the renderer's .tsx out of the node typecheck project (as in ui-basics.test.ts).
const base = '../src/renderer/src/ui/';
let ui: any; let h: any;
beforeAll(async () => { vi.stubGlobal('mc', { platform: 'win32' }); ui = await import(/* @vite-ignore */ `${base}index`); h = (await import('react')).createElement; });

describe('form controls', () => {
  it('Field ties label, hint and error to its control', async () => {
    const { container } = await mount(h(ui.Field, { label: 'Nazwa', hint: 'Krótka', error: 'Wymagane', htmlFor: 'n' }, h(ui.Input, { id: 'n', value: '', onChange: () => {}, invalid: true })));
    const input = container.querySelector('input')!;
    expect(container.querySelector('label')!.getAttribute('for')).toBe('n');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')!.split(' ').length).toBe(2);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('SearchField clears on Esc and on the clear button', async () => {
    const onChange = vi.fn();
    const { container } = await mount(h(ui.SearchField, { value: 'abc', onChange }));
    await press(container.querySelector('input')!, 'Escape');
    expect(onChange).toHaveBeenLastCalledWith('');
    (container.querySelector('button[aria-label="Wyczyść"]') as HTMLButtonElement).click();
    expect(onChange).toHaveBeenCalledTimes(2);
  });
  it('NumberField clamps and steps', async () => {
    const onChange = vi.fn();
    const { container } = await mount(h(ui.NumberField, { value: 10, onChange, min: 6, max: 16, step: 2, unit: 'px' }));
    const input = container.querySelector('input')!;
    await press(input, 'ArrowUp');
    expect(onChange).toHaveBeenLastCalledWith(12);
    await typeInto(input, '99');
    await blur(input);
    expect(onChange).toHaveBeenLastCalledWith(16);
    expect(container.textContent).toContain('px');
  });
  it('Switch and Checkbox report their state', async () => {
    const onChange = vi.fn();
    const sw = (await mount(h(ui.Switch, { checked: false, onChange, label: 'Włącz' }))).container.querySelector('[role="switch"]')!;
    expect(sw.getAttribute('aria-checked')).toBe('false');
    await press(sw, ' ');
    expect(onChange).toHaveBeenLastCalledWith(true);
    const cb = (await mount(h(ui.Checkbox, { checked: 'mixed', onChange, label: 'Wszystkie' }))).container.querySelector('[aria-checked]')!;
    expect(cb.getAttribute('aria-checked')).toBe('mixed');
  });
  it('SegmentedControl moves with arrows and keeps one tab stop', async () => {
    const onChange = vi.fn();
    const { container } = await mount(h(ui.SegmentedControl, { value: 'cli', onChange, ariaLabel: 'Tryb', options: [{ value: 'agent', label: 'Agent' }, { value: 'cli', label: 'CLI' }] }));
    const radios = [...container.querySelectorAll('[role="radio"]')];
    expect(radios.map((r) => r.getAttribute('tabindex'))).toEqual(['-1', '0']);
    await press(radios[1], 'ArrowLeft');
    expect(onChange).toHaveBeenLastCalledWith('agent');
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('form control details', () => {
  it('Field gives an id to a control that has none', async () => {
    const { container } = await mount(h(ui.Field, { label: 'Nazwa' }, h(ui.Input, { value: '', onChange: () => {} })));
    const input = container.querySelector('input')!;
    expect(input.id).not.toBe('');
    expect(container.querySelector('label')!.getAttribute('for')).toBe(input.id);
    expect(input.hasAttribute('aria-describedby')).toBe(false);
  });
  it('SearchField lets Esc through when empty and names its button in the document language', async () => {
    const outer = vi.fn();
    const { container } = await mount(h('div', { onKeyDown: (e: any) => outer(e.key) }, h(ui.SearchField, { value: '', onChange: () => {} })));
    await press(container.querySelector('input')!, 'Escape');
    expect(outer).toHaveBeenCalledWith('Escape');
    document.documentElement.lang = 'en';
    try {
      const filled = await mount(h(ui.SearchField, { value: 'x', onChange: () => {} }));
      expect(filled.container.querySelector('button')!.getAttribute('aria-label')).toBe('Clear');
    } finally { document.documentElement.lang = ''; }
  });
  it('NumberField rounds to the step from min and keeps a bad text from changing the value', async () => {
    const { clampToStep, parseNumber } = await import(/* @vite-ignore */ `${base}NumberField`);
    expect([clampToStep(7, 6, 16, 2), clampToStep(15.9, 0, 15, 2), clampToStep(0.25, 0, 1, 0.1), clampToStep(-3, 6, 16)]).toEqual([8, 14, 0.3, 6]);
    expect([parseNumber('1,5'), parseNumber(''), parseNumber('abc')]).toEqual([1.5, null, null]);
    const onChange = vi.fn();
    const { container } = await mount(h(ui.NumberField, { value: 10, onChange, min: 6, max: 16 }));
    const input = container.querySelector('input')!;
    await typeInto(input, 'abc');
    await press(input, 'Enter');
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe('10');
  });
  it('Textarea autoGrow stops at maxRows', async () => {
    const { autoGrowHeight } = await import(/* @vite-ignore */ `${base}Textarea`);
    expect(autoGrowHeight(20, 20, 14, 2, 8)).toEqual({ height: 54, overflow: false });
    expect(autoGrowHeight(100, 20, 14, 2, 8)).toEqual({ height: 114, overflow: false });
    expect(autoGrowHeight(400, 20, 14, 2, 8)).toEqual({ height: 174, overflow: true });
  });
  it('Textarea autoGrow measures again when its width changes', async () => {
    let resized = () => {};
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resized = cb; } observe() {} disconnect() {} });
    let width = 600;
    const own = (name: string, get: () => number) => Object.defineProperty(HTMLTextAreaElement.prototype, name, { configurable: true, get });
    own('offsetWidth', () => width);
    // Three lines when it is narrow.
    own('scrollHeight', () => (width > 300 ? 20 : 60));
    try {
      const { container, unmount } = await mount(h(ui.Textarea, { value: 'long', onChange: () => {}, autoGrow: true, rows: 1 }));
      const el = container.querySelector('textarea')!;
      el.style.lineHeight = '20px';
      const change = async (to: number) => { width = to; resized(); await new Promise((done) => requestAnimationFrame(done)); return parseFloat(el.style.height); };
      const wide = await change(601);
      expect(await change(200)).toBeGreaterThan(wide);
      // Hidden: it keeps its height.
      expect(await change(0)).toBeGreaterThan(wide);
      expect(await change(600)).toBe(wide);
      await unmount();
    } finally {
      for (const name of ['offsetWidth', 'scrollHeight']) delete (HTMLTextAreaElement.prototype as any)[name];
      vi.unstubAllGlobals();
      vi.stubGlobal('mc', { platform: 'win32' });
    }
  });
  it('Textarea autoGrow scrolls when the room for it gets smaller with the same text', async () => {
    let resized = () => undefined as void;
    vi.stubGlobal('ResizeObserver', class { constructor(f: () => void) { resized = f; } observe() {} disconnect() {} });
    let room = 1000;
    const box = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return Math.min(room, parseFloat(this.style.height) || 0); });
    const text = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(120);
    try {
      const { container, unmount } = await mount(h(ui.Textarea, { value: 'text', onChange: () => {}, autoGrow: true, maxRows: 20, style: { lineHeight: '20px' } }));
      const field = container.querySelector('textarea')!;
      expect(field.style.overflowY).toBe('hidden');
      room = 80;
      resized();
      expect(field.style.overflowY).toBe('auto');
      room = 1000;
      resized();
      expect(field.style.overflowY).toBe('hidden');
      await unmount();
    } finally { box.mockRestore(); text.mockRestore(); vi.stubGlobal('ResizeObserver', undefined); }
  });
  it('SegmentedControl wraps and jumps with Home and End', async () => {
    const { segmentTarget } = await import(/* @vite-ignore */ `${base}SegmentedControl`);
    expect([segmentTarget('ArrowLeft', 0, 3), segmentTarget('ArrowRight', 2, 3), segmentTarget('Home', 2, 3), segmentTarget('End', 0, 3), segmentTarget('a', 0, 3)]).toEqual([2, 0, 0, 2, null]);
  });
  it('SegmentedControl with `wrap` puts options that do not fit on another line, and the forms with long labels use it', async () => {
    const options = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }];
    const { container } = await mount(h('div', null, h(ui.SegmentedControl, { value: 'a', onChange: () => {}, ariaLabel: 'Tryb', wrap: true, options }), h(ui.SegmentedControl, { value: 'a', onChange: () => {}, ariaLabel: 'Tryb 2', options })));
    expect([...container.querySelectorAll('[role=radiogroup]')].map((el) => el.classList.contains('ui-segmented--wrap'))).toEqual([true, false]);
    // jsdom has no layout: the rule itself.
    const wrap = /\n\.ui-segmented--wrap \{([^}]*)\}/.exec(readFileSync('src/renderer/src/ui/SegmentedControl.css', 'utf8'))![1];
    for (const part of ['flex-wrap: wrap', 'max-width: 100%', 'height: auto']) expect(wrap).toContain(part);
    for (const file of ['components/ssh/NewKeyEditor', 'catalog/AgentEditor', 'settings/sections/AgentModeSection', 'routines/RoutineEditor']) {
      expect(readFileSync(`src/renderer/src/${file}.tsx`, 'utf8'), file).toMatch(/<SegmentedControl\s+(?:[^>]*\s)?wrap\s/);
    }
  });
  it('SegmentedControl turned off takes no press and no key', async () => {
    const onChange = vi.fn();
    const { container } = await mount(h(ui.SegmentedControl, { value: 'a', onChange, ariaLabel: 'Tryb', disabled: true, options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }));
    const radios = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect([container.querySelector('[role="radiogroup"]')!.getAttribute('aria-disabled'), ...radios.map((r) => r.disabled)]).toEqual(['true', true, true]);
    radios[1].click();
    await press(radios[0], 'ArrowRight');
    expect(onChange).not.toHaveBeenCalled();
    expect(await axeViolations(container)).toEqual([]);
  });
  it('Select keeps its trigger test id and takes the Field label', async () => {
    const { container } = await mount(h(ui.Field, { label: 'Powłoka', hint: 'Dla nowych terminali' }, h(ui.Select, { value: 'b', onChange: () => {} }, h('option', { value: 'a' }, 'A'), h('option', { value: 'b' }, 'B'))));
    const trigger = container.querySelector('[data-testid="select-trigger"]')!;
    expect(container.querySelector('label')!.getAttribute('for')).toBe(trigger.id);
    expect([trigger.textContent, trigger.getAttribute('aria-describedby')?.split(' ').length]).toEqual(['B', 1]);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('Checkbox toggles from mixed to checked and passes axe', async () => {
    const onChange = vi.fn();
    const { container } = await mount(h(ui.Checkbox, { checked: 'mixed', onChange, label: 'Wszystkie' }));
    (container.querySelector('[role="checkbox"]') as HTMLButtonElement).click();
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(await axeViolations(container)).toEqual([]);
  });
});

it('a hint longer than the field ends with an ellipsis, also in the bare input of a box', () => {
  const css = readFileSync('src/renderer/src/ui/Input.css', 'utf8');
  expect(/\n\.ui-input__native \{([^}]*)\}/.exec(css)![1]).toContain('text-overflow: ellipsis');
});
