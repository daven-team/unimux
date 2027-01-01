// @vitest-environment jsdom
// The Settings sections on the design system (1.3.0, plan 02 DS-6.7): ui primitives in place of the 1.2.8 controls, the same
// ids, labels and saved values. Mounted over the real store and a stub of the bridge.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeAppearance } from '../src/shared/appearance';
import { axeViolations, blur, mount, press, typeInto, type Mounted } from './helpers/dom';

const { setFontSize, previewSound } = vi.hoisted(() => ({ setFontSize: vi.fn(), previewSound: vi.fn(async () => true) }));
vi.mock('../src/renderer/src/alerts', () => ({ previewSound, previewVolume: vi.fn(async () => undefined) }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { setFontSize, xterm: () => null, holdFits: () => () => undefined, focus: () => undefined } }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn(), installErrorReporting: vi.fn() }));

// Computed paths keep tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let react: any; let store: any; let row: any; let toastRows: any; let clearToasts: any;
let view: Mounted | null = null;

beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({
    platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), features: async () => ({}), desk: { isQuickKeyTaken: async () => false }, control: { status: async () => 'ready' },
    chat: { trustedFolders: async () => ['C:/a', 'C:/b'] }, ssh: { storageStatus: async () => ({ vaultFile: 'v', vaultReadOnly: false, knownHostsFile: 'k', knownHostsReadOnly: false }) }, dashboard: { scripts: async () => [] },
  } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  Object.defineProperty(navigator, 'languages', { value: ['pl'], configurable: true });
  Element.prototype.scrollIntoView = () => {};
  react = await import('react');
  store = await load('store');
  row = await load('components/SettingRow');
  ({ toastRows, clearToasts } = await load('ui/Toast'));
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

beforeEach(() => { clearToasts(); return set({}); });
afterEach(async () => { await view?.unmount(); view = null; });

