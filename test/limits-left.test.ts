// @vitest-environment jsdom
// How much is left (1.3.0): one number for one reading, wherever it shows, and the page "Konta i limity" that keeps what was used
// but says what is left.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { switchOfferText, autoSwitchText, defaultAutoSwitch } from '../src/shared/autoSwitch';
import { limitNoticeText } from '../src/shared/limitAlerts';
import { translate, type MessageKey, type MessageParams } from '../src/shared/i18n';
import { LANGUAGES } from '../src/shared/languages';
import { updateSettings } from '../src/shared/state';
import { percentLeft, type ProviderUsage, type UsageState } from '../src/shared/usage';
import { accountLeft, buildRings, shownLeft } from '../src/shared/usageRings';
import { axeViolations, mount as mountNode, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { xterm: () => null, holdFits: () => () => undefined } }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn(), installErrorReporting: vi.fn() }));

const NOW = Date.now();
const LATER = Math.floor(NOW / 1000) + 7200;
let usage: UsageState = { providers: [] };
const testLimitAlert = vi.fn();
const base = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ `${base}${path}`);
let h: any; let store: any; let menus: any; let RailUsage: any; let LimitsSection: any; let AccountsSettings: any; let Target: any; let Section: any;

beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({
    platform: 'win32', getUsage: () => Promise.resolve(usage), swapPending: () => Promise.resolve(false), refreshUsage: () => Promise.resolve(), testLimitAlert,
    on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), features: async () => ({ usageLedger: false }),
  } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  ({ RailUsage } = await load('shell/RailUsage'));
  ({ LimitsSection } = await load('usage/LimitsSection'));
  ({ AccountsSettings } = await load('components/AccountsSettings'));
  ({ SettingsTargetContext: Target, SettingsSectionContext: Section } = await load('components/SettingRow'));
  store = await load('store');
  await (await load('features')).loadFeatures();
  menus = await load('ui/ContextMenu');
  h = (await import('react')).createElement;
}, 60000);

const mounted: Mounted[] = [];
const mount = async (node: unknown) => { const view = await mountNode(node as never); mounted.push(view); return view; };
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const field = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const click = (el: HTMLElement | null) => act(async () => { el!.click(); await new Promise((r) => requestAnimationFrame(r)); });
const set = (patch: object) => act(async () => store.update((s: any) => updateSettings(s, patch)));
const settings = () => store.getS().settings;
const card = (patch: Partial<ProviderUsage>): ProviderUsage => ({ accountId: 'claude:main', provider: 'claude', status: 'ok', email: 'a@x.io', windows: [], fetchedAt: NOW, source: 'live', active: true, ...patch });
const pl = (key: MessageKey, params?: MessageParams) => translate('pl', key, params);

beforeEach(async () => { await set({ language: 'pl', showAiUsage: true, accountSwitch: defaultAutoSwitch() }); });
afterEach(async () => { for (const view of mounted.splice(0)) await view.unmount(); await act(async () => menus.closeMenu()); });

/** What was used, what every place says, and the colour of the bar and the ring. */
const NUMBERS: [used: number, left: number, tone: string | undefined][] = [
  [0, 100, undefined], [12.4, 88, undefined], [69.4, 31, undefined], [70, 30, undefined], [71, 29, 'warning'], [90, 10, 'warning'], [91, 9, 'danger'], [95, 5, 'danger'], [99.6, 0, 'danger'], [130, 0, 'danger'],
];

