// @vitest-environment jsdom
// The limit rings of the rail and their hover card (1.3.0, plan 03 SH-3.4), mounted over a stub of the app bridge.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LimitWindow, ProviderUsage, UsageState } from '../src/shared/usage';
import { axeViolations, mount as mountNode, press, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: { xterm: () => null, holdFits: () => () => undefined } }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn(), installErrorReporting: vi.fn() }));

const base = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ `${base}${path}`);
let RailUsage: any; let store: any; let limits: any; let menus: any; let actions: any; let react: any; let features: any;
/** Whether the Usage page is there: a click on a ring then opens it instead of the card. */
let usagePage = false;
let agentMode = false;
let usage: UsageState = { providers: [] };
const sessionLimits = vi.fn<() => Promise<Record<string, LimitWindow[]>>>(() => Promise.resolve({}));
const listeners = new Map<string, ((...args: any[]) => void)[]>();
const refreshUsage = vi.fn(() => Promise.resolve());

beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({
    platform: 'win32', getUsage: () => Promise.resolve(usage), swapPending: () => Promise.resolve(false), refreshUsage, chat: { limits: sessionLimits },
    on: (channel: string, cb: () => void) => { listeners.set(channel, [...(listeners.get(channel) ?? []), cb]); return () => undefined; },
    applyStateEdit: () => new Promise(() => undefined), features: async () => ({ usageLedger: usagePage, agentMode }),
  } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  ({ RailUsage } = await load('shell/RailUsage'));
  store = await load('store');
  limits = await load('shell/extraLimits');
  menus = await load('ui/ContextMenu');
  actions = await load('shell/usageActions');
  features = await load('features');
  await features.loadFeatures();
  react = await import('react');
}, 60000);

const mounted: Mounted[] = [];
const sec = (inMs: number) => Math.floor((Date.now() + inMs) / 1000);
const card = (p: Partial<ProviderUsage>): ProviderUsage => ({ accountId: 'claude:main', provider: 'claude', status: 'ok', email: 'main@example.com', windows: [], fetchedAt: Date.now(), source: 'live', active: true, ...p });
const claude = (used = 75) => card({
  plan: 'Max', windows: [{ id: '5h', usedPercent: used, resetsAt: sec(7200e3) }, { id: '7d', usedPercent: 40, resetsAt: sec(3 * 86400e3) }],
  extraWindows: [{ id: '7d-opus', usedPercent: 92, resetsAt: sec(3 * 86400e3) }], extra: { overage: { enabled: true, monthlyLimit: 5000, usedCredits: 1200, utilization: 24 } },
});
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const onCount = vi.fn();
async function rail(state: UsageState, slots: number | null = null) {
  usage = state;
  const m = await mountNode(react.createElement(RailUsage, { slots, onCount }));
  mounted.push(m);
  const host = await mountNode(react.createElement(menus.ContextMenuHost));
  mounted.push(host);
  return m;
}
const click = (id: string) => act(async () => { get(id)!.click(); await new Promise((r) => requestAnimationFrame(r)); });

beforeEach(() => { onCount.mockClear(); act(() => { store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'pl', showAiUsage: true } })); }); });
afterEach(async () => {
  for (const m of mounted.splice(0)) await m.unmount();
  await act(async () => { menus.closeMenu(); limits.setProviderLimits('gemini', []); });
});

