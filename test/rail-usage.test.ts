// @vitest-environment jsdom
// The limit rings of the rail and their hover card (1.3.0, plan 03 SH-3.4), mounted over a stub of the app bridge.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LimitWindow, ProviderUsage, UsageState } from '../src/shared/usage';
import { axeViolations, mount as mountNode, press, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn(), installErrorReporting: vi.fn() }));

const base = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ `${base}${path}`);
let RailUsage: any; let store: any; let limits: any; let menus: any; let toasts: any; let actions: any; let react: any; let features: any;
/** Whether the Usage page is there: the card then has a button that opens it. */
let usagePage = false;
let agentMode = false;
let usage: UsageState = { providers: [] };
const sessionLimits = vi.fn<() => Promise<Record<string, LimitWindow[]>>>(() => Promise.resolve({}));
const listeners = new Map<string, ((...args: any[]) => void)[]>();
const refreshUsage = vi.fn(() => Promise.resolve());
const makeMainAccount = vi.fn(() => Promise.resolve({ ok: true, email: 'saved@example.com' }));

beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({
    platform: 'win32', getUsage: () => Promise.resolve(usage), swapPending: () => Promise.resolve(false), refreshUsage, makeMainAccount, chat: { limits: sessionLimits },
    on: (channel: string, cb: () => void) => { listeners.set(channel, [...(listeners.get(channel) ?? []), cb]); return () => undefined; },
    applyStateEdit: () => new Promise(() => undefined), features: async () => ({ usageLedger: usagePage, agentMode }),
  } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  ({ RailUsage } = await load('shell/RailUsage'));
  store = await load('store');
  limits = await load('shell/extraLimits');
  menus = await load('ui/ContextMenu');
  toasts = await load('ui/Toast');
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
/** A click with the mouse: the press comes first. `click` is the one of the keyboard. */
const mouse = (id: string) => act(async () => { for (const type of ['pointerdown', 'click']) get(id)!.dispatchEvent(new MouseEvent(type, { bubbles: true, detail: type === 'click' ? 1 : 0 })); await new Promise((r) => requestAnimationFrame(r)); });
const click = (id: string) => act(async () => { get(id)!.click(); await new Promise((r) => requestAnimationFrame(r)); });

beforeEach(() => { onCount.mockClear(); act(() => { store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'pl', showAiUsage: true } })); }); });
afterEach(async () => {
  for (const m of mounted.splice(0)) await m.unmount();
  await act(async () => { menus.closeMenu(); limits.setProviderLimits('gemini', []); });
});