describe('what is left is one number', () => {
  for (const [used, left, tone] of NUMBERS) {
    it(`${used}% used shows as ${left}% left on the ring, the card, the page and in the messages`, async () => {
      const account = card({ windows: [{ id: '5h', usedPercent: used, resetsAt: LATER }] });
      usage = { providers: [account] };
      expect([percentLeft(used), accountLeft(account, NOW), shownLeft(buildRings({ usage, extra: {}, nowMs: NOW })[0].critical)]).toEqual([left, left, left]);

      await mount(h(RailUsage, { slots: null, onCount: () => undefined }));
      await mount(h(LimitsSection));
      const ring = find('usage-ring-claude')!;
      expect([ring.getAttribute('aria-label'), ring.dataset.state]).toEqual([`Claude Code: zostało ${left}%`, tone ?? expect.stringMatching(/^(neutral|provider|ok)$/)]);
      await click(ring);
      const places = [find('usage-hovercard')!, find('usage-limits')!];
      for (const place of places) {
        expect(place.querySelector('.shell-usage-left')!.textContent).toBe(`Zostało ${left}%`);
        expect(/--(warning|danger)/.exec(place.querySelector('.ui-meter')!.className)?.[1]).toBe(tone);
      }

      expect(limitNoticeText({ kind: 'threshold', accountId: 'claude:main', provider: 'claude', email: 'a@x.io', window: '5h', percent: used, resetsAt: LATER } as never, pl, 'pl', NOW).title).toBe(`Zostało ${left}% limitu 5 godzin`);
      const offer = { provider: 'claude', reason: 'limit', to: 'claude:b', toEmail: 'b@x.io', fromEmail: 'a@x.io', window: '5h', percent: used } as const;
      expect(switchOfferText(offer, pl as never)).toBe(`Na koncie a@x.io zostało ${left}% limitu 5 godzin. Przełączyć na b@x.io?`);
      expect(autoSwitchText({ kind: 'switched', provider: 'claude', toEmail: 'b@x.io', fromEmail: 'a@x.io', window: '5h', percent: used }, pl as never).body).toBe(`Przełączono na b@x.io. Na koncie a@x.io zostało ${left}% limitu 5 godzin.`);
    });
  }

  it('a number nobody knows is "?" in every place, never 0', async () => {
    const old = { id: '5h' as const, usedPercent: 80, resetsAt: Math.floor(NOW / 1000) - 60 };
    usage = { providers: [card({ status: 'error', source: 'cache', error: 'http-500', windows: [old] }), card({ accountId: 'claude:s1', email: 'b@x.io', active: false, managed: true, status: 'error', source: 'cache', error: 'http-500', windows: [old] })] };
    await mount(h(RailUsage, { slots: null, onCount: () => undefined }));
    await mount(h(LimitsSection));
    await click(find('usage-ring-claude'));
    expect([...document.querySelectorAll('.shell-usage-left, .shell-usage-short')].map((el) => el.textContent)).toEqual(expect.arrayContaining(['?']));
    expect(document.body.textContent).not.toMatch(/\d%/);
  });

  it('the messages say how much is left in every language', () => {
    for (const { code } of LANGUAGES) {
      const tr = (key: MessageKey, params?: MessageParams) => translate(code, key, params);
      const { title, body } = limitNoticeText({ kind: 'threshold', accountId: 'claude:main', provider: 'claude', email: 'a@x.io', window: '7d', percent: 82, resetsAt: LATER } as never, tr, code, NOW);
      expect(title, code).toMatch(/18\s?%.*7/);
      expect(body, code).toContain('a@x.io');
      expect(`${title} ${body}`, code).not.toMatch(/82|\{/);
    }
  });
});

describe('the page "Konta i limity"', () => {
  const page = async (row: string | null = null) => {
    usage = { providers: [card({ windows: [{ id: '5h', usedPercent: 40, resetsAt: LATER }] })] };
    return mount(h(Section.Provider, { value: 'providers' }, h(Target.Provider, { value: row ? { id: `settings-row-providers.${row}`, row } : null }, h(AccountsSettings))));
  };

  it('has three rows, and nothing on before the user turns it on', async () => {
    const view = await page();
    expect([...document.querySelectorAll('[data-settings-row]')].map((el) => el.getAttribute('data-settings-row')!.split('.').at(-1))).toEqual(['switch-enabled', 'switch-mode', 'limits-enabled']);
    expect([settings().accountSwitch.enabled, field('settings-switch-enabled').getAttribute('aria-checked'), field<HTMLSelectElement>('settings-switch-mode').textContent]).toEqual([false, 'false', expect.stringContaining('Zapytaj')]);
    expect(await axeViolations(view.container)).toEqual([]);
    // One switch for the accounts of Claude and of Codex.
    await click(field('settings-switch-enabled'));
    expect(settings().accountSwitch).toMatchObject({ enabled: true, codex: true, mode: 'ask', primary: { claude: 'a@x.io' } });
    await click(field('settings-switch-enabled'));
    expect(settings().accountSwitch).toMatchObject({ enabled: false, mode: 'ask' });
  });

  it('keeps 95 used, shows 5 left, and saves what is left as what was used', async () => {
    await page();
    await click(find('accounts-advanced'));
    const slider = field('settings-switch-fiveHour-percent');
    expect([settings().accountSwitch.fiveHour.percent, slider.value, slider.min, slider.max]).toEqual([95, '5', '0', '99']);
    await slide(slider, '20');
    expect(settings().accountSwitch.fiveHour).toEqual({ enabled: true, percent: 80 });
    expect(settings().accountSwitch.sevenDay).toEqual({ enabled: true, percent: 98 });
  });

  it('two thresholds of the warnings that differ both show, and one move makes them one', async () => {
    await page();
    const slider = field('settings-limits-percent');
    const shown = () => slider.closest('.threshold-slider')!.textContent;
    expect([shown(), slider.getAttribute('aria-valuetext')]).toEqual(['10-20%', 'Limit 5 godzin: 20%, Limit 7 dni: 10%']);
    expect([settings().alerts.limits.fiveHour.percent, settings().alerts.limits.sevenDay.percent]).toEqual([80, 90]);
    await slide(slider, '15');
    expect([settings().alerts.limits.fiveHour.percent, settings().alerts.limits.sevenDay.percent, shown()]).toEqual([85, 85, '15%']);
  });

  it('data where Claude switches and Codex does not keeps that, as a row of its own', async () => {
    await set({ accountSwitch: { ...defaultAutoSwitch(), enabled: true, codex: false } });
    await page();
    expect(document.querySelector('[data-settings-row="providers.switch-codex"]')!.textContent).toContain('Także konta Codex');
    expect(settings().accountSwitch).toMatchObject({ enabled: true, codex: false });
    await click(field('settings-switch-codex'));
    expect(settings().accountSwitch.codex).toBe(true);
    // It does not vanish under the pointer.
    expect(field('settings-switch-codex').getAttribute('aria-checked')).toBe('true');
  });

  it('a link to a row behind "Zaawansowane" opens it', async () => {
    await page('switch-cooldown');
    expect(find('accounts-advanced')!.getAttribute('aria-expanded')).toBe('true');
    expect(field('settings-switch-cooldown')).not.toBeNull();
    expect(await axeViolations(document.body)).toEqual([]);
    await click(find('accounts-advanced'));
    expect(field('settings-switch-cooldown')).toBeNull();
  });
});

/** Moves a slider like the browser does, and lets go of it. */
async function slide(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { input.dispatchEvent(new Event('pointerup', { bubbles: true })); });
}