describe('Settings sections on the primitives', () => {
  const rows = (box: HTMLElement) => [...box.querySelectorAll('[data-settings-row]')].map((r) => r.getAttribute('data-settings-row')!.split('.')[1]);

  it('Wygląd: the theme, the density, the size of the text and what moves', async () => {
    await set({ appearance: { cellGap: 12 }, fontSize: 13 });
    const box = await show('settings/sections/AppearanceSection', 'default', 'appearance');
    expect(rows(box)).toEqual(['theme', 'density', 'fontSize', 'startAnimation', 'movingFaces']);
    const radio = (text: string) => [...box.querySelectorAll('[role=radio]')].find((r) => r.textContent === text)!;
    expect(radio('Systemowy').getAttribute('aria-checked')).toBe('true');
    await click(radio('Zwarta'));
    // The gap an earlier version had set stays.
    expect(settings().appearance).toEqual({ cellGap: 12, density: 'compact' });
    await click(radio('Jasny'));
    expect(settings().appearance).toEqual({ cellGap: 12, density: 'compact', theme: 'light' });
    await click(radio('Ciemny'));
    expect([settings().appearance.theme, radio('Ciemny').getAttribute('aria-checked')]).toEqual(['dark', 'true']);
    await click(radio('Systemowy'));
    expect(settings().appearance.theme).toBe('system');
    const moves = [...box.querySelectorAll('[role=switch]')];
    expect(moves.map((one) => one.getAttribute('aria-checked'))).toEqual(['true', 'true']);
    await click(moves[1]);
    expect(normalizeAppearance(settings().appearance)).toEqual({ cellGap: 12, density: 'compact', theme: 'system', movingFaces: false });
    await click(moves[1]);
    expect(normalizeAppearance(settings().appearance)).toEqual({ cellGap: 12, density: 'compact', theme: 'system' });
    await press(el('#settings-font-size'), 'ArrowDown');
    expect(settings().fontSize).toBe(12);
    expect(await axeViolations(box)).toEqual([]);
  });

  it('Wygląd: says that the system holds the motion back, and keeps the choice of the user', async () => {
    const hints = (box: HTMLElement) => ['startAnimation', 'movingFaces'].map((id) => box.querySelector(`[data-settings-row="appearance.${id}"]`)!.textContent!.includes('System ogranicza animacje'));
    expect(hints(await show('settings/sections/AppearanceSection', 'default', 'appearance'))).toEqual([false, false]);
    await view!.unmount();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener: () => undefined, removeEventListener: () => undefined }));
    const box = await show('settings/sections/AppearanceSection', 'default', 'appearance');
    vi.stubGlobal('matchMedia', undefined);
    expect(hints(box)).toEqual([true, true]);
    expect([...box.querySelectorAll('[role=switch]')].map((one) => one.getAttribute('aria-checked'))).toEqual(['true', 'true']);
  });

  it('the open terminals follow the size of the text, but for those with a size of their own', async () => {
    const { followFontSize } = await load('terminals/fontSize');
    const cells = [{ id: 'a', profileId: 'claude', cwd: '' }, { id: 'b', profileId: 'claude', cwd: '', fontSize: 20 }];
    await act(async () => store.update((s: any) => ({ ...s, projects: [{ id: 'p', name: 'P', path: '', color: '', activeTabId: 't', tabs: [{ id: 't', name: 'T', layout: '1x1', cells }] }] })));
    followFontSize();
    await set({ fontSize: 17 });
    expect(setFontSize.mock.calls).toEqual([['a', 17]]);
    await act(async () => store.update((s: any) => ({ ...s, projects: [] })));
  });

  it('a setting that could not be saved has its old value again and is offered once more', async () => {
    await set({ fontSize: 14 });
    const { mc } = window as any;
    const save = mc.applyStateEdit;
    mc.applyStateEdit = () => Promise.reject(new Error('disk'));
    try { await set({ fontSize: 18 }); } finally { mc.applyStateEdit = save; }
    expect(settings().fontSize).toBe(14);
    const { text, action } = toastRows().at(-1);
    expect([text, action.label]).toEqual(['Nie udało się zapisać.', 'Ponów']);
    // What was changed meanwhile stays.
    await set({ scrollbackLines: 5000 });
    await act(async () => action.onClick());
    expect([settings().fontSize, settings().scrollbackLines]).toEqual([18, 5000]);
  });

  it('the retry of a refused change leaves the other fields of its group', async () => {
    const { mc } = window as any;
    const save = mc.applyStateEdit;
    mc.applyStateEdit = () => Promise.reject(new Error('disk'));
    try { await set({ alerts: { ...settings().alerts, volume: 0.2 } }); } finally { mc.applyStateEdit = save; }
    const enabled = !settings().alerts.enabled;
    await set({ alerts: { ...settings().alerts, enabled } });
    await act(async () => toastRows().at(-1).action.onClick());
    expect(settings().alerts).toMatchObject({ volume: 0.2, enabled });
  });

  it('two refused changes share one button, which makes both', async () => {
    const { mc } = window as any;
    const save = mc.applyStateEdit;
    await set({ fontSize: 14, scrollbackLines: 1000 });
    mc.applyStateEdit = () => Promise.reject(new Error('disk'));
    try { await set({ fontSize: 18 }); await set({ scrollbackLines: 5000 }); } finally { mc.applyStateEdit = save; }
    expect([settings().fontSize, settings().scrollbackLines]).toEqual([14, 1000]);
    expect(toastRows()).toHaveLength(1);
    await act(async () => toastRows()[0].action.onClick());
    expect([settings().fontSize, settings().scrollbackLines]).toEqual([18, 5000]);
    // A toast that is gone takes its changes with it.
    clearToasts();
    const { sayNotSaved } = await load('notSaved');
    const once = vi.fn();
    sayNotSaved((key: string) => key, once);
    await act(async () => toastRows()[0].action.onClick());
    expect(once).toHaveBeenCalledOnce();
    expect(settings().fontSize).toBe(18);
  });

  it('a state that is not on the disk is told once, tried again at once and told gone', async () => {
    const { followUnsavedState } = await load('notSaved');
    const { mc } = window as any;
    let tell!: (isUnsaved: boolean) => void;
    const on = mc.on;
    mc.on = (channel: string, cb: typeof tell) => { if (channel === 'state:unsaved') tell = cb; return () => undefined; };
    followUnsavedState((key: string) => key);
    mc.on = on;
    mc.flushState = vi.fn(async () => false);
    tell(false);
    expect(toastRows()).toEqual([]);
    tell(true); tell(true);
    expect(toastRows()).toMatchObject([{ text: 'Nie udało się zapisać.', sticky: true, count: 1 }]);
    await act(async () => toastRows()[0].action.onClick());
    expect(mc.flushState).toHaveBeenCalledOnce();
    expect(toastRows()).toHaveLength(1);
    // Put away by the user, it stays away until the state was saved.
    clearToasts();
    tell(true);
    expect(toastRows()).toEqual([]);
    tell(false); tell(true);
    expect(toastRows()).toHaveLength(1);
    tell(false);
    expect(toastRows()).toEqual([]);
  });

  it('Ogólne: the language and the version with its one button', async () => {
    const box = await show('settings/sections/GeneralSection', 'GeneralSection', 'general');
    expect(rows(box)).toEqual(['language', 'version']);
    expect([...box.querySelectorAll('[data-settings-row="general.version"] button')].map((b) => b.textContent)).toEqual(['Sprawdź aktualizacje']);
    expect(old(box)).toBe(0);
    expect(await axeViolations(box)).toEqual([]);
  });

  it('Powiadomienia: a row per event, a chosen sound is heard, the master switch and the quiet hours', async () => {
    const alerts = settings().alerts;
    await set({ alerts: { ...alerts, enabled: true, quietHours: { ...alerts.quietHours, enabled: true, start: '22:00', end: '07:00' } } });
    const box = await show('components/AlertsSettings', 'AlertsSettings', 'alerts');
    expect(rows(box)).toEqual(['alerts-enabled', 'sound-pack', 'alert-done', 'alert-attention', 'alert-error', 'alert-volume', 'quiet-enabled']);
    await click(el('#settings-alert-sound-done'));
    await click([...document.querySelectorAll('[role=option]')].find((o) => o.textContent === 'Sygnał systemu')!);
    expect(settings().alerts.events.done.sound).toEqual({ kind: 'system' });
    expect(previewSound.mock.calls).toEqual([['done']]);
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

  describe('Powiadomienia: a pack of sounds', () => {
    const HOME = 'C:\\Users\\ala';
    const PACKS = `${HOME}\\.config\\dding-dong\\packs`;
    /** The folders of the computer: the names in each, and the text of its manifest. */
    let disk: Record<string, { names: string[]; manifest?: string }>;
    const pickFolder = vi.fn<() => Promise<string | null>>();
    const events = { 'task.complete': { files: ['complete.wav'] }, 'input.required': { files: ['input.wav'] }, 'task.error': { files: ['error.wav'] } };
    const pack = (name: string) => ({ names: ['manifest.json', 'complete.wav', 'input.wav', 'error.wav'], manifest: JSON.stringify({ displayName: name, events }) });
    const file = (folder: string, name: string) => ({ kind: 'file', path: `${folder}\\${name}` });
    const soundsOf = () => ['done', 'attention', 'error'].map((event) => settings().alerts.events[event].sound);
    const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((done) => { setTimeout(done, 0); }); });
    const options = () => [...document.querySelectorAll('[role=option]')].map((o) => o.textContent);
    const choose = async (name: string) => {
      await click(el('#settings-sound-pack'));
      await click([...document.querySelectorAll('[role=option]')].find((o) => o.textContent === name)!);
      await settle();
    };
    const open = async () => { const box = await show('components/AlertsSettings', 'AlertsSettings', 'alerts'); await settle(); return box; };

    beforeEach(async () => {
      disk = { [PACKS]: { names: ['moja', 'pusty', 'plik.txt'] }, [`${PACKS}\\moja`]: pack('Moja'), [`${PACKS}\\pusty`]: { names: [] } };
      previewSound.mockClear().mockResolvedValue(true);
      pickFolder.mockReset();
      const { mc } = window as any;
      mc.pickFolder = pickFolder;
      mc.localFs = {
        roots: async () => ({ home: HOME, drives: ['C:\\'] }),
        list: async (path: string) => {
          const folder = path.replaceAll('/', '\\');
          if (!disk[folder]) return { ok: false, error: 'notFound' };
          return { ok: true, value: { path: folder, truncated: false, entries: disk[folder].names.map((name) => ({ name, path: `${folder}\\${name}`, kind: disk[`${folder}\\${name}`] ? 'dir' : 'file', size: 9 })) } };
        },
        readFile: async (path: string) => ({ kind: 'text', text: disk[path.replace(/\\manifest\.json$/, '')].manifest, size: 9, truncated: false }),
      };
      const { events: now } = settings().alerts;
      const off = Object.fromEntries(Object.entries(now).map(([id, event]: [string, any]) => [id, { ...event, sound: { kind: 'off' } }]));
      await set({ alerts: { ...settings().alerts, enabled: true, events: off } });
    });
    afterEach(() => { const { mc } = window as any; delete mc.localFs; delete mc.pickFolder; });

    it('offers those of dding-dong; one click sets the three sounds and plays one', async () => {
      const box = await open();
      const trigger = el('#settings-sound-pack');
      expect(trigger.textContent).toBe('Brak');
      await click(trigger);
      expect(options()).toEqual(['Brak', 'Moja', 'Wybierz folder...']);
      await click(trigger);
      await choose('Moja');
      const folder = `${PACKS}\\moja`;
      expect(soundsOf()).toEqual([file(folder, 'complete.wav'), file(folder, 'input.wav'), file(folder, 'error.wav')]);
      expect(previewSound.mock.calls).toEqual([['done']]);
      expect([trigger.textContent, el('#settings-alert-sound-done').textContent]).toEqual(['Moja', 'complete.wav']);
      expect(await axeViolations(box)).toEqual([]);
      // A sound of its own for one event: it is the pack no longer.
      await click(el('#settings-alert-sound-error'));
      await click([...document.querySelectorAll('[role=option]')].find((o) => o.textContent === 'Sygnał systemu')!);
      expect(trigger.textContent).toBe('Brak');
    });

    it('takes a folder from anywhere and still knows it the next time', async () => {
      disk['D:\\dźwięki'] = pack('Z dysku');
      pickFolder.mockResolvedValue('D:\\dźwięki');
      await open();
      await choose('Wybierz folder...');
      expect(soundsOf()[0]).toEqual(file('D:\\dźwięki', 'complete.wav'));
      expect(el('#settings-sound-pack').textContent).toBe('Z dysku');
      await view!.unmount();
      await open();
      expect(el('#settings-sound-pack').textContent).toBe('Z dysku');
    });

    it('says when a folder has no pack, and changes nothing then or when none was picked', async () => {
      await open();
      pickFolder.mockResolvedValueOnce(null).mockResolvedValueOnce(`${PACKS}\\pusty`);
      await choose('Wybierz folder...');
      expect(toastRows()).toEqual([]);
      await choose('Wybierz folder...');
      expect(toastRows().map((t: any) => t.text)).toEqual(['W tym folderze nie ma paczki dźwięków.']);
      expect(soundsOf()).toEqual([{ kind: 'off' }, { kind: 'off' }, { kind: 'off' }]);
      expect(previewSound).not.toHaveBeenCalled();
    });

    it('has the folder to pick on a computer without dding-dong', async () => {
      disk = {};
      await open();
      await click(el('#settings-sound-pack'));
      expect(options()).toEqual(['Brak', 'Wybierz folder...']);
    });
  });

  it('Polecenia w komórkach: a command keeps its name, start options and arguments', async () => {
    await act(async () => store.update((s: any) => ({ ...s, profiles: [{ id: 'p', name: 'Mój', cli: 'claude', args: '', color: '#22c55e' }] })));
    const profile = () => store.getS().profiles[0];
    const box = await show('settings/sections/ProfilesPage', 'ProfilesPage', 'advanced');
    await typeInto(el<HTMLInputElement>('#settings-profile-name-p'), 'Nowy');
    expect(profile().name).toBe('Nowy');
    const flag = box.querySelector('[role=switch][aria-label^="--"]')!;
    await click(flag);
    expect(profile().args).toContain(flag.getAttribute('aria-label'));
    await click(flag.closest('label')!.querySelector('code')!);
    expect(profile().args).not.toContain(flag.getAttribute('aria-label'));
    await typeInto(el<HTMLInputElement>('#settings-profile-args-p'), '--model opus');
    expect(profile().args).toBe('--model opus');
    expect(old(box)).toBe(0);
    expect(await axeViolations(box)).toEqual([]);
  });

  it('Zaufane strony: an address goes away by its own button', async () => {
    await set({ trustedLinkHosts: ['a.example', 'b.example'] });
    const box = await show('settings/sections/TrustedLinksPage', 'TrustedLinksPage', 'advanced');
    await click(box.querySelector('[aria-label="Usuń a.example"]')!);
    expect(settings().trustedLinkHosts).toEqual(['b.example']);
    await click(box.querySelector('[aria-label="Usuń b.example"]')!);
    expect(box.textContent).toBe('Brak zaufanych stron');
  });

  it('Zapytania SQL: what is no name of a function stays in the field and is named', async () => {
    await set({ agentSqlAskFunctions: [] });
    await show('settings/sections/SqlAskPage', 'SqlAskPage', 'advanced');
    const field = el<HTMLTextAreaElement>('#settings-agent-sql-ask');
    await typeInto(field, 'net.http_get\nnet.*');
    await blur(field);
    expect(settings().agentSqlAskFunctions).toEqual(['http_get']);
    expect([field.value, field.getAttribute('aria-invalid')]).toEqual(['net.http_get\nnet.*', 'true']);
    expect(document.body.textContent).toContain('To nie są nazwy funkcji: net.*');
    await typeInto(field, 'http_get wypłata');
    expect(field.getAttribute('aria-invalid')).not.toBe('true');
    await view!.unmount();
    view = null;
    expect(toastRows().at(-1).text).toBe('To nie są nazwy funkcji: wypłata');
  });

  it('Zapytania SQL: what is typed is saved when the field is left, and when the page is', async () => {
    await set({ agentSqlAskFunctions: ['audit_log'] });
    await show('settings/sections/SqlAskPage', 'SqlAskPage', 'advanced');
    const field = el<HTMLTextAreaElement>('#settings-agent-sql-ask');
    await typeInto(field, 'audit_log\nhttp_get');
    expect(settings().agentSqlAskFunctions).toEqual(['audit_log']);
    await blur(field);
    expect(settings().agentSqlAskFunctions).toEqual(['audit_log', 'http_get']);
    await typeInto(field, 'http_get');
    await view!.unmount();
    view = null;
    expect(settings().agentSqlAskFunctions).toEqual(['http_get']);
  });
});

