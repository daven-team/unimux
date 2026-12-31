// @vitest-environment jsdom
// How much is left (1.3.0): one number for one reading, wherever it shows, and the page "Konta i limity" that keeps what was used
// but says what is left.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { switchOfferText, autoSwitchOn, autoSwitchText, defaultAutoSwitch } from '../src/shared/autoSwitch';
import { defaultAlerts, type LimitAlertSettings } from '../src/shared/alerts';
import { evaluateLimits, limitNoticeText } from '../src/shared/limitAlerts';
import { translate, type MessageKey, type MessageParams } from '../src/shared/i18n';
import { LANGUAGES } from '../src/shared/languages';
import { updateSettings } from '../src/shared/state';
import { percentLeft, type ProviderUsage, type UsageState } from '../src/shared/usage';
import { accountLeft, buildRings, shownLeft } from '../src/shared/usageRings';
import { axeViolations, mount as mountNode, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn(), installErrorReporting: vi.fn() }));

const NOW = Date.now();
const LATER = Math.floor(NOW / 1000) + 7200;
let usage: UsageState = { providers: [] };
const testLimitAlert = vi.fn();
const makeMainAccount = vi.fn();
const base = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ `${base}${path}`);
let h: any; let store: any; let menus: any; let RailUsage: any; let LimitsSection: any; let AccountsSettings: any; let Target: any; let Section: any;

beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({
    platform: 'win32', getUsage: () => Promise.resolve(usage), makeMainAccount, swapPending: () => Promise.resolve(false), refreshUsage: () => Promise.resolve(), testLimitAlert,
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

beforeEach(async () => { await set({ language: 'pl', showAiUsage: true, accountSwitch: defaultAutoSwitch(), alerts: defaultAlerts() }); });
afterEach(async () => { for (const view of mounted.splice(0)) await view.unmount(); await act(async () => menus.closeMenu()); });

/** What was used, what every place says, and the colour of the bar and the ring. */
const NUMBERS: [used: number, left: number, tone: string | undefined][] = [
  [0, 100, undefined], [12.4, 88, undefined], [69.4, 31, undefined], [70, 30, undefined], [71, 29, 'warning'], [89.5, 10, 'warning'], [90, 10, 'warning'], [91, 9, 'danger'], [95, 5, 'danger'], [99.6, 0, 'danger'], [130, 0, 'danger'],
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
      expect([ring.getAttribute('aria-label'), ring.dataset.state]).toEqual([`Claude Code, zostało: 5 godzin ${left}%`, tone ?? expect.stringMatching(/^(neutral|provider|ok)$/)]);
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

  it('the lowest number counts every limit of an account, also the week of one model', async () => {
    const week = (id: '7d-opus' | '7d-sonnet', usedPercent: number) => ({ id, usedPercent, resetsAt: LATER });
    const main = [{ id: '5h' as const, usedPercent: 10, resetsAt: LATER }, { id: '7d' as const, usedPercent: 24, resetsAt: LATER }];
    for (const [windows, extraWindows, left] of [[main, [week('7d-opus', 100), week('7d-sonnet', 30)], 0], [main, [week('7d-opus', 5)], 76], [[main[1]], [week('7d-opus', 60)], 40], [main, undefined, 76]] as const) {
      const account = card({ windows: [...windows], extraWindows: extraWindows && [...extraWindows] });
      usage = { providers: [account] };
      const [ring] = buildRings({ usage, extra: {}, nowMs: NOW });
      expect([accountLeft(account, NOW), shownLeft(ring.critical)]).toEqual([left, left]);
    }
  });

  it('an old number says its age where one decides to switch, also on the closed line and on the page of the provider', async () => {
    const saved = card({ accountId: 'claude:s1', email: 'b@x.io', active: false, managed: true, status: 'dormant', source: 'cache', fetchedAt: NOW - 3 * 86400e3 - 4 * 3600e3, windows: [{ id: '7d', usedPercent: 24, resetsAt: LATER }] });
    usage = { providers: [card({ windows: [{ id: '5h', usedPercent: 5, resetsAt: LATER }] }), saved] };
    await mount(h(RailUsage, { slots: null, onCount: () => undefined }));
    await click(find('usage-ring-claude'));
    expect(find('usage-card-claude:s1')!.textContent).toBe('b@x.iozostało 76% sprzed 3 dPrzełącz');
    expect(find('usage-card-claude:main')!.textContent).not.toContain('sprzed');
    await mount(h(AccountsSettings, { provider: 'claude' }));
    expect([find('provider-account-claude:s1')!.textContent, find('provider-account-claude:main')!.textContent]).toEqual(['b@x.ioZostało 76%, sprzed 3 dPrzełącz', 'a@x.ioZostało 95%w użyciu']);
  });

  it('an account its server refuses has one button, the same in every place, and the switch in its menu', async () => {
    const saved = (id: string, patch: Partial<ProviderUsage>) => card({ accountId: `claude:${id}`, email: `${id}@x.io`, active: false, managed: true, ...patch });
    usage = { providers: [card({ windows: [{ id: '5h', usedPercent: 5, resetsAt: LATER }] }), saved('unpaid', { status: 'forbidden', subscription: 'past_due', paymentUrl: 'https://claude.ai/pay' }), saved('denied', { status: 'forbidden' }), saved('lapsed', { status: 'lapsed' }), saved('ended', { status: 'expired' })] };
    await mount(h(RailUsage, { slots: null, onCount: () => undefined }));
    await mount(h(LimitsSection));
    await mount(h(AccountsSettings, { provider: 'claude' }));
    await mount(h(menus.ContextMenuHost));
    await click(find('usage-ring-claude'));
    const words = (row: Element) => [...row.querySelectorAll('button')].map((el) => el.textContent).filter(Boolean);
    for (const [id, button] of [['unpaid', 'Opłać'], ['denied', 'Zaloguj ponownie'], ['lapsed', 'Usuń konto'], ['ended', 'Zaloguj ponownie']]) {
      const rows = [...document.querySelectorAll(`[data-testid="usage-card-claude:${id}"], [data-testid="provider-account-claude:${id}"]`)];
      expect(rows.map(words), id).toEqual([[button], [button], [button]]);
    }
    await click(find('provider-account-menu-claude:denied'));
    await click(find('usage-menu-switch-claude:denied'));
    const { title, body, onChoose } = store.getUi().dialog;
    expect([title, body]).toEqual(['Przełączyć na denied@x.io?', expect.stringContaining('Serwer odmawia teraz temu kontu dostępu')]);
    await act(async () => onChoose(null));
  });

  it('a running switch shows in every view, also in one that opens meanwhile', async () => {
    const saved = (id: string) => card({ accountId: `claude:${id}`, email: `${id}@x.io`, active: false, managed: true, windows: [{ id: '5h', usedPercent: 5, resetsAt: LATER }] });
    usage = { providers: [card({ windows: [{ id: '5h', usedPercent: 95, resetsAt: LATER }] }), saved('b'), saved('c')] };
    let finish: (result: object) => void = () => undefined;
    makeMainAccount.mockReset().mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const page = await mount(h(LimitsSection));
    await mount(h(AccountsSettings, { provider: 'claude' }));
    const isLocked = (id: string) => { const el = find(id) as HTMLButtonElement; return el.disabled || el.getAttribute('aria-disabled') === 'true' || el.getAttribute('aria-busy') === 'true'; };
    const buttons = ['usage-switch-to-claude:b', 'usage-switch-to-claude:c', 'provider-account-use-claude:b', 'provider-account-use-claude:c'];
    expect(buttons.map(isLocked)).toEqual([false, false, false, false]);
    await click(find('usage-switch-to-claude:b'));
    await act(async () => store.getUi().dialog.onChoose('yes'));
    expect(makeMainAccount).toHaveBeenCalledWith('b');
    expect(buttons.map(isLocked)).toEqual([true, true, true, true]);
    await page.unmount();
    mounted.splice(mounted.indexOf(page), 1);
    await mount(h(LimitsSection));
    expect([...buttons.map(isLocked), find('usage-card-claude:b')!.getAttribute('aria-busy')]).toEqual([true, true, true, true, 'true']);
    await act(async () => finish({ ok: true, email: 'b@x.io' }));
    expect(buttons.map(isLocked)).toEqual([false, false, false, false]);
  });

  it('the question says what happens to the sign-in in use, and nothing where nobody is signed in', async () => {
    const saved = card({ accountId: 'claude:s1', email: 'b@x.io', active: false, managed: true, windows: [{ id: '5h', usedPercent: 5, resetsAt: LATER }] });
    const asked = async (...others: ProviderUsage[]) => {
      usage = { providers: [...others, saved] };
      const view = await mountNode(h(LimitsSection));
      await click(find('usage-switch-to-claude:s1'));
      const { body, onChoose } = store.getUi().dialog;
      await act(async () => onChoose(null));
      await view.unmount();
      return body.split('\n\n');
    };
    await set({ accountSwitch: { ...defaultAutoSwitch(), sessions: 'continue' } });
    const sessions = 'Otwarte rozmowy Claude przejdą na to konto razem z historią.';
    expect(await asked(card({}))).toEqual(['Claude Code będzie używać tego konta. Logowanie a@x.io zostanie zapisane.', sessions]);
    expect(await asked(card({ status: 'expired' }))).toEqual(['Claude Code będzie używać tego konta. Logowanie a@x.io wygasło, więc nie zostanie zapisane.', sessions]);
    expect(await asked()).toEqual(['Claude Code będzie używać tego konta.', sessions]);
    expect(await asked(card({ status: 'signedOut', email: undefined }))).toEqual(['Claude Code będzie używać tego konta.', sessions]);
  });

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

  it('has its rows in the open, and nothing on before the user turns it on', async () => {
    const view = await page();
    expect([...document.querySelectorAll('[data-settings-row]')].map((el) => el.getAttribute('data-settings-row')!.split('.').at(-1))).toEqual(['switch-enabled', 'switch-mode', 'switch-sessions', 'limits-enabled', 'account-groups', 'account-groups-add']);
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

  it('two thresholds of the warnings that differ both show in words, and one move makes them one', async () => {
    await page();
    const slider = field('settings-limits-percent');
    const shown = () => slider.closest('.ui-slider')!.textContent!.replace(/\s/g, ' ');
    expect([shown(), slider.getAttribute('aria-valuetext')]).toEqual(['20% (5 godzin), 10% (7 dni)', 'Limit 5 godzin: 20%, Limit 7 dni: 10%']);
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

  it('the main switch never takes in the accounts of Codex that were left out', async () => {
    const codexRow = () => document.querySelector('[data-settings-row="providers.switch-codex"]');
    // 1.2.8 with the switch on: off, and on again.
    await set({ accountSwitch: { ...defaultAutoSwitch(), enabled: true, codex: false, mode: 'switch' } });
    const view = await page();
    await click(field('settings-switch-enabled'));
    await click(field('settings-switch-enabled'));
    expect(settings().accountSwitch).toMatchObject({ enabled: true, codex: false });
    expect(autoSwitchOn(settings().accountSwitch, 'codex')).toBe(false);
    await view.unmount();
    mounted.splice(mounted.indexOf(view), 1);
    // The switch is off when the page opens, but it was used before: its primary account is saved.
    await set({ accountSwitch: { ...defaultAutoSwitch(), codex: false, primary: { claude: 'a@x.io' } } });
    await page();
    expect(codexRow()).not.toBeNull();
    await click(field('settings-switch-enabled'));
    expect(settings().accountSwitch).toMatchObject({ enabled: true, codex: false });
    expect(codexRow()).not.toBeNull();
  });

  const LIMITS_OFF = (five: boolean, seven: boolean) => ({ fiveHour: { enabled: five, percent: 50 }, sevenDay: { enabled: seven, percent: 90 } });
  const isOn = (id: string) => field(id).getAttribute('aria-checked') === 'true';

  it('a switch over two limits that are both left out is off, and turning it on takes both', async () => {
    await set({ accountSwitch: { ...defaultAutoSwitch(), enabled: true, ...LIMITS_OFF(false, false) }, alerts: { ...defaultAlerts(), limits: { enabled: true, resets: false, ...LIMITS_OFF(false, false) } } });
    await page();
    expect([isOn('settings-switch-enabled'), isOn('settings-limits-enabled'), field('settings-limits-percent').disabled]).toEqual([false, false, true]);
    await click(field('settings-switch-enabled'));
    await click(field('settings-limits-enabled'));
    expect([isOn('settings-switch-enabled'), isOn('settings-limits-enabled'), field('settings-limits-percent').disabled]).toEqual([true, true, false]);
    expect(autoSwitchOn(settings().accountSwitch, 'claude')).toBe(true);
    const full = card({ windows: [{ id: '5h', usedPercent: 99, resetsAt: LATER }] });
    expect(evaluateLimits({}, [full], settings().alerts.limits as LimitAlertSettings, NOW).notices).toHaveLength(1);
    // The numbers stay what they were.
    expect([settings().accountSwitch.fiveHour.percent, settings().alerts.limits.sevenDay.percent]).toEqual([50, 90]);
  });

  it('the row of the warnings counts only the limit it watches', async () => {
    await set({ accountSwitch: { ...defaultAutoSwitch(), enabled: true, ...LIMITS_OFF(false, true) }, alerts: { ...defaultAlerts(), limits: { enabled: true, resets: false, ...LIMITS_OFF(false, true) } } });
    await page();
    const slider = field('settings-limits-percent');
    expect([isOn('settings-switch-enabled'), isOn('settings-limits-enabled'), slider.closest('.ui-slider')!.textContent, slider.getAttribute('aria-valuetext')]).toEqual([true, true, '10%', '10%']);
    await slide(slider, '25');
    expect(settings().alerts.limits).toMatchObject({ fiveHour: { enabled: false, percent: 50 }, sevenDay: { enabled: true, percent: 75 } });
  });

  it('without the rings it says once why nothing works, with the way to turn them on, like the other places', async () => {
    await set({ showAiUsage: false });
    for (const node of [null, h(AccountsSettings, { provider: 'claude' }), h(LimitsSection)]) {
      await set({ showAiUsage: false });
      const view = node ? await mount(node) : await page();
      expect(view.container.textContent!.split('Bez pierścieni limitów')).toHaveLength(2);
      expect(await axeViolations(view.container)).toEqual([]);
      await click(find('limits-rings-on'));
      expect([settings().showAiUsage, find('limits-rings-off')]).toEqual([true, null]);
      await view.unmount();
      mounted.splice(mounted.indexOf(view), 1);
    }
  });

  it('behind "Zaawansowane" every group is named by its topic, and no heading repeats a row in the open', async () => {
    await page();
    const open = [...document.querySelectorAll('[data-testid="setting-name"]')].map((el) => el.textContent);
    await click(find('accounts-advanced'));
    const groups = [...document.querySelectorAll('[aria-expanded] ~ * [data-testid="settings-group"], .settings-groups [data-testid="settings-group"]')].map((el) => [el.querySelector('h3')!.textContent, [...el.querySelectorAll('[data-testid="setting-name"]')].map((name) => name.textContent)]);
    expect(groups[0]).toEqual(['Przełączanie', ['Limit 5 godzin: mniej niż', 'Limit 7 dni: mniej niż', 'Najwyżej jedno przełączenie na', 'Po zmianie konta wznawiaj sesje wstrzymane przez Claude Code']]);
    expect(groups[2]).toEqual(['Ostrzeżenia', ['Limit 5 godzin: mniej niż', 'Limit 7 dni: mniej niż', 'Powiadom, gdy limit znowu jest dostępny']]);
    expect(groups.filter(([title]) => open.includes(title as string))).toEqual([]);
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