describe('RailUsage', () => {
  it('draws one ring per provider with its mark, the lowest percent left in its name and the tone', async () => {
    await rail({ providers: [claude()] });
    const ring = get('usage-ring-claude')!;
    expect([ring.getAttribute('aria-label'), ring.dataset.state, ring.textContent]).toEqual(['Claude Code: zostało 25%', 'warning', '']);
    expect(ring.querySelector('[data-provider-icon="claude"]')).not.toBeNull();
    expect(onCount).toHaveBeenLastCalledWith(1);
  });
  it('shares one overflow ring in a short rail, and draws nothing without a place or while switched off', async () => {
    const m = await rail({ providers: [claude()] }, 1);
    await act(async () => { limits.setProviderLimits('gemini', [{ kind: 'daily', usedPercent: 95, resetsAt: sec(3600e3) }]); });
    const overflow = get('usage-ring-overflow')!;
    expect([overflow.getAttribute('aria-label'), overflow.dataset.state, get('usage-ring-claude')]).toEqual(['Inni dostawcy: 2', 'danger', null]);
    expect(overflow.querySelector('[data-provider-icon="gemini"]')).not.toBeNull();
    await click('usage-ring-overflow');
    expect(get('usage-hovercard')!.textContent).toMatch(/main@example\.com.*Dziennie/s);
    await m.rerender(react.createElement(RailUsage, { slots: 0, onCount }));
    expect(get('rail-usage')).toBeNull();
    expect(onCount).toHaveBeenLastCalledWith(2);
    await act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, showAiUsage: false } })); });
    expect(onCount).toHaveBeenLastCalledWith(0);
  });
  it('opens the card from the keyboard, lists every window, the pace and the extra usage, and closes with Esc', async () => {
    await rail({ providers: [claude()] });
    await click('usage-ring-claude');
    const text = get('usage-card-claude:main')!.textContent!;
    for (const part of ['main@example.com', 'Max', '5 godz.', '75%', '7 dni (Opus)', '92%', 'Dodatkowe użycie', '1200 z 5000']) expect(text).toContain(part);
    // One account: nothing to tell apart. The tick is the share of the window that has passed (2 of 5 hours are left).
    expect(text).not.toContain('główne');
    expect(parseFloat(document.querySelector<HTMLElement>('.ui-meter__pace')!.style.left)).toBeCloseTo(60, 0);
    // No Usage page: no link to it.
    expect(get('usage-open')).toBeNull();
    expect(get('usage-hovercard')!.contains(document.activeElement)).toBe(true);
    expect(await axeViolations(get('usage-hovercard')!)).toEqual([]);
    await press(document.activeElement!, 'Escape');
    expect([get('usage-hovercard'), document.activeElement]).toEqual([null, get('usage-ring-claude')]);
  });
  it('opens the Usage page on a click and links to it from the card, where a limit warning leads', async () => {
    usagePage = true;
    const front = () => store.getUi().railView;
    const back = () => act(async () => { store.setUi({ railView: null }); });
    try {
      await act(async () => { await features.loadFeatures(); });
      await rail({ providers: [claude()] });
      await click('usage-ring-claude');
      expect([front(), get('usage-hovercard')]).toEqual(['usage', null]);
      // On the page the ring closes it, and under Settings it brings it to the front.
      await click('usage-ring-claude');
      expect([front(), get('usage-hovercard')]).toEqual([null, null]);
      await click('usage-ring-claude');
      await act(async () => { store.setUi({ settingsActive: true }); });
      await click('usage-ring-claude');
      expect([front(), store.getUi().settingsActive]).toEqual(['usage', false]);
      await back();
      // The page has no limits, so the warning opens the card; without the rings only the page is left.
      await act(async () => { actions.showLimits(); });
      expect(front()).toBeNull();
      expect(get('usage-card-claude:main')).not.toBeNull();
      await press(get('usage-ring-claude')!, 'Escape');
      const show = (showAiUsage: boolean) => act(async () => { store.useStore.setState((st: any) => ({ s: { ...st.s, settings: { ...st.s.settings, showAiUsage } } })); });
      await show(false);
      await act(async () => { actions.showLimits(); });
      expect(front()).toBe('usage');
      await show(true);
      await back();
      await press(get('usage-ring-claude')!, 'ArrowRight');
      expect(get('usage-card-claude:main')).not.toBeNull();
      await click('usage-open');
      expect([front(), get('usage-hovercard')]).toEqual(['usage', null]);
    } finally {
      usagePage = false;
      await back();
      await act(async () => { await features.loadFeatures(); });
    }
  });
  it('opens the card of the provider a notice is about, also in the overflow ring, else the most critical one', async () => {
    const codex = card({ provider: 'codex', accountId: 'codex:main', email: 'c@example.com', windows: [{ id: '5h', usedPercent: 5, resetsAt: sec(3600e3) }] });
    const m = await rail({ providers: [claude(97), codex] });
    const show = (provider?: string) => act(async () => { actions.showLimits(provider); });
    await show('codex');
    expect([get('usage-card-codex:main') !== null, get('usage-card-claude:main')]).toEqual([true, null]);
    await press(get('usage-ring-codex')!, 'Escape');
    await show('gemini');
    expect([get('usage-card-codex:main'), get('usage-card-claude:main') !== null]).toEqual([null, true]);
    await press(get('usage-ring-claude')!, 'Escape');
    await act(async () => { limits.setProviderLimits('gemini', [{ kind: 'daily', usedPercent: 99, resetsAt: sec(3600e3) }]); });
    await m.rerender(react.createElement(RailUsage, { slots: 2, onCount }));
    await show('codex');
    expect(get('usage-ring-overflow')).not.toBeNull();
    expect(get('usage-card-codex:main')).not.toBeNull();
  });
  it('follows the limits that sessions report, from the ones known at the start', async () => {
    agentMode = true;
    try {
      await act(async () => { await features.loadFeatures(); });
      let answer: (known: Record<string, LimitWindow[]>) => void = () => undefined;
      sessionLimits.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
      const window = (usedPercent: number): LimitWindow[] => [{ kind: 'credits', usedPercent, resetsAt: 0 }];
      await rail({ providers: [] });
      const started = limits.initProviderLimits();
      const report = (provider: string, windows: LimitWindow[]) => act(async () => { for (const cb of listeners.get('chat:limits') ?? []) cb(provider, windows); });
      await report('grok', window(40));
      expect(get('usage-ring-grok')!.getAttribute('aria-label')).toMatch(/60%$/);
      // The answer is older than what came meanwhile.
      await act(async () => { answer({ grok: window(10), gemini: window(20) }); await started; });
      expect([get('usage-ring-grok'), get('usage-ring-gemini')].map((ring) => ring!.getAttribute('aria-label')!.slice(-3))).toEqual(['60%', '80%']);
      await report('grok', []);
      expect(get('usage-ring-grok')).toBeNull();
    } finally {
      agentMode = false;
      await act(async () => { await features.loadFeatures(); });
    }
  });
  it('shows "?" for an unknown window and never 0%', async () => {
    await rail({ providers: [card({ status: 'error', source: 'cache', error: 'http-500', windows: [{ id: '5h', usedPercent: 80, resetsAt: sec(-60e3) }] })] });
    expect(get('usage-ring-claude')!.getAttribute('aria-label')).toBe('Claude Code: brak danych o limitach');
    await click('usage-ring-claude');
    expect(get('usage-card-claude:main')!.textContent).toContain('?');
    expect(get('usage-card-claude:main')!.textContent).not.toContain('0%');
  });
  it('offers no exchange of the main account before Claude Code has a sign-in or a config', async () => {
    const saved = card({ accountId: 'claude:s1', email: 'saved@example.com', managed: true, active: false });
    await rail({ providers: [saved, card({ accountId: 'claude:main', email: undefined, status: 'signedOut' })], noClaudeConfig: true });
    await click('usage-ring-claude');
    expect(get('usage-sign-in')!.textContent).toBe('Zaloguj się do Claude');
    await click('usage-card-menu-claude:s1');
    expect([...document.querySelectorAll('[data-testid="context-menu-item"]')].map((i) => i.textContent)).toEqual(['Skopiuj diagnostykę', 'Usuń konto']);
    await act(async () => { menus.closeMenu(); });
  });
  it('keeps the account menu, the sign-in button and the removal of an expired main card', async () => {
    const saved = card({ accountId: 'claude:s1', email: 'saved@example.com', managed: true, active: false, windows: [{ id: '5h', usedPercent: 5, resetsAt: sec(3600e3) }] });
    await rail({ providers: [card({ status: 'expired' }), saved, card({ accountId: 'claude:out', email: undefined, status: 'signedOut', active: false })] });
    await click('usage-ring-claude');
    expect(get('usage-card-claude:main')!.textContent).toMatch(/główne.*Logowanie wygasło.*Zaloguj ponownie/);
    expect(get('usage-sign-in')!.textContent).toBe('Zaloguj się do Claude');
    await click('usage-card-menu-claude:s1');
    const items = () => [...document.querySelectorAll<HTMLElement>('[data-testid="context-menu-item"], [data-testid="switcher-best"]')];
    expect(items().map((i) => i.textContent)).toEqual(['Ustaw jako główne', 'Skopiuj diagnostykę', 'Usuń konto']);
    await act(async () => { menus.closeMenu(); });
    await click('usage-card-menu-claude:main');
    await act(async () => { items().find((i) => i.textContent === 'Usuń konto')!.click(); });
    // The card makes room for the confirmation.
    expect(get('usage-hovercard')).toBeNull();
    const dialog = store.useStore.getState().ui.dialog;
    expect(dialog.title).toBe('Usunąć konto main@example.com?');
    await act(async () => { dialog.onChoose('yes'); });
    await click('usage-ring-claude');
    expect(get('usage-card-claude:main')).toBeNull();
    localStorage.clear();
  });
  it('shows an unreadable accounts file without any account, and disables adding Claude accounts', async () => {
    await rail({ providers: [], accountsReadOnly: 'C:/data/accounts.json' });
    expect(get('usage-ring-claude-attention')!.textContent).toBe('1');
    await act(async () => { actions.showLimits(); });
    expect(get('usage-warning')!.textContent).toContain('accounts.json');
    await click('usage-add');
    const add = [...document.querySelectorAll('[data-testid="context-menu-item"]')];
    expect(add.map((i) => i.getAttribute('aria-disabled') === 'true')).toEqual([true, true, false]);
  });
  it('switches the switcher per provider and refreshes', async () => {
    await rail({ providers: [claude(10), card({ provider: 'codex', accountId: 'codex:main', email: 'c@example.com', windows: [{ id: '5h', usedPercent: 5, resetsAt: sec(3600e3) }] })] });
    await click('usage-ring-codex');
    expect((get('usage-switch-codex') as HTMLButtonElement).disabled).toBe(true);
    await press(document.activeElement!, 'Escape');
    await click('usage-ring-claude');
    await click('usage-switch-claude');
    expect(store.getS().settings.accountSwitch).toMatchObject({ enabled: true, primary: { claude: 'main@example.com' } });
    expect(get('usage-switcher-summary')!.textContent).toContain('pilnuje limitów: 5 h 95%, 7 d 98%');
    await click('usage-refresh');
    expect(refreshUsage).toHaveBeenCalledTimes(1);
  });
});