describe('Settings > Zaawansowane', () => {
  const rowOf = (id: string) => el(`[data-settings-row="advanced.${id}"]`);
  const clean = { appearance: undefined, agentTools: true, agentToolsConfirm: true, confirmCloseWorking: true, stripScope: 'all', sshStatusBar: undefined, sshAutocomplete: undefined, trustedLinkHosts: undefined };
  const open = () => show('settings/sections/AdvancedSection', 'AdvancedSection', 'advanced');

  it('one card for a user who had changed nothing; the most agents at once is a clamped number', async () => {
    await set(clean);
    const box = await open();
    expect(box.querySelectorAll('[data-testid="settings-card"]')).toHaveLength(1);
    expect(rowOf('links-opened-without-asking')).toBeNull();
    expect(rowOf('trustedFolders').textContent).toBe('Zaufane foldery2');
    const max = el<HTMLInputElement>('#settings-delegation-max');
    await typeInto(max, '99');
    await blur(max);
    expect(settings().delegation.maxAgents).toBe(20);
    const openDataFolder = vi.fn();
    (window as any).mc.openDataFolder = openDataFolder;
    await click(el('[data-testid="settings-data-folder"]'));
    expect(openDataFolder).toHaveBeenCalledOnce();
    expect(old(box)).toBe(0);
    expect(await axeViolations(box)).toEqual([]);
  });

  it('the other changed settings: closed, open with their controls, back to the defaults and undone', async () => {
    await set({ ...clean, appearance: { cellGap: 6 }, sshStatusBar: false });
    const box = await open();
    const title = () => rowOf('leftovers').querySelector<HTMLElement>('[aria-expanded]')!;
    expect(title().textContent).toBe('Inne zmienione ustawienia (2)');
    expect([title().getAttribute('aria-expanded'), rowOf('ssh-bar')]).toEqual(['false', null]);
    await click(title());
    expect(rowOf('cellGap')).not.toBeNull();
    await click(el('#settings-ssh-bar'));
    // Put back by hand: it stays under the pointer until the list is closed, and the number is that of the rows.
    expect(settings().sshStatusBar).toBe(true);
    expect(title().textContent).toContain('(2)');
    expect(rowOf('ssh-bar')).not.toBeNull();
    expect(await axeViolations(box)).toEqual([]);
    await click(el('[data-testid="settings-leftovers-reset"]'));
    // Not kept as a number: the default is that of the density.
    expect(settings().appearance.cellGap).toBeUndefined();
    expect(rowOf('leftovers')).toBeNull();
    await act(async () => toastRows().at(-1).action.onClick());
    expect(settings().appearance.cellGap).toBe(6);
    expect(rowOf('leftovers')).not.toBeNull();
  });

  it('a link to one of them opens the list', async () => {
    await set({ ...clean, sshAutocomplete: false });
    const Section = (await load('settings/sections/AdvancedSection')).AdvancedSection;
    view = await mount(react.createElement(row.SettingsSectionContext.Provider, { value: 'advanced' },
      react.createElement(row.SettingsTargetContext.Provider, { value: { row: 'ssh-autocomplete' } }, react.createElement(Section))));
    expect(rowOf('ssh-autocomplete')).not.toBeNull();
  });

  it('what a row counts is counted again when Settings comes back to the front', async () => {
    await set(clean);
    const { mc } = window as any;
    const { chat } = mc;
    let folders = ['C:/a'];
    mc.chat = { trustedFolders: async () => folders };
    try {
      await open();
      // The scripts are on the Dashboard, where this row leads.
      expect([rowOf('trustedFolders').textContent, rowOf('scripts').textContent]).toEqual(['Zaufane foldery1', 'Skrypty odświeżania']);
      folders = ['C:/a', 'C:/b'];
      await act(async () => store.setUi({ settingsActive: true }));
      expect(rowOf('trustedFolders').textContent).toBe('Zaufane foldery2');
      expect(rowOf('profiles').textContent).toBe('Polecenia w komórkach');
      await act(async () => rowOf('scripts').querySelector('button')!.click());
      expect(store.getUi()).toMatchObject({ settingsActive: false, railView: 'dashboard' });
    } finally {
      Object.assign(mc, { chat });
      await act(async () => store.setUi({ settingsActive: false, railView: null }));
    }
  });

  it('the restart is offered while the graphics card is not used as it was at the start, also when Settings opens anew', async () => {
    const services = (await load('settings/services')).SERVICES_READY;
    const { mc } = window as any;
    services.graphics = true;
    let now: object = { graphics: 'off' };
    const restart = vi.fn();
    mc.behaviour = { get: async () => now, set: async (patch: { graphics: string | null }) => (now = patch.graphics ? { graphics: patch.graphics } : {}) };
    mc.computer = { get: async () => ({ startWithSystem: false, hasBattery: false, graphicsAtStart: 'on' }), restart };
    const button = () => rowOf('graphics').querySelector('button:not([role=switch])');
    try {
      await open();
      await click(button()!);
      expect(restart).toHaveBeenCalledOnce();
      await view!.unmount();
      await open();
      expect(button()?.textContent).toBe('Uruchom ponownie');
      await click(el('#settings-graphics'));
      expect(button()).toBeNull();
      await click(el('#settings-graphics'));
      expect(button()).not.toBeNull();
    } finally {
      services.graphics = false;
    }
  });

  it('a question that was turned off stands in the open and goes back on', async () => {
    await set({ ...clean, agentToolsConfirm: false, confirmCloseWorking: false });
    await open();
    await click(el('#settings-confirm-close'));
    await click(el('#settings-agent-tools-confirm'));
    expect([settings().confirmCloseWorking, settings().agentToolsConfirm]).toEqual([true, true]);
    expect(rowOf('confirm-close')).not.toBeNull();
  });

  it('a user who had the tools off reads that the questions are on, and has no switch for the tools', async () => {
    await set({ ...clean, agentTools: false, agentToolsConfirm: false });
    const box = await open();
    expect(rowOf('agent-tools-confirm').textContent).toBe('Pytaj przed usuwaniem, pushem i zapisem na serwerachWłączone');
    expect(rowOf('agent-tools-confirm').querySelector('[role=switch]')).toBeNull();
    expect(box.querySelector('#settings-agent-tools')).toBeNull();
  });
});

