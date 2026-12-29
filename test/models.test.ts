// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelInfo } from '../src/shared/chat';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let store: any; let names: any; let choice: any; let lists: any; let ready: any; let Picker: any;
let mounted: Mounted | null = null;
const models = vi.fn();
const listeners: Record<string, ((change: any) => void)[]> = {};
const emit = (channel: string, change: object) => act(async () => { for (const cb of listeners[channel] ?? []) cb(change); });
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32',
      on: (channel: string, cb: (change: any) => void) => { (listeners[channel] ??= []).push(cb); return () => { listeners[channel] = listeners[channel].filter((l) => l !== cb); }; },
      getUsage: async () => ({ providers: [] }), chat: { models }, applyStateEdit: () => new Promise(() => undefined),
    },
  });
  React = await import('react');
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  store = await load('store');
  names = await load('models/modelNames');
  choice = await load('models/choice');
  lists = await load('models/useModelList');
  ready = await load('agent/providerReady');
  ({ ModelPicker: Picker } = await load('models/ModelPicker'));
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en' } }));
});
afterEach(async () => { await mounted?.unmount(); mounted = null; });

describe('names of models', () => {
  it('says the version of a model of Claude, also of one behind an alias', () => {
    const name = (id: string, reported: string | null = null, label?: string) => names.modelName('claude', names.withVersion(id, reported), label);
    expect(name('claude-opus-5-6')).toBe('Opus 5.6');
    expect(name('claude-sonnet-4-5-20250929')).toBe('Sonnet 4.5');
    expect(name('claude-3-7-sonnet-latest')).toBe('Sonnet 3.7');
    expect(name('opus')).toBe('Opus');
    expect(name('opus', 'claude-opus-5-6')).toBe('Opus 5.6');
    expect(name('opus[1m]', 'claude-opus-5-6')).toBe('Opus 5.6, 1M context');
    expect(name('sonnet', 'claude-opus-5-6')).toBe('Sonnet');
    expect(name('opus', null, 'Opus 5.6')).toBe('Opus 5.6');
    expect(name('their-own')).toBe('their-own');
  });

  it('takes the house of a recorded list of OpenCode out of its names, and says what is free', () => {
    const recorded = readFileSync('test/fixtures/acp/opencode/auth-required.jsonl', 'utf8');
    const options = [...recorded.matchAll(/\{"value":"([^"]+)","name":"([^"]+)"/g)].map(([, id, label]) => ({ id, label })).filter(({ id }) => id.includes('/'));
    expect(options.length).toBeGreaterThan(5);
    const looks = options.map((m) => names.modelLook('opencode', m));
    for (const look of looks) {
      expect(look.name).not.toMatch(/\/|\bfree\b/i);
      expect(look.house).not.toBeNull();
    }
    // A handshake without an account names free models only.
    expect(looks.every((look) => look.isFree)).toBe(true);
  });

  it('believes no price and no name of another house that a model is free', () => {
    expect(names.modelLook('opencode', { id: 'openrouter/some-free', label: 'x' }).isFree).toBe(false);
    expect(names.modelLook('opencode', { id: 'opencode/big-pickle', label: 'Big Pickle', free: true })).toEqual({ name: 'Big Pickle', house: null, isFree: true });
    expect(names.modelLook('opencode', { id: 'opencode/a-free', label: 'A Free', free: false }).isFree).toBe(false);
  });

  it('tells a free model from a paid one, and two houses with one name, where a name stands alone', () => {
    names.rememberModels('opencode', [{ id: 'opencode/flash-free', label: 'OpenCode/Flash Free' }, { id: 'opencode/flash', label: 'OpenCode/Flash' }]);
    names.rememberModels('pi', [{ id: 'openrouter/x', label: 'X (openrouter)' }, { id: 'groq/x', label: 'X (groq)' }, { id: 'groq/y', label: 'Y (groq)' }]);
    const name = (provider: string, id: string) => names.modelName(provider, id);
    expect([name('opencode', 'opencode/flash-free'), name('opencode', 'opencode/flash')]).toEqual(['Flash \u00B7 Free', 'Flash']);
    expect([name('pi', 'openrouter/x'), name('pi', 'groq/x'), name('pi', 'groq/y')]).toEqual(['X \u00B7 OpenRouter', 'X \u00B7 Groq', 'Y']);
    // A row of the picker has the mark and the heading beside it.
    expect(names.modelLook('opencode', { id: 'opencode/flash-free', label: 'OpenCode/Flash Free' }).name).toBe('Flash');
  });

  it('is the same in a table, where nobody noted the provider', () => {
    names.rememberModels('codex', [{ id: 'gpt-x', label: 'GPT X' }]);
    expect(['claude-opus-5-6', 'gpt-x', 'nobody'].map(names.modelNameOf)).toEqual(['Opus 5.6', 'GPT X', 'nobody']);
    // One nobody told a name of is said as people say it.
    expect(['claude-3-5-haiku-20241022', 'anthropic/claude-sonnet-5.5', 'gpt-6.2-sol', 'gpt-5', 'openai/gpt-5.4-mini', 'openrouter/qwen/qwen4-coder'].map(names.modelNameOf))
      .toEqual(['Haiku 3.5', 'Sonnet 5.5', 'GPT-6.2 Sol', 'GPT-5', 'GPT-5.4 Mini', 'qwen4-coder']);
    // A list that only repeats the id.
    expect(names.modelName('codex', 'gpt-6.1-sol', 'gpt-6.1-sol')).toBe('GPT-6.1 Sol');
  });

  it('shows an effort it does not know as the provider calls it', () => {
    expect(['xhigh', 'sideways', 'toString'].map(names.effortName)).toEqual(['Very high', 'sideways', 'toString']);
  });
});

describe('the choice for a new chat', () => {
  const agent = { provider: 'claude' };
  const file = { model: 'opus', effort: 'high' };
  const last = (o: object = {}) => ({ provider: 'claude', model: 'sonnet', effort: null, at: 1, base: file, ...o });

  it('is the last one while the file says what it said then, else the file', () => {
    expect(choice.choiceFor(agent, file, last())).toEqual({ model: 'sonnet', effort: null });
    expect(choice.choiceFor(agent, file, undefined)).toEqual(file);
    expect(choice.choiceFor(agent, { model: 'haiku', effort: null }, last())).toEqual({ model: 'haiku', effort: null });
    expect(choice.choiceFor(agent, { ...file, effort: 'low' }, last())).toEqual({ ...file, effort: 'low' });
    expect(choice.choiceFor(agent, file, last({ provider: 'codex' }))).toEqual(file);
    // Of a file that was not read yet nobody knows what it says.
    expect(choice.choiceFor(agent, null, last())).toEqual({ model: null, effort: null });
    // Without a base the file said nothing.
    expect(choice.choiceFor(agent, choice.NO_CHOICE, last({ base: undefined })).model).toBe('sonnet');
  });

  it('is kept with the time and with what the file said', () => {
    choice.rememberChoice('unimux:a', 'claude', { model: 'haiku', effort: null }, file);
    expect(store.getS().settings.agentMode.lastChoice['unimux:a']).toEqual({ provider: 'claude', model: 'haiku', effort: null, at: expect.any(Number), base: file });
    choice.rememberChoice('unimux:unread', 'claude', { model: 'haiku', effort: null }, null);
    expect(store.getS().settings.agentMode.lastChoice['unimux:unread']).toBeUndefined();
  });

  it('drops an effort the next model does not have', () => {
    expect(choice.withModel({ id: 'a', efforts: ['low'] }, 'high')).toEqual({ model: 'a', effort: null });
    expect(choice.withModel({ id: 'a', efforts: ['low'] }, 'low')).toEqual({ model: 'a', effort: 'low' });
  });
});

describe('the picker', () => {
  let count = 0;
  let provider = '';
  const onChange = vi.fn();
  const EFFORT = { efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' };
  const view = (id: string, o: object = {}) => ({ id, displayName: id, status: 'installed', version: '9.0.0', enabled: true, agentReady: true, signedIn: true, installMethods: [], runningSessions: 0, ...o });
  const list = (o: object, ...rows: ModelInfo[]) => models.mockResolvedValue({ source: 'live', models: rows, ...o });
  const show = async (o: object = {}) => {
    mounted = await mount(React.createElement(Picker, { form: 'pill', provider, choice: { model: null, effort: null }, onChange, ...o }));
    await click(q('chat-model'));
    await settle();
  };
  const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => [o.textContent, o.getAttribute('aria-selected') === 'true']);

  beforeEach(() => {
    // Lists are kept for the whole window, so each test has a provider of its own.
    provider = `custom-${++count}`;
    onChange.mockReset();
    models.mockReset();
    ready.noteProviderViews([view(provider)]);
  });

  it('shows the model that runs and its effort, and the levels only where the provider lists them', async () => {
    list({}, { id: 'a', label: 'Alpha', default: true, ...EFFORT }, { id: 'b', label: 'Beta' });
    await show();
    expect([q('chat-model').textContent, q('chat-model').getAttribute('aria-label')]).toEqual(['AlphaMedium', 'Model: Alpha, effort: Medium']);
    expect(options()).toEqual([['Alphadefault', true], ['Beta', false]]);
    expect(q('model-effort')).not.toBeNull();
    expect(q('model-search')).toBeNull();
    expect(await axeViolations(document.body)).toEqual([]);
    await click(q('model-option-b'));
    expect(onChange).toHaveBeenLastCalledWith({ model: 'b', effort: null }, provider);
    expect(q('model-picker')).not.toBeNull();
    await mounted!.rerender(React.createElement(Picker, { form: 'pill', provider, choice: { model: 'b', effort: 'high' }, onChange }));
    expect([q('chat-model').textContent, q('model-effort')]).toEqual(['Beta', null]);
  });

  it('keeps a saved model that the list lost', async () => {
    list({}, { id: 'a', label: 'Alpha', default: true });
    await show({ choice: { model: 'gone', effort: null } });
    expect(options()).toEqual([['gonenot in the list', true], ['Alphadefault', false]]);
    expect(q('chat-model').textContent).toBe('gone');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('is run with the keyboard: a long list by its search', async () => {
    list({}, ...Array.from({ length: 9 }, (_, i) => ({ id: `m${i}`, label: `Model ${i}` })));
    await show();
    const search = q('model-search').querySelector('input') ?? q('model-search') as HTMLInputElement;
    expect([document.activeElement, search.getAttribute('role')]).toEqual([search, 'combobox']);
    await press(search, 'ArrowDown');
    await press(search, 'ArrowDown');
    expect(document.getElementById(search.getAttribute('aria-activedescendant')!)!.textContent).toBe('Model 2');
    await typeInto(search, 'model 7');
    expect(options()).toEqual([['Model 7', false]]);
    await press(search, 'Enter');
    expect(onChange).toHaveBeenLastCalledWith({ model: 'm7', effort: null }, provider);
    expect([q('model-picker'), document.activeElement]).toEqual([null, q('chat-model')]);
  });

  it('takes the name of a model where the provider lists none, and tries again', async () => {
    list({ source: 'none', problem: 'failed' });
    await show();
    expect(q('chat-model').textContent).toBe('Default model');
    expect(q('model-note').textContent).toContain('Try again');
    await typeInto(q('model-search').querySelector('input') ?? q('model-search') as HTMLInputElement, 'my-model');
    await click(q('model-typed'));
    expect(onChange).toHaveBeenLastCalledWith({ model: 'my-model', effort: null }, provider);
    await typeInto(q('model-search').querySelector('input') ?? q('model-search') as HTMLInputElement, '');
    list({}, { id: 'a', label: 'Alpha' });
    await click(q('model-retry'));
    await settle();
    expect(models).toHaveBeenLastCalledWith(provider, { refresh: true });
    expect([options(), q('model-note')]).toEqual([[['Alpha', false]], null]);
  });

  it('says what the sign-in is for where the models are known without one', async () => {
    ready.noteProviderViews([view(provider, { signedIn: false })]);
    list({}, { id: 'a', label: 'Alpha' });
    await show();
    expect([options().length, q('model-note').querySelector('span')!.textContent]).toEqual([1, `Sign in to ${provider} to start.`]);
  });

  it('has the free models of OpenCode first and marked, and the sign-in below them only as an offer', async () => {
    provider = 'opencode';
    ready.noteProviderViews([view(provider, { signedIn: null })]);
    const free: ModelInfo[] = [{ id: 'opencode/big-pickle', label: 'Big Pickle', free: true, default: true }, { id: 'opencode/flint-free', label: 'Flint', free: true }];
    const paid: ModelInfo = { id: 'opencode/claude-opus-5-6', label: 'Claude Opus 5.6' };
    list({}, ...free);
    await show();
    expect(options()).toEqual([['Big PickleFree', true], ['FlintFree', false]]);
    expect([q('model-note'), q('model-more').textContent]).toEqual([null, 'Sign in to add the paid models.Sign in']);
    expect(await axeViolations(document.body)).toEqual([]);
    await click(q('model-more-sign-in'));
    expect(store.getUi().modal).toMatchObject({ kind: 'providerSignIn', provider });
    await act(async () => store.setUi({ modal: null }));
    // With an account the others are there as well.
    list({}, paid, ...free);
    await emit('providers:signin', { provider, phase: 'done' });
    await settle();
    expect(options().map(([name]) => name)).toEqual(['Big PickleFree', 'FlintFree', 'Claude Opus 5.6']);
    expect(q('model-more')).toBeNull();
  });

  it('keeps the provider of the chat in the rail, also one that was turned off', async () => {
    const tabs = () => [...document.querySelectorAll('[role="tab"]')].map((tab) => [(tab as HTMLElement).dataset.provider, tab.getAttribute('aria-selected'), (tab as HTMLElement).tabIndex]);
    ready.noteProviderViews([view('claude'), view(provider)]);
    list({}, { id: 'a', label: 'Alpha' });
    await show({ offers: () => true });
    expect(tabs()).toEqual([['claude', 'false', -1], [provider, 'true', 0]]);
    await act(async () => ready.noteProviderViews([view('claude'), view(provider, { enabled: false })]));
    expect(tabs()).toEqual([[provider, 'true', 0], ['claude', 'false', -1]]);
    await click(q('model-provider-claude'));
    await settle();
    await click(q(`model-provider-${provider}`));
    expect(tabs()[0]).toEqual([provider, 'true', 0]);
  });

  it('offers the sign-in in place of the list, and reads it again after one', async () => {
    ready.noteProviderViews([view(provider, { signedIn: false })]);
    list({ source: 'none' });
    await show();
    expect(q('model-sign-in').textContent).toBe('Sign in');
    list({}, { id: 'a', label: 'Alpha' });
    await act(async () => ready.noteProviderViews([view(provider)]));
    await emit('auth:state', { status: 'success' });
    expect([options(), q('model-sign-in')]).toEqual([[['Alpha', false]], null]);
  });

  it('asks the program for its list only while it is open', async () => {
    models.mockResolvedValue({ source: 'known', models: [{ id: 'a', label: 'Alpha' }] });
    mounted = await mount(React.createElement(Picker, { form: 'pill', provider, choice: { model: null, effort: null }, onChange }));
    expect(models.mock.calls).toEqual([[provider, undefined]]);
    await click(q('chat-model'));
    expect(models).toHaveBeenLastCalledWith(provider, { refresh: true });
    const before = models.mock.calls.length;
    await press(q('model-picker'), 'Escape');
    await emit('auth:state', { status: 'success' });
    expect(models).toHaveBeenCalledTimes(before);
  });

  it('says the real model of a chat that has not begun, and asks for it once at the side', async () => {
    const aliases = { source: 'known', models: [{ id: 'default', label: 'Default', default: true }, { id: 'opus', label: 'Opus' }] };
    let isKnown = false;
    models.mockImplementation(async (_: string, options?: { ifUnknown?: boolean }) => {
      if (options?.ifUnknown) isKnown = true;
      return isKnown ? { source: 'live', models: [{ id: 'default', label: 'Default', default: true }, { id: 'opus', label: 'Opus 5.6', default: true }] } : aliases;
    });
    ready.noteProviderViews([view(provider, { signedIn: false })]);
    mounted = await mount(React.createElement(Picker, { form: 'pill', provider, choice: { model: null, effort: null }, isNew: true, canReset: true, onChange }));
    await settle();
    // Nothing can run yet, so nothing is started.
    expect([q('chat-model').textContent, models.mock.calls]).toEqual(['Default model', [[provider, undefined]]]);
    await act(async () => ready.noteProviderViews([view(provider)]));
    await settle();
    expect([q('chat-model').textContent, models.mock.calls.slice(1)]).toEqual(['Opus 5.6', [[provider, { ifUnknown: true }]]]);
    await click(q('chat-model'));
    await settle();
    expect(options()).toEqual([['Default model (Opus 5.6)', true], ['Opus 5.6default', false]]);
    // Somebody else is signed in: the models are asked for again.
    isKnown = false;
    const before = models.mock.calls.length;
    await press(q('model-picker'), 'Escape');
    await emit('chat:models', { provider });
    await settle();
    expect(models.mock.calls.slice(before)).toEqual([[provider, undefined], [provider, { ifUnknown: true }]]);
  });

  it('asks again when another account took the place of one whose list was a saved one', async () => {
    const row = (label: string, isDefault = true) => ({ id: 'opus', label, default: isDefault });
    let account = 'one';
    let hasTold = true;
    models.mockImplementation(async (_: string, options?: { ifUnknown?: boolean }) => {
      if (options?.ifUnknown) hasTold = true;
      return hasTold ? { source: 'saved', models: [row(account === 'one' ? 'Opus 5.6' : 'Opus 5.5')] } : { source: 'known', models: [row('Opus', false)] };
    });
    mounted = await mount(React.createElement(Picker, { form: 'pill', provider, choice: { model: null, effort: null }, isNew: true, onChange }));
    await settle();
    expect(q('chat-model').textContent).toBe('Opus 5.6');
    const before = models.mock.calls.length;
    account = 'two';
    hasTold = false;
    await emit('chat:models', { provider });
    await settle();
    expect(q('chat-model').textContent).toBe('Opus 5.5');
    await settle();
    expect(models.mock.calls.slice(before)).toEqual([[provider, undefined], [provider, { ifUnknown: true }]]);
  });

  it('looks again for the next chat: the default may have changed in the settings of the program', async () => {
    let own = 'Opus 5.6';
    models.mockImplementation(async () => ({ source: 'saved', models: [{ id: 'own', label: own, default: true }] }));
    const picker = (chatKey: string) => React.createElement(Picker, { form: 'pill', provider, choice: { model: null, effort: null }, isNew: true, chatKey, onChange });
    mounted = await mount(picker('one'));
    await settle();
    own = 'Sonnet 5.6';
    await mounted!.rerender(picker('two'));
    await settle();
    expect(q('chat-model').textContent).toBe('Sonnet 5.6');
    expect(models.mock.calls.slice(-2)).toEqual([[provider, undefined], [provider, { ifUnknown: true }]]);
  });

  it('says the model that the settings of the project name, only in that project', async () => {
    const rows = [{ id: 'opus', label: 'Opus 5.6', default: true }, { id: 'sonnet', label: 'Sonnet 5.6' }];
    models.mockImplementation(async (_: string, options?: { projectId?: string }) => ({ source: 'live', models: rows, ...(options?.projectId === 'own' && { projectModel: 'sonnet' }) }));
    const picker = (projectId: string, model: string | null = null) => React.createElement(Picker, { form: 'pill', provider, choice: { model, effort: null }, isNew: true, projectId, canReset: true, onChange });
    mounted = await mount(picker('own'));
    await settle();
    expect(q('chat-model').textContent).toBe('Sonnet 5.6');
    await click(q('chat-model'));
    await settle();
    expect(options()[0]).toEqual(['Default model (Sonnet 5.6)', true]);
    await press(q('model-picker'), 'Escape');
    await mounted!.rerender(picker('own', 'opus'));
    expect(q('chat-model').textContent).toBe('Opus 5.6');
    await mounted!.rerender(picker('other'));
    await settle();
    expect(q('chat-model').textContent).toBe('Opus 5.6');
  });

  it('reads the list again when the program was updated', async () => {
    list({}, { id: 'opus', label: 'Opus 5.6', default: true });
    mounted = await mount(React.createElement(Picker, { form: 'pill', provider, choice: { model: null, effort: null }, isNew: true, onChange }));
    await settle();
    list({ source: 'saved' }, { id: 'opus', label: 'Opus 5.6', default: true });
    await act(async () => ready.noteProviderViews([view(provider, { version: '9.1.0' })]));
    await settle();
    expect(models.mock.calls).toEqual([[provider, undefined], [provider, undefined], [provider, { ifUnknown: true }]]);
  });

  it('does not ask again at the side for a list that could not be had', async () => {
    list({ source: 'known', problem: 'failed' }, { id: 'opus', label: 'Opus' });
    mounted = await mount(React.createElement(Picker, { form: 'pill', provider, choice: { model: null, effort: null }, isNew: true, onChange }));
    await settle();
    await settle();
    expect(models.mock.calls).toEqual([[provider, undefined], [provider, { ifUnknown: true }]]);
  });

  it('drops an old answer that comes after a newer one', async () => {
    let old = (_: object) => {};
    models.mockReturnValueOnce(new Promise((resolve) => { old = resolve; }));
    const first = lists.readModels(provider);
    list({}, { id: 'new', label: 'New' });
    await lists.readModels(provider, { refresh: true });
    old({ source: 'known', models: [{ id: 'old', label: 'Old' }] });
    await first;
    await show();
    expect(options()).toEqual([['New', false]]);
  });
});
