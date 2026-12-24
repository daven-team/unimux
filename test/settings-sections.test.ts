// @vitest-environment jsdom
// The Settings sections on the design system (1.3.0, plan 02 DS-6.7): ui primitives in place of the 1.2.8 controls, the same
// ids, labels and saved values. Mounted over the real store and a stub of the bridge.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, blur, mount, press, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { xterm: () => null, holdFits: () => () => undefined, focus: () => undefined } }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn(), installErrorReporting: vi.fn() }));

// Computed paths keep tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let react: any; let store: any; let row: any;
let view: Mounted | null = null;

beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({
    platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), features: async () => ({}),
    chat: { trustedFolders: async () => [] },
  } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  Object.defineProperty(navigator, 'languages', { value: ['pl'], configurable: true });
  Element.prototype.scrollIntoView = () => {};
  react = await import('react');
  store = await load('store');
  row = await load('components/SettingRow');
}, 60_000);

const settings = () => store.getS().settings;
const set = (patch: Record<string, unknown>) => act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'pl', ...patch } })));
const el = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const click = (target: Element) => act(async () => (target as HTMLElement).click());
async function show(path: string, name: string, section: string): Promise<HTMLElement> {
  const Section = (await load(path))[name];
  view = await mount(react.createElement(row.SettingsSectionContext.Provider, { value: section }, react.createElement(Section)));
  return view.container;
}
const old = (box: Element) => box.querySelectorAll('.btn, .setting-switch, .muted, .input, .select, input[type=checkbox], input[type=number]').length;

beforeEach(() => set({}));
afterEach(async () => { await view?.unmount(); view = null; });

describe('Settings > Wygląd', () => {
  it('saves the cell gap, the density and the font size and marks its rows', async () => {
    await set({ appearance: undefined, fontSize: 13 });
    const box = await show('settings/sections/AppearanceSection', 'default', 'appearance');
    expect([...box.querySelectorAll('[data-settings-row]')].map((r) => r.getAttribute('data-settings-row'))).toEqual(['appearance.cellGap', 'appearance.density', 'appearance.fontSize']);
    const gap = el<HTMLInputElement>('#settings-cell-gap');
    expect(gap.value).toBe('10');
    await press(gap, 'ArrowUp');
    expect(settings().appearance).toEqual({ cellGap: 12 });
    await typeInto(gap, '40');
    await blur(gap);
    expect(settings().appearance).toEqual({ cellGap: 16 });
    await press(gap, 'ArrowUp');
    expect(settings().appearance).toEqual({ cellGap: 16 });
    await click([...box.querySelectorAll('[role=radio]')].find((r) => r.textContent === 'Zwarta')!);
    expect(settings().appearance).toEqual({ cellGap: 16, density: 'compact' });
    await press(el('#settings-font-size'), 'ArrowDown');
    expect(settings().fontSize).toBe(12);
    expect(await axeViolations(box)).toEqual([]);
  });
});