describe('Settings > Działanie aplikacji', () => {
  let services: any;
  const get = vi.fn(); const setNow = vi.fn();
  const setStart = vi.fn();
  let displays: object[] = [];
  const open = async (now: object, computer: object = { startWithSystem: false, hasBattery: false, graphicsAtStart: 'on' }) => {
    get.mockResolvedValue(now);
    (window as any).mc.behaviour = { get, set: setNow };
    (window as any).mc.computer = { get: async () => computer, setStartWithSystem: setStart };
    (window as any).mc.desk = { ...(window as any).mc.desk, displays: async () => displays };
    const box = await show('settings/sections/BehaviourSection', 'BehaviourSection', 'behaviour');
    await act(async () => {});
    return box;
  };
  const openWith = async (all: object[], now: object) => {
    displays = all;
    return open(now).finally(() => { displays = []; });
  };
  const text = (id: string) => el(`[data-settings-row="behaviour.${id}"]`)?.textContent;

  beforeEach(async () => {
    setNow.mockReset();
    await set({});
    services = (await load('settings/services')).SERVICES_READY;
    Object.assign(services, { startWithSystem: true, background: true, keepAwake: true, graphics: true, island: true, dock: true });
  });
  afterEach(() => { Object.assign(services, { startWithSystem: false, background: false, keepAwake: false, graphics: false, island: false, dock: false }); });

  it('shows what is saved and saves a default as nothing', async () => {
    const box = await open({}, { startWithSystem: false, hasBattery: true });
    expect(el('#settings-background').getAttribute('aria-checked')).toBe('false');
    expect(text('keep-awake')).toContain('Tylko przy zasilaniu z sieci.');
    setNow.mockResolvedValue({ background: true });
    await click(el('#settings-background'));
    expect(setNow.mock.calls).toEqual([[{ background: true }]]);
    expect(el('#settings-background').getAttribute('aria-checked')).toBe('true');
    // Off is a choice too: without one the close of the window asks.
    setNow.mockResolvedValue({ background: false });
    await click(el('#settings-background'));
    expect(setNow.mock.lastCall).toEqual([{ background: false }]);
    expect(await axeViolations(box)).toEqual([]);
  });

  it('has the displays of the island, and the side and the hiding of the dock', async () => {
    const box = await openWith([{ name: 'A', width: 1920, height: 1080, isMain: true }, { name: 'B', width: 2560, height: 1440, isMain: false }], {});
    expect(text('island-screens')).toContain('Na wszystkich ekranach');
    expect(el('#settings-dock-auto-hide').getAttribute('aria-checked')).toBe('false');
    setNow.mockResolvedValue({ dock: { autoHide: true } });
    await click(el('#settings-dock-auto-hide'));
    await click(el('[data-testid="settings-dock-edge"] [role="radio"]'));
    expect(setNow.mock.calls).toEqual([[{ dock: { autoHide: true } }], [{ dock: { edge: 'left' } }]]);
    expect(await axeViolations(box)).toEqual([]);
    await view!.unmount();
    // Hidden for an hour it is off until then, and the switch brings it back.
    await openWith([], { island: { hiddenUntil: Date.now() + 60_000, screens: 'gone' }, dock: { on: false } });
    expect(text('island-screens')).toContain('Ekran, który jest odłączony');
    expect(['#settings-island', '#settings-dock'].map((id) => el(id).getAttribute('aria-checked'))).toEqual(['false', 'false']);
    expect(el<HTMLButtonElement>('#settings-dock-auto-hide').disabled).toBe(true);
    setNow.mockResolvedValue({});
    await click(el('#settings-island'));
    expect(setNow.mock.lastCall).toEqual([{ island: { on: null, hiddenUntil: null } }]);
  });

  it('the start with the system says why it does not follow the switch', async () => {
    await open({}, { startWithSystem: true, startBlocked: 'taskManager', hasBattery: false });
    expect(text('start-with-system')).toContain('Wyłączone w Menedżerze zadań. Włącz tutaj, aby przywrócić.');
    expect(el('#settings-start-with-system').getAttribute('aria-checked')).toBe('false');
    await view!.unmount();
    await open({}, { startWithSystem: false, startBlocked: 'unavailable', hasBattery: false });
    expect(text('start-with-system')).toContain('Ten komputer nie pozwala tego ustawić.');
    expect(el<HTMLButtonElement>('#settings-start-with-system').disabled).toBe(true);
  });

  it('the start with the system goes to the system, never into the settings of the computer', async () => {
    await open({});
    setStart.mockResolvedValueOnce({ startWithSystem: true, hasBattery: false });
    await click(el('#settings-start-with-system'));
    expect(setStart.mock.calls).toEqual([[true]]);
    expect(setNow).not.toHaveBeenCalled();
    expect(el('#settings-start-with-system').getAttribute('aria-checked')).toBe('true');
  });

  it('two changes refused at once both go back, to what is saved', async () => {
    await open({});
    const no: Array<() => void> = [];
    setNow.mockImplementation(() => new Promise((_, reject) => { no.push(() => reject(new Error('disk'))); }));
    const checked = () => ['#settings-background', '#settings-keep-awake'].map((id) => el(id).getAttribute('aria-checked') ?? el(id).textContent);
    const before = checked();
    await click(el('#settings-background'));
    const { setBehaviour } = await load('settings/behaviour');
    await act(async () => { void setBehaviour({ keepAwake: 'always' }); });
    expect(checked()).not.toEqual(before);
    await act(async () => no[0]());
    await act(async () => no[1]());
    expect(checked()).toEqual(before);
    setNow.mockReset().mockImplementation(async (patch: object) => patch);
    expect(toastRows()).toHaveLength(1);
  });

  it('a change that cannot be saved puts the old value back and offers it once more', async () => {
    await open({});
    setNow.mockRejectedValueOnce(new Error('disk'));
    await click(el('#settings-background'));
    expect(el('#settings-background').getAttribute('aria-checked')).toBe('false');
    const { text: said, action } = toastRows().at(-1);
    expect([said, action.label]).toEqual(['Nie udało się zapisać.', 'Ponów']);
    setNow.mockResolvedValue({ background: true });
    await act(async () => action.onClick());
    expect(el('#settings-background').getAttribute('aria-checked')).toBe('true');
  });

  it('nothing of the parts is there while they are not', async () => {
    Object.assign(services, { startWithSystem: false, background: false, keepAwake: false, graphics: false, island: false, dock: false });
    const box = await open({});
    expect([...box.querySelectorAll('[data-settings-row]')].map((row) => row.getAttribute('data-settings-row'))).toEqual(['behaviour.agent-browser', 'behaviour.browser-search', 'behaviour.browser-clear', 'behaviour.control']);
  });
});

