// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, useState } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, blur, mount, press, typeInto } from './helpers/dom';
import { loadInOrder } from './helpers/load';

// A non-literal path keeps the renderer's .tsx out of the node typecheck project (as in ui-basics.test.ts).
const base = '../src/renderer/src/ui/';
let ui: any; let h: any;
beforeAll(async () => { vi.stubGlobal('mc', { platform: 'win32' }); ui = Object.assign({}, ...await loadInOrder((file) => import(/* @vite-ignore */ `${base}${file}`), ['index', 'DetailForm', 'ExampleList'])); h = (await import('react')).createElement; });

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

describe('DetailForm', () => {
  /** A form whose field under "Więcej" is wrong after a save. */
  const form = (onSave: () => void, props: object = {}) => {
    function Demo() {
      const [timeout, setTimeoutValue] = useState('x');
      const [isTried, setTried] = useState(false);
      const error = isTried && !/^\d+$/.test(timeout) ? 'Podaj liczbę' : null;
      return h(ui.DetailForm, { 'aria-label': 'Połączenie', submitLabel: 'Połącz', secondary: h(ui.Button, null, 'Testuj'), onSubmit: () => { setTried(true); onSave(); }, ...props },
        h(ui.FormGroup, { title: 'Logowanie' }, h(ui.Field, { label: 'Użytkownik' }, h(ui.Input, { value: 'ada', onChange: () => undefined }))),
        h(ui.FormMore, { invalid: !!error }, h(ui.Field, { label: 'Limit czasu', error }, h(ui.Input, { value: timeout, onChange: setTimeoutValue }))));
    }
    return h(Demo);
  };
  const submit = async (container: HTMLElement) => { await act(async () => { container.querySelector<HTMLElement>('button[type="submit"]')!.click(); }); };

  it('opens "Więcej" for an error inside and puts the focus there, once', async () => {
    const onSave = vi.fn();
    const { container } = await mount(form(onSave));
    const more = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Więcej')!;
    expect([more.getAttribute('aria-expanded'), container.querySelectorAll('input').length, container.querySelectorAll('.ui-button--primary').length]).toEqual(['false', 1, 1]);
    expect(await axeViolations(container)).toEqual([]);
    await submit(container);
    const wrong = container.querySelectorAll('input')[1];
    expect([onSave.mock.calls.length, more.getAttribute('aria-expanded'), document.activeElement === wrong]).toEqual([1, 'true', true]);
    // It cannot be folded over what is wrong: a press leads there. Typing elsewhere keeps the focus.
    const user = container.querySelector('input')!;
    user.focus();
    await act(async () => { more.click(); });
    expect([more.getAttribute('aria-expanded'), document.activeElement === wrong]).toEqual(['true', true]);
    user.focus();
    await typeInto(wrong, 'y');
    expect(document.activeElement).toBe(user);
    await typeInto(wrong, '30');
    expect(more.getAttribute('aria-expanded')).toBe('true');
    await act(async () => { more.click(); });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(await axeViolations(container)).toEqual([]);
  });
  /** Host is wrong after a press, Port never; `redraw` draws the form again for a reason of its own. */
  const hostForm = () => {
    let redraw = () => undefined as void;
    function Demo() {
      const [, setCount] = useState(0);
      const [isTried, setTried] = useState(false);
      redraw = () => setCount((n) => n + 1);
      return h(ui.DetailForm, { 'aria-label': 'Host', submitLabel: 'Zapisz', onSubmit: () => setTried(true) },
        h(ui.Field, { label: 'Host', error: isTried ? 'Podaj adres' : null }, h(ui.Input, { value: '', onChange: () => undefined })),
        h(ui.Field, { label: 'Port' }, h(ui.Input, { value: '22', onChange: () => undefined })));
    }
    return { node: h(Demo), redraw: () => act(async () => redraw()) };
  };
  it('a second press with the same error leads to the field again, and a later change of the form does not', async () => {
    const { node, redraw } = hostForm();
    const { container } = await mount(node);
    const [host, port] = [...container.querySelectorAll('input')];
    for (let i = 0; i < 3; i++) {
      container.querySelector<HTMLElement>('button[type="submit"]')!.focus();
      await submit(container);
      expect(document.activeElement, `press ${i + 1}`).toBe(host);
    }
    port.focus();
    await redraw();
    expect(document.activeElement).toBe(port);
  });
  it('finds a wrong Select, the first of what is wrong, and shows the words under it', async () => {
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function () { seen.push(this.textContent!); };
    try {
      const fields = (error: string | null) => h(ui.DetailForm, { 'aria-label': 'Host', submitLabel: 'Zapisz', onSubmit: () => undefined },
        h(ui.Field, { label: 'Klucz', error }, h(ui.Select, { value: '', onChange: () => undefined }, h('option', { value: '' }, 'Brak'))),
        h(ui.Field, { label: 'Port', error }, h(ui.Input, { value: '', onChange: () => undefined })));
      const { container, rerender } = await mount(fields(null));
      const select = container.querySelector('[data-testid="select-trigger"]')!;
      expect(select.hasAttribute('aria-invalid')).toBe(false);
      await rerender(fields('Wybierz klucz'));
      await submit(container);
      expect([select.getAttribute('aria-invalid'), document.activeElement === select, seen]).toEqual(['true', true, ['KluczBrakWybierz klucz']]);
      expect(await axeViolations(container)).toEqual([]);
    } finally { delete (Element.prototype as any).scrollIntoView; }
  });
  it('keeps the focus on its button while it works, and looks for what is wrong when that ends', async () => {
    const onSubmit = vi.fn();
    let end = (_error: string | null) => undefined as void;
    function Demo() {
      const [{ busy, error }, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
      end = (next) => setState({ busy: false, error: next });
      return h(ui.DetailForm, { 'aria-label': 'Host', submitLabel: 'Zapisz', busy, onSubmit: () => { onSubmit(); setState({ busy: true, error }); } },
        h(ui.Field, { label: 'Host', error }, h(ui.Input, { value: '', onChange: () => undefined })), h(ui.Field, { label: 'Port' }, h(ui.Input, { value: '', onChange: () => undefined })));
    }
    const { container } = await mount(h(Demo));
    const finish = (error: string | null) => act(async () => end(error));
    const button = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const [host, port] = [...container.querySelectorAll('input')];
    const work = async () => { button.focus(); await submit(container); };
    await work();
    expect([button.disabled, button.getAttribute('aria-disabled'), button.getAttribute('aria-busy'), document.activeElement === button]).toEqual([false, 'true', 'true', true]);
    await submit(container);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await finish(null);
    expect([button.hasAttribute('aria-disabled'), document.activeElement === button]).toEqual([false, true]);
    await work();
    await finish('Nie ma takiego hosta');
    expect(document.activeElement).toBe(host);
    // The user went on meanwhile.
    await work();
    port.focus();
    await finish('Nie ma takiego hosta');
    expect(document.activeElement).toBe(port);
  });
  it('opens "Więcej" when a value inside differs, also one that is read later; the user may fold it', async () => {
    const more = (changed: boolean) => h(ui.FormMore, { changed }, h('i'));
    const { container, rerender } = await mount(more(false));
    expect(container.querySelector('i')).toBeNull();
    await rerender(more(true));
    expect(container.querySelector('i')).not.toBeNull();
    await act(async () => { container.querySelector('button')!.click(); });
    expect(container.querySelector('i')).toBeNull();
  });
  it('takes no second press while it works', async () => {
    const onSave = vi.fn();
    const { container } = await mount(form(onSave, { busy: true }));
    await act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe('ExampleList', () => {
  it('knows the beginning of a message from a whole one', () => {
    expect(['Napisz test do:', 'Napisz test do: \n', 'Streść {{plik}}'].map(ui.isUnfinishedExample)).toEqual([true, true, true]);
    expect(['Sprawdź moje zmiany', 'Zapisz notatkę: co zostało do zrobienia', 'Użyj { }'].map(ui.isUnfinishedExample)).toEqual([false, false, false]);
  });
  it('a click sends once, Shift and the right button fill the field, a beginning is never sent', async () => {
    const onSend = vi.fn(); const onFill = vi.fn();
    const { container } = await mount(h(ui.ExampleList, { ariaLabel: 'Przykłady', examples: ['Sprawdź moje zmiany', 'Napisz test do:'], onSend, onFill, hints: { send: 'Wysyła od razu', fill: 'Trafia do pola' } }));
    const [whole, start] = [...container.querySelectorAll('button')];
    const click = (el: Element, init: MouseEventInit = {}, type = 'click') => { const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init }); el.dispatchEvent(e); return e; };
    click(whole, { detail: 1 });
    click(whole, { detail: 2 });
    expect([onSend.mock.calls, onFill.mock.calls]).toEqual([[['Sprawdź moje zmiany']], []]);
    click(whole, { shiftKey: true });
    expect(click(whole, {}, 'contextmenu').defaultPrevented).toBe(true);
    click(start);
    expect([onSend.mock.calls.length, onFill.mock.calls.flat()]).toEqual([1, ['Sprawdź moje zmiany', 'Sprawdź moje zmiany', 'Napisz test do:']]);
    const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    whole.dispatchEvent(held);
    expect(held.defaultPrevented).toBe(true);
    expect([whole, start].map((b) => b.querySelector('svg')!.getAttribute('data-icon'))).toEqual(['send', 'edit']);
    // What the icon says is said to a screen reader too, beside the sentence, which stays the name.
    expect([whole, start].map((b) => document.getElementById(b.getAttribute('aria-describedby')!)!.textContent)).toEqual(['Wysyła od razu', 'Trafia do pola']);
    expect([whole, start].map((b) => b.textContent)).toEqual(['Sprawdź moje zmiany', 'Napisz test do:']);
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
    for (const file of ['components/ssh/NewKey', 'catalog/AgentEditor', 'settings/sections/ChatSection']) {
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