describe('RailUsage', () => {
  it('draws the mark of a provider in two rings, says what is left of both windows, and has the tone of the lowest', async () => {
    await rail({ providers: [claude()] });
    const ring = get('usage-ring-claude')!;
    expect([ring.getAttribute('aria-label'), ring.dataset.state, ring.textContent]).toEqual(['Claude Code, zostało: 5 godzin 25%, 7 dni (Opus) 8%', 'danger', '']);
    expect([...ring.querySelectorAll('.ui-ring__arc')].map((arc) => (arc.closest('g[class]') ?? arc.closest('.ui-ring'))!.getAttribute('class'))).toEqual(['ui-ring ui-ring--danger', 'ui-ring--warning']);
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
  it('opens the card from the keyboard, says what is left of every limit, and closes with Esc', async () => {
    await rail({ providers: [claude()] });
    await click('usage-ring-claude');
    const text = get('usage-card-claude:main')!.textContent!;
    for (const part of ['Claude Code', 'main@example.com', 'Max', 'Zostało 25%5 godzin', 'Zostało 60%7 dni', 'Zostało 8%7 dni (Opus)', 'Zostało 76%Dodatkowe użycie']) expect(text).toContain(part);
    // Never what was used, no amount without a unit, and nothing to tell apart with one account.
    for (const part of ['75%', '92%', '24%', '3800', '5000', 'główne', 'w użyciu']) expect(text).not.toContain(part);
    expect([...document.querySelectorAll('[data-testid="usage-hovercard"] .ui-meter')].map((bar) => [bar.getAttribute('aria-valuenow'), /--(warning|danger)/.exec(bar.className)?.[1]])).toEqual([['25', 'warning'], ['60', undefined], ['8', 'danger'], ['76', undefined]]);
    // With enough left a bar is as green as the ring, for every provider: its own colour would read as a warning.
    expect(document.querySelectorAll('[data-testid="usage-hovercard"] .ui-meter--ok')).toHaveLength(2);
    // No Usage page: no link to it.
    expect(get('usage-open')).toBeNull();
    expect(get('usage-hovercard')!.contains(document.activeElement)).toBe(true);
    expect(await axeViolations(get('usage-hovercard')!)).toEqual([]);
    await press(document.activeElement!, 'Escape');
    expect([get('usage-hovercard'), document.activeElement]).toEqual([null, get('usage-ring-claude')]);
  });
  it('opens the account in use and keeps the others on one line with "Przełącz"', async () => {
    const saved = card({ accountId: 'claude:s1', email: 'saved@example.com', managed: true, active: false, windows: [{ id: '5h', usedPercent: 5, resetsAt: sec(3600e3) }] });
    await rail({ providers: [saved, claude()] });
    await click('usage-ring-claude');
    expect([...document.querySelectorAll('[data-testid^="usage-card-claude"]')].map((el) => [el.getAttribute('data-testid'), el.hasAttribute('data-in-use')])).toEqual([['usage-card-claude:main', true], ['usage-card-claude:s1', false]]);
    const other = () => get('usage-card-claude:s1')!;
    expect(other().textContent).toBe('saved@example.comzostało 95%Przełącz');
    expect(other().querySelector('.ui-meter')).toBeNull();
    await click('usage-other-claude:s1');
    expect([get('usage-other-claude:s1')!.getAttribute('aria-expanded'), other().querySelectorAll('.ui-meter').length]).toEqual(['true', 1]);
    expect(await axeViolations(get('usage-hovercard')!)).toEqual([]);
    // The switch asks first, and says in plain words what happens.
    await click('usage-switch-to-claude:s1');
    expect(get('usage-hovercard')).toBeNull();
    const dialog = store.useStore.getState().ui.dialog;
    expect(dialog.title).toBe('Przełączyć na saved@example.com?');
    expect(dialog.body).toContain('Claude Code będzie używać tego konta. Logowanie main@example.com zostanie zapisane.');
    expect(makeMainAccount).not.toHaveBeenCalled();
    await act(async () => { dialog.onChoose('yes'); });
    expect(makeMainAccount).toHaveBeenCalledWith('s1');
    expect(toasts.toastRows().at(-1).text).toBe('Claude Code używa teraz konta saved@example.com');
  });
  it('opens the Usage page only from the button in the card, where a limit warning leads', async () => {
    usagePage = true;
    const front = () => store.getUi().railView;
    const back = () => act(async () => { store.setUi({ railView: null }); });
    try {
      await act(async () => { await features.loadFeatures(); });
      await rail({ providers: [claude()] });
      await mouse('usage-ring-claude');
      expect([front(), get('usage-hovercard') !== null]).toEqual([null, true]);
      await mouse('usage-ring-claude');
      expect([front(), get('usage-hovercard')]).toEqual([null, null]);
      // On the page the rings do the same, and the button of the card leaves the page as it is.
      await act(async () => { store.setUi({ railView: 'usage' }); });
      await mouse('usage-ring-claude');
      expect([front(), get('usage-hovercard') !== null]).toEqual(['usage', true]);
      await click('usage-open');
      expect([front(), get('usage-hovercard')]).toEqual(['usage', null]);
      await back();
      // The warning opens the card of its provider; without the rings only the page is left.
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
  it('keeps a clicked card open until a second click, Esc or a press beside it, and no other card opens over it', async () => {
    const codex = card({ provider: 'codex', accountId: 'codex:main', email: 'c@example.com', windows: [{ id: '5h', usedPercent: 5, resetsAt: sec(3600e3) }] });
    await rail({ providers: [claude(), codex] });
    const shown = () => ['claude', 'codex'].filter((id) => get(`usage-card-${id}:main`));
    const isPinned = (id: string) => get(`usage-ring-${id}`)!.getAttribute('aria-expanded');
    const hover = (id: string, to: 'pointerover' | 'pointerout', wait: number) => act(async () => { get(id)!.dispatchEvent(new MouseEvent(to, { bubbles: true })); await new Promise((r) => setTimeout(r, wait)); });
    // Hovered only, it goes with the pointer.
    await hover('usage-ring-claude', 'pointerover', 300);
    expect([shown(), isPinned('claude')]).toEqual([['claude'], 'false']);
    await hover('usage-ring-claude', 'pointerout', 150);
    expect(shown()).toEqual([]);
    // Clicked while it is hovered, it stays.
    await hover('usage-ring-claude', 'pointerover', 300);
    await mouse('usage-ring-claude');
    await hover('usage-ring-claude', 'pointerout', 150);
    expect([shown(), isPinned('claude')]).toEqual([['claude'], 'true']);
    await hover('usage-ring-codex', 'pointerover', 300);
    expect(shown()).toEqual(['claude']);
    await mouse('usage-ring-codex');
    expect([shown(), isPinned('claude'), isPinned('codex')]).toEqual([['codex'], 'false', 'true']);
    await mouse('usage-ring-codex');
    expect([shown(), isPinned('codex')]).toEqual([[], 'false']);
    await mouse('usage-ring-claude');
    await press(document.body, 'Escape');
    expect([shown(), isPinned('claude')]).toEqual([[], 'false']);
    await mouse('usage-ring-claude');
    await act(async () => { document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    expect([shown(), isPinned('claude')]).toEqual([[], 'false']);
    // A warning about the other provider takes the place of a card that was clicked open.
    await mouse('usage-ring-claude');
    await act(async () => { actions.showLimits('codex'); });
    await act(() => new Promise((r) => setTimeout(r, 150)));
    expect(shown()).toEqual(['codex']);
  });
  it('has the line of an even pace on every bar with a known window, in words too, and none for old numbers', async () => {
    const windows = [{ id: '5h' as const, usedPercent: 75, resetsAt: sec(2.5 * 3600e3) }, { id: '7d' as const, usedPercent: 24, resetsAt: sec(4.34 * 86400e3) }];
    const bars = () => [...document.querySelectorAll('[data-testid="usage-hovercard"] .shell-usage-row')].map((row) => [row.querySelector<HTMLElement>('.ui-meter__pace')?.style.left, row.getAttribute('title') ?? row.getAttribute('data-mc-title'), row.querySelector('.ui-meter')!.getAttribute('aria-valuetext')]);
    await rail({ providers: [card({ windows, extra: { overage: { enabled: true, monthlyLimit: 5000, usedCredits: 1200, utilization: 24 } } })] });
    await mouse('usage-ring-claude');
    const fast = 'Równe tempo: zostałoby teraz 50%. Zużywasz szybciej o 25%.'; const spare = 'Równe tempo: zostałoby teraz 62%. Masz 14% zapasu.';
    expect(bars()).toEqual([['50%', fast, `Zostało 25%. ${fast}`], ['62%', spare, `Zostało 76%. ${spare}`], [undefined, null, 'Zostało 76%']]);
    expect(await axeViolations(get('usage-hovercard')!)).toEqual([]);
    for (const m of mounted.splice(0)) await m.unmount();
    await rail({ providers: [card({ windows, status: 'error', source: 'cache', error: 'http-500' })] });
    await mouse('usage-ring-claude');
    expect(bars()).toEqual([[undefined, null, 'Zostało 25%'], [undefined, null, 'Zostało 76%']]);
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
    expect(get('usage-sign-in')!.textContent).toBe('Zaloguj się');
    expect(get('usage-switch-to-claude:s1')).toBeNull();
    await click('usage-other-claude:s1');
    await click('usage-card-menu-claude:s1');
    expect([...document.querySelectorAll('[data-testid="context-menu-item"]')].map((i) => i.textContent)).toEqual(['Skopiuj diagnostykę', 'Usuń konto']);
    await act(async () => { menus.closeMenu(); });
  });
  it('keeps the account menu, the sign-in button and the removal of an expired main card', async () => {
    const saved = card({ accountId: 'claude:s1', email: 'saved@example.com', managed: true, active: false, windows: [{ id: '5h', usedPercent: 5, resetsAt: sec(3600e3) }] });
    await rail({ providers: [card({ status: 'expired' }), saved, card({ accountId: 'claude:out', email: undefined, status: 'signedOut', active: false })] });
    await click('usage-ring-claude');
    expect(get('usage-card-claude:main')!.textContent).toMatch(/Claude Code.*Logowanie wygasło.*Zaloguj ponownie/);
    expect(get('usage-sign-in')!.textContent).toBe('Zaloguj się');
    expect(get('usage-switch-to-claude:s1')!.textContent).toBe('Przełącz');
    await click('usage-other-claude:s1');
    await click('usage-card-menu-claude:s1');
    const items = () => [...document.querySelectorAll<HTMLElement>('[data-testid="context-menu-item"], [data-testid="switcher-best"]')];
    expect(items().map((i) => i.textContent)).toEqual(['Skopiuj diagnostykę', 'Usuń konto']);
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
    expect((get('usage-sign-in') as HTMLButtonElement).disabled).toBe(true);
    await click('usage-card-menu-claude');
    expect(get('usage-add')!.getAttribute('aria-disabled')).toBe('true');
  });
  it('keeps the line and the button of every sign-in without numbers, also of an account not in use', async () => {
    const saved = (id: string, p: Partial<ProviderUsage>) => card({ accountId: `claude:${id}`, email: `${id}@example.com`, managed: true, active: false, ...p });
    await rail({ providers: [
      claude(), saved('ended', { status: 'expired' }), saved('denied', { status: 'forbidden', error: 'http-403' }),
      saved('unpaid', { status: 'forbidden', error: 'http-403', subscription: 'past_due', paymentUrl: 'https://claude.ai/pay' }),
      saved('lapsed', { status: 'lapsed', subscription: 'canceled' }),
    ] });
    await click('usage-ring-claude');
    const line = (id: string) => { const row = get(`usage-card-claude:${id}`)!.querySelector('[data-testid="usage-expired"]')!; return [row.querySelector('[data-testid="usage-note"]')!.textContent, row.querySelector('button')?.textContent]; };
    expect(['ended', 'denied', 'unpaid', 'lapsed'].map(line)).toEqual([
      ['Logowanie wygasło', 'Zaloguj ponownie'], ['Odmowa dostępu (HTTP 403)', 'Zaloguj ponownie'], ['Subskrypcja nieopłacona', 'Opłać'], ['Subskrypcja wygasła', 'Usuń konto'],
    ]);
  });
  it('looking at the limits switches nothing on, and the menu leads to the settings of the switch', async () => {
    refreshUsage.mockClear();
    const before = store.getS().settings.accountSwitch;
    expect(before.enabled).toBe(false);
    await rail({ providers: [claude(99), card({ accountId: 'claude:s1', email: 'saved@example.com', managed: true, active: false, windows: [{ id: '5h', usedPercent: 5, resetsAt: sec(3600e3) }] })] });
    await click('usage-ring-claude');
    await click('usage-refresh');
    expect(refreshUsage).toHaveBeenCalledTimes(1);
    expect(store.getS().settings.accountSwitch).toEqual(before);
    await click('usage-card-menu-claude:main');
    await click('usage-switcher-settings-claude');
    expect(store.getUi().settingsSection).toMatchObject({ section: 'providers', focus: 'settings-switch-enabled' });
    expect(store.getS().settings.accountSwitch).toEqual(before);
  });
});