describe('Settings sections on the primitives, continued', () => {
  it('the colour picker opens on the colour in use, picks one and gives the keyboard back', async () => {
    const { ColorPicker } = await load('components/ColorPicker');
    const picked: string[] = [];
    view = await mount(react.createElement(ColorPicker, { value: '#22c55e', label: 'Kolor', onChange: (c: string) => picked.push(c), onClear: () => picked.push('') }));
    const swatch = view.container.querySelector<HTMLElement>('.color-swatch')!;
    const palette = () => document.querySelector('[data-testid="color-picker"]');
    swatch.focus();
    await click(swatch);
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Kolor #22c55e'));
    expect(document.activeElement?.getAttribute('aria-pressed')).toBe('true');
    expect(await axeViolations(palette()!)).toEqual([]);
    await typeInto(palette()!.querySelector('input')!, '#ABCDEF');
    await typeInto(palette()!.querySelector('input')!, '#abc');
    expect(picked).toEqual(['#abcdef']);
    await press(document.activeElement!, 'Escape');
    expect(palette()).toBeNull();
    expect(document.activeElement).toBe(swatch);
    await click(swatch);
    await click(palette()!.querySelector('[aria-label="Kolor #3b82f6"]')!);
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

  it('Skróty: the key of dictation is free while the voice is switched off', async () => {
    const { loadFeatures } = await load('features');
    const features = vi.spyOn(window.mc, 'features');
    const record = async (on: object) => {
      features.mockResolvedValueOnce(on as never);
      await act(async () => loadFeatures());
      await set({ shortcuts: undefined });
      const box = await show('settings/sections/ShortcutsSection', 'ShortcutsSection', 'shortcuts');
      const palette = () => box.querySelector<HTMLElement>('[data-settings-row="shortcuts.palette.open"]')!;
      await click(palette().querySelector('[aria-label^="Zmień"]')!);
      await press(document.activeElement!, 'Y', { code: 'KeyY', ctrlKey: true, shiftKey: true });
      const said = [settings().shortcuts?.['palette.open'], palette().textContent!.includes('Ten skrót jest już używany przez: Dyktowanie')];
      await view?.unmount();
      view = null;
      return said;
    };
    expect(await record({ voice: true })).toEqual([undefined, true]);
    expect(await record({ voice: false })).toEqual(['Ctrl+Shift+Y', false]);
    features.mockRestore();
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