describe('Settings sections on the primitives', () => {
  it('Ogólne: the switch and its label toggle, a trusted host goes away by its own button', async () => {
    await set({ confirmCloseWorking: true, trustedLinkHosts: ['a.example', 'b.example'] });
    const box = await show('settings/sections/GeneralSection', 'GeneralSection', 'general');
    const control = el('#settings-confirm-close');
    expect([control.getAttribute('role'), control.getAttribute('aria-checked')]).toEqual(['switch', 'true']);
    await click(control);
    expect(settings().confirmCloseWorking).toBe(false);
    await click(box.querySelector('label[for="settings-confirm-close"]')!);
    expect(settings().confirmCloseWorking).toBe(true);
    await click(box.querySelector('[aria-label="Usuń a.example"]')!);
    expect(settings().trustedLinkHosts).toEqual(['b.example']);
    const openDataFolder = vi.fn();
    (window as any).mc.openDataFolder = openDataFolder;
    await click(el('[data-testid="settings-data-folder"]'));
    expect(openDataFolder).toHaveBeenCalledOnce();
    expect(old(box)).toBe(0);
    expect(await axeViolations(box)).toEqual([]);
  });

  it('Powiadomienia: the event rows, the master switch and the quiet hours', async () => {
    const alerts = settings().alerts;
    await set({ alerts: { ...alerts, enabled: true, quietHours: { ...alerts.quietHours, enabled: true, start: '22:00', end: '07:00' } } });
    const box = await show('components/AlertsSettings', 'AlertsSettings', 'alerts');
    expect(box.querySelectorAll('[data-testid^="alert-event-row-"] [role=switch]')).toHaveLength(3);
    expect(box.querySelectorAll('[data-testid="alert-test"].ui-button')).toHaveLength(3);
    await typeInto(el<HTMLInputElement>('#settings-quiet-start'), '21:30');
    expect(settings().alerts.quietHours.start).toBe('21:30');
    await click(el('#settings-alert-notify-done'));
    expect(settings().alerts.events.done.notify).toBe(!alerts.events.done.notify);
    await click(el('#settings-alerts-enabled'));
    expect(settings().alerts.enabled).toBe(false);
    expect(box.querySelector('fieldset')!.disabled).toBe(true);
    expect(old(box)).toBe(0);
    expect(await axeViolations(box)).toEqual([]);
  });

  it('Agenci: a profile keeps its name, start options and arguments; the coordinator limit is a clamped number', async () => {
    await act(async () => store.update((s: any) => ({ ...s, profiles: [{ id: 'p', name: 'Mój', cli: 'claude', args: '', color: '#22c55e' }] })));
    const profile = () => store.getS().profiles[0];
    const box = await show('settings/sections/AgentsSection', 'AgentsSection', 'agents');
    await typeInto(el<HTMLInputElement>('#settings-profile-name-p'), 'Nowy');
    expect(profile().name).toBe('Nowy');
    const flag = box.querySelector('[role=switch][aria-label^="--"]')!;
    await click(flag);
    expect(profile().args).toContain(flag.getAttribute('aria-label'));
    await click(flag.closest('label')!.querySelector('code')!);
    expect(profile().args).not.toContain(flag.getAttribute('aria-label'));
    await typeInto(el<HTMLInputElement>('#settings-profile-args-p'), '--model opus');
    expect(profile().args).toBe('--model opus');
    const max = el<HTMLInputElement>('#settings-delegation-max');
    await typeInto(max, '99');
    await blur(max);
    expect(settings().delegation.maxAgents).toBe(20);
    expect(old(box)).toBe(0);
    expect(await axeViolations(box)).toEqual([]);
  });

  it('the colour picker opens on the colour in use, picks one and gives the keyboard back', async () => {
    const { ColorPicker } = await load('components/ColorPicker');
    const picked: string[] = [];
    view = await mount(react.createElement(ColorPicker, { value: '#22c55e', label: 'Kolor', onChange: (c: string) => picked.push(c), onClear: () => picked.push('') }));
    const swatch = view.container.querySelector<HTMLElement>('.color-swatch')!;
    const palette = () => document.querySelector('[data-testid="color-picker"]');
    swatch.focus();
    await click(swatch);
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('#22c55e'));
    expect(document.activeElement?.getAttribute('aria-pressed')).toBe('true');
    expect(await axeViolations(palette()!)).toEqual([]);
    await typeInto(palette()!.querySelector('input')!, '#ABCDEF');
    await typeInto(palette()!.querySelector('input')!, '#abc');
    expect(picked).toEqual(['#abcdef']);
    await press(document.activeElement!, 'Escape');
    expect(palette()).toBeNull();
    expect(document.activeElement).toBe(swatch);
    await click(swatch);
    await click(palette()!.querySelector('[aria-label="#3b82f6"]')!);
    expect(picked).toEqual(['#abcdef', '#3b82f6']);
    expect(palette()).toBeNull();
  });

  it('Skróty: search, disable and the recorder', async () => {
    await set({ shortcuts: undefined });
    const box = await show('settings/sections/ShortcutsSection', 'ShortcutsSection', 'shortcuts');
    expect(old(box)).toBe(0);
    expect(await axeViolations(box)).toEqual([]);
    const all = box.querySelectorAll('[data-shortcut]').length;
    await typeInto(box.querySelector<HTMLInputElement>('[role=searchbox]')!, 'palet');
    const rows = [...box.querySelectorAll<HTMLElement>('[data-shortcut]')];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(all);
    const palette = () => box.querySelector<HTMLElement>('[data-settings-row="shortcuts.palette.open"]')!;
    expect([...palette().querySelectorAll('kbd')].length).toBeGreaterThan(1);
    await click(palette().querySelector('[aria-label^="Wyłącz"]')!);
    expect(settings().shortcuts).toEqual({ 'palette.open': null });
    expect(palette().textContent).toContain('Wyłączony');
    await click(palette().querySelector('[aria-label^="Domyślny"]')!);
    await click(palette().querySelector('[aria-label^="Zmień"]')!);
    expect(document.activeElement?.className).toBe('shortcut-recorder');
    await press(document.activeElement!, 'F7', { code: 'F7' });
    expect(palette().textContent).toContain('F7');
    expect(palette().textContent).toContain('Własny');
  });

  it('Skróty: the mode switch says who has its default key instead of a restore that does nothing', async () => {
    const key = 'Ctrl+Shift+A';
    const taken = 'Ten skrót jest już używany przez:';
    await set({ shortcuts: { 'grid.new': key, 'mode.toggle': null } });
    const box = await show('settings/sections/ShortcutsSection', 'ShortcutsSection', 'shortcuts');
    const mode = () => box.querySelector<HTMLElement>('[data-shortcut="mode.toggle"]')!;
    const restore = () => mode().querySelector<HTMLButtonElement>('[aria-label^="Domyślny"]')!;
    expect(mode().textContent).toContain(`${taken} Nowa siatka lub szablon`);
    expect([...mode().querySelectorAll('.shortcut-note kbd')].map((k) => k.textContent)).toEqual(['Ctrl', 'Shift', 'A']);
    expect(restore().disabled).toBe(true);
    expect(await axeViolations(mode())).toEqual([]);
    await set({ shortcuts: { 'modal.save': key, 'git.commit': key } });
    expect(mode().textContent).toMatch(/używany przez: [^,]+, [^,]+/);
    expect(restore().disabled).toBe(true);
    // A key of its own does not help: the restore would drop F7 and give nothing back.
    await set({ shortcuts: { 'grid.new': key, 'mode.toggle': 'F7' } });
    expect([...mode().querySelectorAll('.shortcut-keys kbd')].map((k) => k.textContent)).toEqual(['F7']);
    expect(mode().textContent).toContain(`${taken} Nowa siatka lub szablon`);
    expect(restore().disabled).toBe(true);
    await set({ shortcuts: { 'mode.toggle': 'F7' } });
    expect(mode().textContent).not.toContain(taken);
    expect(restore().disabled).toBe(false);
    await set({ shortcuts: { 'mode.toggle': null } });
    expect(mode().textContent).not.toContain(taken);
    await click(restore());
    expect(settings().shortcuts ?? {}).toEqual({});
    expect(mode().textContent).not.toContain('Brak skrótu');
    expect(box.querySelector('[role=status]')!.textContent).toContain('Przywrócono domyślny skrót');
  });
});
