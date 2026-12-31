// @vitest-environment jsdom
// Groups of accounts (1.3.1): their order, their page in Settings, the menus that give one to a cell or a chat, and the one question
// about the open conversations before the first change of the account.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupCandidates, groupOfWork, isGroupInUse } from '../src/shared/accountGroupState';
import { withGroup, withoutGroup, type AccountGroup } from '../src/shared/accountGroups';
import { autoSwitchText, defaultAutoSwitch, switchOfferText } from '../src/shared/autoSwitch';
import { translate, type MessageKey, type MessageParams } from '../src/shared/i18n';
import { updateSettings } from '../src/shared/state';
import type { ProviderUsage, UsageState } from '../src/shared/usage';
import { axeViolations, mount as mountNode, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn(), installErrorReporting: vi.fn() }));

const NOW = Date.now();
const LATER = Math.floor(NOW / 1000) + 7200;
const card = (email: string, used: number, more: Partial<ProviderUsage> = {}): ProviderUsage => ({
  accountId: `claude:${email}`, provider: 'claude', status: 'ok', email, managed: true, active: false, source: 'live', fetchedAt: NOW,
  windows: [{ id: '5h', usedPercent: used, resetsAt: LATER }], ...more,
});
const cards = (main: number) => [card('a@x.io', main, { active: true }), card('b@x.io', 60), card('c@x.io', 5), card('d@x.io', 1)];
const group = (more: Partial<AccountGroup> = {}): AccountGroup => ({ id: 'g1', provider: 'claude', name: 'Praca', accounts: ['a@x.io', 'b@x.io', 'c@x.io'], ...more });
const names = (list: ProviderUsage[]) => list.map((u) => u.email![0]).join('');

describe('the accounts of a group', () => {
  const settings = defaultAutoSwitch();
  it('take over in the order of the list, evenly the one with the most left, the reserve last', () => {
    expect(names(groupCandidates(cards(96), group(), settings, NOW))).toBe('bc');
    expect(names(groupCandidates(cards(96), group({ rule: 'spread', reserve: 'd@x.io' }), settings, NOW))).toBe('cbd');
    // One over its line is no candidate, and the choices for all accounts do not reach into a group.
    expect(names(groupCandidates([...cards(10), card('e@x.io', 97)], group({ accounts: ['e@x.io', 'c@x.io'] }), { ...settings, target: { claude: 'd@x.io' } }, NOW))).toBe('c');
    expect([isGroupInUse(cards(1), group()), isGroupInUse(cards(1), group({ accounts: ['b@x.io'] })), isGroupInUse(cards(1), group({ accounts: [], reserve: 'a@x.io' }))]).toEqual([true, false, true]);
  });

  it('work has its own group, else the one of its agent, else the default one', () => {
    const groups = ['g1', 'g2', 'g3'].map((id) => group({ id }));
    const all = { accountSwitch: { ...settings, groups, group: { claude: 'g3' } }, agentMode: { agents: { 'unimux:a': { accountGroup: 'g2' } } } } as unknown as Parameters<typeof groupOfWork>[0];
    const of = (own?: string, agent?: string, provider = 'claude') => groupOfWork(all, provider, own, agent)?.id;
    expect([of('g1', 'unimux:a'), of(undefined, 'unimux:a'), of(), of('gone'), of('g1', undefined, 'codex'), of('g1', undefined, 'gemini')]).toEqual(['g1', 'g2', 'g3', 'g3', undefined, undefined]);
  });

  it('a removed group is the default one no more', () => {
    const one = withGroup(withGroup({ ...settings, group: { claude: 'g1' } }, group()), group({ id: 'g2' }));
    expect(withGroup(one, group({ name: 'Dom' })).groups!.map((g) => g.name)).toEqual(['Dom', 'Praca']);
    expect(withoutGroup(one, 'g1')).toMatchObject({ groups: [{ id: 'g2' }], group: undefined });
    expect(withoutGroup(withoutGroup(one, 'g1'), 'g2').groups).toBeUndefined();
  });

  it('its notices name it', () => {
    const pl = (key: MessageKey, params?: MessageParams) => translate('pl', key, params);
    const notice = { provider: 'claude' as const, group: 'Praca', toEmail: 'c@x.io', room: 95 };
    expect(autoSwitchText({ ...notice, kind: 'spreadSwitched' }, pl).body).toBe('Grupa Praca: przełączono na c@x.io, tam zostało więcej (95%).');
    expect(switchOfferText({ ...notice, reason: 'regular', from: 'a', to: 'c' } as never, pl)).toContain('Grupa Praca: limit na c@x.io się odnowił');
  });
});

