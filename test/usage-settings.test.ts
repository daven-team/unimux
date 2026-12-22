// @vitest-environment jsdom
// Settings > Użycie (1.3.0, plan 07): the plan choices of `settings.usagePlans`, the history row and the reset of the log.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LedgerStatus, PlanInfo, UsagePlans } from '../src/shared/usageLedger';
import { applyPlanChoice, automaticPlan, planChoiceOf, PLAN_OPTIONS } from '../src/shared/usageView';
import { axeViolations, mount, type Mounted } from './helpers/dom';

const K = 'acct-0123456789abcdef';
const OLD = 'acct-fedcba9876543210';
const info: PlanInfo = { accountKey: K, accountId: 'claude:main', provider: 'claude', planId: 'claude-pro', name: 'Pro', monthlyUsd: 20, source: 'auto', counted: true };

describe('usage settings', () => {
  it('stores a plan, an amount, and removes the entry for automatic', () => {
    const a = applyPlanChoice(undefined, K, { kind: 'plan', planId: 'claude-max-20x' });
    expect(a).toEqual({ [K]: { planId: 'claude-max-20x' } });
    const b = applyPlanChoice(a, K, { kind: 'amount', monthlyUsd: 180.555 });
    expect(b).toEqual({ [K]: { monthlyUsd: 180.56, currency: 'USD' } });
    expect(applyPlanChoice(b, K, { kind: 'auto' })).toBeUndefined();
  });
  it('leaves the other accounts alone', () => {
    const plans: UsagePlans = { [OLD]: { monthlyUsd: 5 }, [K]: { planId: 'claude-pro' } };
    expect(applyPlanChoice(plans, K, { kind: 'auto' })).toEqual({ [OLD]: { monthlyUsd: 5 } });
    expect(plans).toEqual({ [OLD]: { monthlyUsd: 5 }, [K]: { planId: 'claude-pro' } });
  });
  it('reads the current choice back', () => {
    expect(planChoiceOf(info, undefined)).toEqual({ kind: 'auto' });
    expect(planChoiceOf(info, { [K]: { monthlyUsd: 5 } })).toEqual({ kind: 'amount', monthlyUsd: 5 });
    expect(planChoiceOf(info, { [K]: { planId: 'claude-max-5x' } })).toEqual({ kind: 'plan', planId: 'claude-max-5x' });
    // As in the ledger: the amount wins, a plan of another provider or one that is gone does not count.
    expect(planChoiceOf(info, { [K]: { planId: 'claude-max-5x', monthlyUsd: 90 } })).toEqual({ kind: 'amount', monthlyUsd: 90 });
    expect(planChoiceOf(info, { [K]: { planId: 'chatgpt-plus' } })).toEqual({ kind: 'auto' });
    expect(planChoiceOf(info, { [K]: { planId: 'claude-old' } })).toEqual({ kind: 'auto' });
  });
  it('knows the automatic plan also while the person chose another one', () => {
    expect(automaticPlan(info, undefined)?.id).toBe('claude-pro');
    const chosen: PlanInfo = { ...info, planId: 'claude-max-20x', name: 'Ultra', monthlyUsd: 200, source: 'user' };
    expect(automaticPlan(chosen, ' Max 5x ')?.id).toBe('claude-max-5x');
    expect(automaticPlan(chosen, 'Max')).toBeNull();
    expect(automaticPlan(chosen, undefined)).toBeNull();
  });
  it('offers the plans of the plan table', () => {
    const table = JSON.parse(readFileSync('src-tauri/crates/unimux-usage/plans.json', 'utf8')) as { plans: Record<string, unknown>[] };
    expect(PLAN_OPTIONS).toEqual(table.plans.map(({ provider, id, name, monthlyUsd, hints }) => ({ provider, id, name, monthlyUsd, hints })));
  });
});

const IDLE: LedgerStatus = { historyFrom: '2026-11-02', backfill: { running: false, filesDone: 9, filesTotal: 9 }, readOnly: false };
const readStatus = vi.fn<() => Promise<LedgerStatus>>();
const readPlans = vi.fn<() => Promise<PlanInfo[]>>();
const reset = vi.fn<() => Promise<{ ok: boolean }>>();
const mc: Record<string, unknown> = {
  platform: 'win32',
  ledger: { status: readStatus, plans: readPlans, reset },
  getUsage: async () => ({ providers: [
    { accountId: 'claude:main', provider: 'claude', plan: 'Pro', email: 'main@example.com' },
    { accountId: 'claude:old', provider: 'claude', plan: 'Max', email: 'old@example.com' },
  ] }),
  applyStateEdit: () => new Promise(() => undefined),
  loadSnapshot: () => new Promise(() => undefined),
  on: () => () => undefined,
};

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let h: any; let UsageSection: any; let SectionContext: any; let ConfirmHost: any; let store: any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  Object.defineProperty(navigator, 'languages', { value: ['pl'], configurable: true });
  Element.prototype.scrollIntoView ??= () => undefined;
  document.documentElement.lang = 'pl';
  h = (await import('react')).createElement;
  store = await import(/* @vite-ignore */ `${base}store`);
  ({ UsageSection } = await import(/* @vite-ignore */ `${base}settings/sections/UsageSection`));
  ({ SettingsSectionContext: SectionContext } = await import(/* @vite-ignore */ `${base}components/SettingRow`));
  ({ ConfirmHost } = await import(/* @vite-ignore */ `${base}ui`));
}, 60000);

