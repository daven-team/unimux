// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const uiBase = '../src/renderer/src/ui/';
let ui: any; let h: any;
beforeAll(async () => { vi.stubGlobal('mc', { platform: 'win32' }); ui = await import(/* @vite-ignore */ `${uiBase}index`); h = (await import('react')).createElement; });
afterEach(() => vi.useRealTimers());
const toasts = () => [...document.querySelectorAll('[data-testid="toast"]')];

describe('toasts', () => {
  it('dismisses after the duration and runs the action', async () => {
    vi.useFakeTimers();
    await mount(h(ui.ToastHost));
    const onClick = vi.fn();
    ui.toast({ tone: 'neutral', text: 'Zapisano', action: { label: 'Cofnij', onClick } });
    await vi.advanceTimersByTimeAsync(0);
    expect(toasts().length).toBe(1);
    (toasts()[0].querySelector('button') as HTMLButtonElement).click();
    expect(onClick).toHaveBeenCalledOnce();
    ui.toast({ tone: 'danger', text: 'Błąd' });
    await vi.advanceTimersByTimeAsync(5999);
    expect(toasts().length).toBe(1);
    expect(toasts()[0].getAttribute('role')).toBe('alert');
    await vi.advanceTimersByTimeAsync(1);
    expect(toasts().length).toBe(0);
  });
  it('shows its tone as an icon, a neutral one only its text', async () => {
    const icon = async (tone: string) => {
      const { container, unmount } = await mount(h(ui.ToastView, { row: { tone, text: 'Zapisano', count: 1 } }));
      const name = container.querySelector('.ui-toast__icon svg')?.getAttribute('data-icon');
      await unmount();
      return name;
    };
    expect([await icon('danger'), await icon('warning'), await icon('ok'), await icon('accent'), await icon('neutral')]).toEqual(['danger', 'warning', 'ok', 'info', undefined]);
  });
  it('a flood keeps at most three toasts and folds repeats', async () => {
    vi.useFakeTimers();
    await mount(h(ui.ToastHost));
    for (let i = 0; i < 10; i++) ui.toast({ tone: 'danger', text: 'Ten sam błąd' });
    for (const t of ['a', 'b', 'c']) ui.toast({ tone: 'neutral', text: t });
    await vi.advanceTimersByTimeAsync(0);
    expect(toasts().map((t) => t.textContent)).toEqual(['a', 'b', 'c']);
    ui.toast({ tone: 'neutral', text: 'c' });
    await vi.advanceTimersByTimeAsync(0);
    expect(toasts().at(-1)!.textContent).toContain('×2');
  });
  it('a long text has the whole of it as the title and stays while it is read', async () => {
    vi.useFakeTimers();
    ui.clearToasts();
    await mount(h(ui.ToastHost));
    const long = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
    ui.toast({ tone: 'danger', text: long });
    ui.toast({ tone: 'neutral', text: 'short' });
    await vi.advanceTimersByTimeAsync(0);
    expect(toasts().map((t) => t.querySelector('.ui-toast__text')!.getAttribute('title'))).toEqual([long, null]);
    const over = (type: string) => toasts()[0].dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: document.body }));
    over('pointerover');
    await vi.advanceTimersByTimeAsync(60000);
    expect(toasts().length).toBe(1);
    over('pointerout');
    await vi.advanceTimersByTimeAsync(5999);
    expect(toasts().length).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(toasts().length).toBe(0);
  });
  it('an action made before the language was loaded is named in the language that is shown', async () => {
    const name = () => toasts()[0]?.querySelector('button')?.textContent;
    ui.clearToasts();
    const { unmount } = await mount(h(ui.ToastHost));
    ui.toast({ tone: 'warning', text: 'Damaged', sticky: true, action: { label: (tr: any) => tr('Otwórz folder danych'), onClick: () => undefined } });
    await vi.waitFor(() => expect(name()).toBe('Otwórz folder danych'));
    try {
      document.documentElement.lang = 'de';
      await vi.waitFor(() => expect(name()).toBe('Datenordner öffnen'));
    } finally {
      document.documentElement.lang = '';
      ui.clearToasts();
      await unmount();
    }
  });
  it('a sticky toast stays after its action until it is closed', async () => {
    vi.useFakeTimers();
    const { container } = await mount(h(ui.ToastHost));
    const onClick = vi.fn();
    ui.toast({ tone: 'warning', text: 'Uszkodzony plik', sticky: true, action: { label: 'Otwórz', onClick } });
    for (const t of ['a', 'b', 'c']) ui.toast({ tone: 'neutral', text: t });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(toasts().length).toBe(1);
    const [action, close] = [...toasts()[0].querySelectorAll('button')] as HTMLButtonElement[];
    action.click();
    expect(onClick).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(0);
    expect(toasts().length).toBe(1);
    expect(close.getAttribute('aria-label')).toBe('Zamknij');
    close.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(container.textContent).toBe('');
  });
  it('on macOS translates only Mod and Alt, so a real Ctrl from shortcutText() stays Ctrl', () => {
    expect(ui.kbdParts('Ctrl+K', 'darwin')).toEqual(['Ctrl', 'K']);
    expect(ui.kbdParts('Mod+K', 'darwin')).toEqual(['Cmd', 'K']);
    expect(ui.kbdParts('Mod+Alt+P', 'darwin')).toEqual(['Cmd', 'Option', 'P']);
    expect(ui.kbdParts('Ctrl+Tab', 'darwin')).toEqual(['Ctrl', 'Tab']);
    expect(ui.kbdParts('Cmd+Shift+E', 'darwin')).toEqual(['Cmd', 'Shift', 'E']);
  });
});