let usage: UsageState = { providers: [] };
const mc = { makeMainAccount: vi.fn(), useAccountGroup: vi.fn(), switchToBest: vi.fn(), setAccountGroup: vi.fn() };
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let h: any; let store: any; let AccountGroups: any; let actions: any; let groupMenu: any; let menus: any; let Menus: any;

beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({
    platform: 'win32', getUsage: () => Promise.resolve(usage), ...mc, on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), features: async () => ({}), swapPending: () => Promise.resolve(false),
  } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  ({ AccountGroups } = await load('components/AccountGroups'));
  actions = await load('shell/usageActions');
  ({ groupMenu } = await load('usage/groupMenu'));
  store = await load('store');
  menus = await load('ui/ContextMenu');
  Menus = menus.ContextMenuHost;
  h = (await import('react')).createElement;
}, 60000);

const mounted: Mounted[] = [];
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = () => new Promise((r) => setTimeout(r, 0));
const click = (el: HTMLElement | null) => act(async () => { el!.click(); await settle(); });
const type = (id: string, value: string) => act(async () => {
  const input = find(id) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const accountSwitch = () => store.getS().settings.accountSwitch;
const set = (patch: object) => act(async () => store.update((s: any) => updateSettings(s, { accountSwitch: { ...defaultAutoSwitch(), ...patch } })));
const choose = (value: string | null) => act(async () => { store.getUi().dialog.onChoose(value); await settle(); });

beforeEach(async () => {
  usage = { providers: cards(40), switchGroups: { claude: 'g1' } };
  for (const f of Object.values(mc)) f.mockReset().mockResolvedValue({ ok: true });
  await act(async () => store.update((s: any) => updateSettings(s, { language: 'pl', showAiUsage: true })));
  await set({});
});
afterEach(async () => { for (const view of mounted.splice(0)) await view.unmount(); });

describe('groups in Settings', () => {
  const page = async () => { const view = await mountNode(h('div', null, h(AccountGroups), h(Menus))); mounted.push(view); await act(settle); return view; };

  it('makes one: a name, accounts in their order, the rule and a reserve', async () => {
    const view = await page();
    await click(find('account-group-add'));
    await click(find('account-group-save'));
    expect([find('dialog-account-group')!.textContent!.includes('Podaj nazwę'), find('dialog-account-group')!.textContent!.includes('Wybierz co najmniej jedno konto')]).toEqual([true, true]);
    await type('account-group-name', 'Praca');
    for (const key of ['b@x.io', 'a@x.io', 'c@x.io']) await click(find(`account-group-pick-${key}`));
    await click(find('account-group-up-c@x.io'));
    await click(find('account-group-rule-spread'));
    expect(await axeViolations(document.body)).toEqual([]);
    await click(find('account-group-save'));
    expect(accountSwitch().groups).toEqual([{ id: expect.stringMatching(/^g-/), provider: 'claude', name: 'Praca', accounts: ['b@x.io', 'c@x.io', 'a@x.io'], rule: 'spread' }]);
    expect(find('dialog-account-group')).toBeNull();
    expect(view.container.textContent).toContain('Po równo');
  });

  it('shows what is used now, what comes next, what is left and when it resets', async () => {
    await set({ groups: [group({ reserve: 'd@x.io' })], group: { claude: 'g1' } });
    const view = await page();
    const row = (key: string) => find(`account-group-account-${key}`)!.textContent!;
    expect(row('a@x.io')).toMatch(/w użyciu.*Zostało 60% · reset \S+|Zostało 60% · reset \S+.*w użyciu/);
    expect([row('b@x.io').includes('następne'), row('c@x.io').includes('następne'), row('d@x.io').includes('rezerwa')]).toEqual([true, false, true]);
    expect(await axeViolations(view.container)).toEqual([]);
  });

  it('"Używaj" makes it the default one and lets one of its accounts take over', async () => {
    await set({ groups: [group()], sessions: 'ask' });
    await page();
    await click(find('account-group-use-g1'));
    expect([accountSwitch().group, mc.useAccountGroup.mock.calls]).toEqual([{ claude: 'g1' }, [['claude', 'g1']]]);
    expect(find('account-group-use-g1')).toBeNull();
  });

  it('"Używaj" changes nothing when the question about the open conversations is closed', async () => {
    await set({ groups: [group()] });
    await page();
    await click(find('account-group-use-g1'));
    await choose(null);
    expect([accountSwitch().group, mc.useAccountGroup.mock.calls.length]).toEqual([undefined, 0]);
    await click(find('account-group-use-g1'));
    await choose('ask');
    expect([accountSwitch().group, mc.useAccountGroup.mock.calls.length]).toEqual([{ claude: 'g1' }, 1]);
  });
});

describe('the limits', () => {
  const line = async () => {
    const { ProviderLimits } = await load('usage/AccountLimits');
    const ring = { provider: 'claude', accountId: 'claude:a@x.io' };
    const view = await mountNode(h(ProviderLimits, { ring, actions: { usage }, reported: [], now: NOW, place: 'card', onAway: () => undefined }));
    const text = find('usage-group-claude')!.textContent;
    await view.unmount();
    return text;
  };
  it('say which group works and what comes after the account in use', async () => {
    await set({ groups: [group()] });
    expect(await line()).toBe('Grupa Praca, następne konto: b@x.io');
    await set({ groups: [group({ accounts: ['a@x.io', 'gone@x.io'] })] });
    expect(await line()).toBe('Grupa Praca, żadne inne konto nie może teraz przejąć pracy');
    await set({ groups: [group({ accounts: ['a@x.io'] })] });
    expect(await line()).toBe('Grupa kont: Praca');
  });
});

describe('the menu of a cell and of a chat', () => {
  it('has the groups of its provider, and nothing without them', async () => {
    const chosen = vi.fn();
    const menu = (provider: string, own?: string, ofAgent?: AccountGroup) => groupMenu(store.getS().settings, provider, own, 't', chosen, ofAgent);
    expect(menu('claude')).toEqual([]);
    await set({ groups: [group(), group({ id: 'g2', name: 'Dom' }), group({ id: 'x', provider: 'codex' })], group: { claude: 'g2' } });
    const [item] = menu('claude', 'g1');
    expect(item.label).toBe('Grupa kont: Praca');
    expect(item.submenu.map(({ label, checked }: { label: string; checked: boolean }) => [label, checked])).toEqual([['Domyślnie: Dom', false], ['Praca', true], ['Dom', false]]);
    expect(menu('claude', undefined, group())[0].submenu[0]).toMatchObject({ label: 'Domyślnie: Praca', checked: true });
    item.submenu[0].onSelect();
    item.submenu[2].onSelect();
    expect(chosen.mock.calls).toEqual([[undefined], ['g2']]);
    expect(menu('gemini', 'g1')).toEqual([]);
  });
});

describe('the open conversations at a change of the account', () => {
  const tr = (key: MessageKey, params?: MessageParams) => translate('pl', key, params);
  const best = async () => { let done: Promise<void>; await act(async () => { done = actions.switchToBest('claude', tr); await settle(); }); return done!; };

  it('are asked about once, before the first change, and the answer stays', async () => {
    const first = best();
    await act(settle);
    expect(mc.switchToBest).not.toHaveBeenCalled();
    expect(store.getUi().dialog.body).toContain('także pliki, które Claude przeczytał');
    await choose('continue');
    await first;
    expect([accountSwitch().sessions, mc.switchToBest.mock.calls.length]).toEqual(['continue', 1]);
    await best();
    expect([store.getUi().dialog, mc.switchToBest.mock.calls.length]).toEqual([null, 2]);
  });

  it('closing the question changes nothing', async () => {
    const first = best();
    await act(settle);
    await choose(null);
    await first;
    expect([accountSwitch().sessions, mc.switchToBest.mock.calls.length]).toEqual([undefined, 0]);
  });
});