const plain = (text: string | null | undefined) => (text ?? '').replace(/[\u00a0\u202f]/g, ' ');
const row = (id: string) => document.querySelector<HTMLElement>(`[data-settings-row="usage.${id}"][data-testid="settings-row-usage.${id}"]`);
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const planSelect = (key: string) => row(`plan-${key}`)!.querySelector<HTMLButtonElement>('button.ui-select')!;
const choose = async (key: string, text: string) => {
  await click(planSelect(key));
  await click([...document.querySelectorAll('[role=option]')].find((o) => plain(o.textContent) === text));
};
const usagePlans = () => store.useStore.getState().s.settings.usagePlans;

describe('UsageSection', () => {
  let mounted: Mounted;
  const open = async () => {
    mounted = await mount(h(SectionContext.Provider, { value: 'usage' }, h(UsageSection), h(ConfirmHost)));
    await act(async () => undefined);
  };
  beforeEach(() => {
    readStatus.mockReset().mockResolvedValue(IDLE);
    readPlans.mockReset().mockResolvedValue([info, { accountKey: OLD, accountId: 'claude:old', provider: 'claude', planId: null, name: null, monthlyUsd: null, source: 'none', counted: false }]);
    reset.mockReset().mockResolvedValue({ ok: true });
  });
  afterEach(async () => {
    await mounted.unmount();
    vi.useRealTimers();
    store.update((s: any) => ({ ...s, settings: { ...s.settings, usagePlans: undefined } }));
  });

  it('shows the three rows, every account with its plan and what does not count', async () => {
    await open();
    for (const id of ['plans', 'history', 'reset']) expect(row(id), id).not.toBeNull();
    const main = row(`plan-${K}`)!;
    expect(main.textContent).toContain('main@example.com');
    expect(main.querySelector('[data-provider-icon="claude"]')).not.toBeNull();
    expect(planSelect(K).textContent).toBe('Automatycznie (Pro)');
    expect(main.textContent).not.toContain('Nie liczy się');
    expect(planSelect(OLD).textContent).toBe('Automatycznie (nieznany)');
    expect(row(`plan-${OLD}`)!.textContent).toContain('Nie liczy się (wygasła, nieopłacona lub klucz API)');
    expect(row('history')!.textContent).toContain('Historia od 2 listopada 2026');
    expect(mounted.container.textContent).not.toMatch(/[\u2013\u2014]/);
    expect(await axeViolations(mounted.container)).toEqual([]);
  });

  it('stores the chosen plan, an own amount starting at its price, and automatic again', async () => {
    await open();
    await click(planSelect(K));
    expect([...document.querySelectorAll('[role=option]')].map((o) => plain(o.textContent))).toEqual([
      'Automatycznie (Pro)', 'Pro (20,00 $)', 'Max (100,00 $)', 'Ultra (200,00 $)', 'Własna kwota miesięcznie',
    ]);
    await click(planSelect(K));
    await choose(K, 'Max (100,00 $)');
    expect(usagePlans()).toEqual({ [K]: { planId: 'claude-max-5x' } });
    expect(row(`plan-${K}`)!.querySelector('[role=spinbutton]')).toBeNull();
    await choose(K, 'Własna kwota miesięcznie');
    expect(usagePlans()).toEqual({ [K]: { monthlyUsd: 100, currency: 'USD' } });
    const amount = row(`plan-${K}`)!.querySelector<HTMLInputElement>('[role=spinbutton]')!;
    await act(async () => {
      amount.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(amount, '21,99');
      amount.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => amount.blur());
    expect(usagePlans()).toEqual({ [K]: { monthlyUsd: 21.99, currency: 'USD' } });
    expect(amount.value).toBe('21,99');
    await choose(K, 'Automatycznie (Pro)');
    expect(usagePlans()).toBeUndefined();
  });

  it('clears the log only after the question and follows the history being read again', async () => {
    await open();
    vi.useFakeTimers();
    await click(row('reset')!.querySelector('button'));
    expect(find('dialog-confirm')!.textContent).toContain('Dane trybu Agent sprzed tej chwili znikną.');
    await click(find('confirm-cancel'));
    expect(reset).not.toHaveBeenCalled();
    await click(row('reset')!.querySelector('button'));
    readStatus.mockResolvedValue({ historyFrom: null, backfill: { running: true, filesDone: 2, filesTotal: 9 }, readOnly: false });
    await click(find('confirm-ok'));
    expect(reset).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(row('history')!.textContent).toContain('Wczytywanie historii: 2 z 9 plików');
    readStatus.mockResolvedValue(IDLE);
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(row('history')!.textContent).toContain('Historia od 2 listopada 2026');
    // Nothing is asked any more once the history is read.
    readStatus.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(readStatus).not.toHaveBeenCalled();
  });

  it('does not offer to clear the log of a newer version', async () => {
    readStatus.mockResolvedValue({ ...IDLE, readOnly: true });
    await open();
    expect(row('reset')!.querySelector('button')!.disabled).toBe(true);
    expect(row('history')!.textContent).toContain('Dziennik użycia zapisała nowsza wersja unimux');
  });
});