describe('feedback primitives', () => {
  it('Callout, EmptyState, Skeleton and Kbd render accessibly', async () => {
    const { container } = await mount(h('div', null,
      h(ui.Callout, { tone: 'danger', title: 'Uwaga', onDismiss: () => {} }, 'tekst'),
      h(ui.EmptyState, { icon: 'library', title: 'Pusto', description: 'Nic tu nie ma' }),
      h(ui.Skeleton, { lines: 3 }),
      h(ui.Kbd, { combo: 'Mod+Shift+A' })));
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.querySelector('[aria-busy="true"]')!.textContent).toContain('Wczytywanie');
    expect(container.querySelectorAll('kbd').length).toBe(3);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('splits key caps on + and keeps a + key, and still exports the moved spinners', () => {
    expect(ui.kbdParts('Mod+Shift+A')).toEqual(['Ctrl', 'Shift', 'A']);
    expect(ui.kbdParts('Ctrl++')).toEqual(['Ctrl', '+']);
    expect(ui.kbdParts('Shift + klik')).toEqual(['Shift', 'klik']);
    expect(ui.kbdParts('Mod+K', 'win32')).toEqual(['Ctrl', 'K']);
    expect([typeof ui.useHoldBusy, typeof ui.RefreshIcon, typeof ui.BusyRing, typeof ui.Spinner]).toEqual(['function', 'function', 'function', 'function']);
  });
  it('on macOS translates only Mod and Alt, so a real Ctrl from shortcutText() stays Ctrl', () => {
    expect(ui.kbdParts('Ctrl+K', 'darwin')).toEqual(['Ctrl', 'K']);
    expect(ui.kbdParts('Mod+K', 'darwin')).toEqual(['Cmd', 'K']);
    expect(ui.kbdParts('Mod+Alt+P', 'darwin')).toEqual(['Cmd', 'Option', 'P']);
    expect(ui.kbdParts('Ctrl+Tab', 'darwin')).toEqual(['Ctrl', 'Tab']);
    expect(ui.kbdParts('Cmd+Shift+E', 'darwin')).toEqual(['Cmd', 'Shift', 'E']);
  });
});
