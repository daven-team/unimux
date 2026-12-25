// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatErrorText, failureText, needsProviderSettings } from '../src/renderer/src/agent/chatErrors';
import { claudeUsesApiKey, lastTurn, modelChoices, permissionChoices, permissionNote, shouldShowClaudeNotice, visibleModels } from '../src/renderer/src/agent/headerLogic';
import { agentTransportOf } from '../src/renderer/src/agent/composerLogic';
import { chatWire } from '../src/renderer/src/agent/wire';
import { translate } from '../src/shared/i18n';
import type { ThreadEvent } from '../src/shared/chatEvents';
import { axeViolations, blur, mount, press, typeInto, type Mounted } from './helpers/dom';

describe('chat header', () => {
  it('hides hidden models', () => {
    expect(visibleModels([{ id: 'a', label: 'A' }, { id: 'b', label: 'B', hidden: true }, { id: 'c', label: 'C' }], ['c']).map((m) => m.id)).toEqual(['a']);
  });
  it('keeps the chosen model on the list, and offers "default" only once', () => {
    const models = [{ id: 'default', label: 'Default', default: true }, { id: 'a', label: 'A' }, { id: 'b', label: 'B' }];
    expect(modelChoices(models, ['b'], null).map((m) => m.id)).toEqual(['a']);
    expect(modelChoices(models, ['b'], 'b').map((m) => m.label)).toEqual(['A', 'B']);
    expect(modelChoices(models, undefined, 'gone')).toContainEqual({ id: 'gone', label: 'gone' });
    expect(modelChoices([], undefined, null)).toEqual([]);
  });
  it('offers three permission levels', () => {
    expect(permissionChoices()).toEqual([
      { value: 'ask', label: 'Pytaj' }, { value: 'auto', label: 'Automatycznie w projekcie' }, { value: 'full', label: 'Pełny dostęp' },
    ]);
  });
  it('says of each level what it allows with the provider at hand', () => {
    const notes = (provider: string) => permissionChoices().map(({ value }) => translate('en', permissionNote(agentTransportOf(provider), value), { provider: 'X' }));
    const anything = 'Changes files and runs commands without asking, also outside the project.';
    expect(notes('claude')).toEqual(['Asks before it changes files and before most commands.', 'Changes project files without asking, asks before most commands.', anything]);
    // Codex never asks about its own folder, and above "Ask" about nothing.
    expect(notes('codex')).toEqual([expect.stringMatching(/^Works in the project folder without asking, asks before/), expect.stringMatching(/^Never asks/), anything]);
    // Pi has no such question at any level.
    expect(notes('pi')).toEqual([...Array(2).fill('X does not ask for approval: this thread runs with full access.'), anything]);
    // What the modes of the others allow is up to them.
    for (const other of ['gemini', 'custom-mine']) expect(notes(other)).toEqual([expect.stringContaining('its own rules'), expect.stringContaining('if it has such a mode'), expect.stringContaining('if it has such a mode')]);
  });
  it('shows the Claude notice once, only for a subscription sign-in', () => {
    const base = { seen: undefined, provider: 'claude', sessionReady: true, usesApiKey: false };
    expect(shouldShowClaudeNotice(base)).toBe(true);
    expect(shouldShowClaudeNotice({ ...base, seen: true })).toBe(false);
    expect(shouldShowClaudeNotice({ ...base, usesApiKey: true })).toBe(false);
    expect(shouldShowClaudeNotice({ ...base, provider: 'codex' })).toBe(false);
    expect(shouldShowClaudeNotice({ ...base, sessionReady: false })).toBe(false);
    expect(claudeUsesApiKey(['ANTHROPIC_API_KEY'], undefined)).toBe(true);
    expect(claudeUsesApiKey(['OTHER'], [{ name: 'ANTHROPIC_AUTH_TOKEN', value: 'x' }])).toBe(true);
    expect(claudeUsesApiKey([], [{ name: 'ANTHROPIC_AUTH_TOKEN', value: '' }])).toBe(false);
  });
  it('has a text for every error of the service', () => {
    expect(translate('en', chatErrorText('capReached'))).toBe('Live session limit reached');
    // The service's own key says more than the code; one this version does not know falls back to it.
    const key = 'Ten agent ma już 50 otwartych wątków. Zarchiwizuj nieużywany, aby otworzyć następny.';
    expect(translate('en', failureText({ code: 'capReached', key }))).toBe('This agent already has 50 open threads. Archive an unused one to open another.');
    expect(translate('en', failureText({ code: 'capReached', key: 'nowy klucz' }))).toBe('Live session limit reached');
    expect(translate('en', chatErrorText('ownedElsewhere'))).toBe('This conversation is open in a terminal');
    expect(chatErrorText('a newer one' as never)).toBe('Coś poszło nie tak');
    expect((['signedOut', 'notInstalled', 'versionBlocked', 'versionTooOld'] as const).every(needsProviderSettings)).toBe(true);
    expect((['busy', 'failed', 'refused', 'capReached'] as const).some(needsProviderSettings)).toBe(false);
  });
});

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let store: any; let ui: any; let directory: any; let Header: any; let Notice: any; let hosts: any; let toastRows: any;
let mounted: Mounted;
let count = 0;
let id = '';
let seq = 0;
const models = vi.fn(); const setModel = vi.fn(); const setPermission = vi.fn(); const rename = vi.fn(); const diagnostics = vi.fn(); const archive = vi.fn();
const secretNames = vi.fn(); const openExternal = vi.fn(); const clipboardWrite = vi.fn();

const caps = { steer: true, interrupt: true, resume: true, fork: true, models: true, approvals: true, usage: true, limits: true, setMode: false };
const thread = (o: object = {}) => ({ id, agentRef: 'builtin:claude', projectId: 'p', cwd: 'C:/p', title: 'Prices', titleSource: 'auto', provider: 'claude', model: null, permission: 'ask', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false, ...o });
const ready = (o: object = {}): ThreadEvent => ({ type: 'sessionReady', providerSessionId: 's', model: null, cwd: 'C:/p', capabilities: { ...caps, ...o } });
const turn = (n: number): ThreadEvent[] => [
  { type: 'turnStarted', turnId: `t${n}`, origin: 'user' }, { type: 'userMessage', itemId: `t${n}:0`, text: 'hi', attachments: [] },
];
const feed = async (...events: ThreadEvent[]) => {
  chatWire().push({ seq: ++seq, threads: [{ threadId: id, events }] });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
};
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const pick = async (trigger: string, option: string) => { await click(q(trigger)); await click(q(option)); };
const show = async (o: object = {}, draft: object | null = null) => {
  const t = draft ? null : thread(o);
  await mounted.rerender(React.createElement('div', null, React.createElement(Header, { thread: t, draft }), t && React.createElement(Notice, { thread: t }), ...hosts()));
};

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32', on: () => () => undefined, openExternal, clipboardWrite,
      chat: { models, setModel, setPermission, rename, diagnostics, archive, visible: () => undefined, read: async (threadId: string) => ({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false, wireSeq: 0 } }) },
      providers: { secretNames },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  React = await import('react');
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  store = await load('store');
  ui = await load('agent/agentUi');
  directory = await load('agent/agentDirectory');
  ({ ChatHeader: Header } = await load('agent/ChatHeader'));
  ({ AgentModeNotice: Notice } = await load('agent/AgentModeNotice'));
  const [{ ContextMenuHost }, { ConfirmHost }, toasts] = await Promise.all([load('ui/ContextMenu'), load('ui/ConfirmDialog'), load('ui/Toast')]);
  hosts = () => [ContextMenuHost, ConfirmHost].map((host: any, key: number) => React.createElement(host, { key }));
  toastRows = toasts.toastRows;
});

beforeEach(async () => {
  id = `h${++count}`;
  for (const f of [setModel, setPermission, rename, archive]) f.mockReset().mockResolvedValue({ ok: true });
  for (const f of [openExternal, clipboardWrite, diagnostics]) f.mockReset();
  models.mockReset().mockResolvedValue({ source: 'known', models: [{ id: 'default', label: 'Default', default: true }, { id: 'big', label: 'Big' }, { id: 'small', label: 'Small' }] });
  secretNames.mockReset().mockResolvedValue([]);
  directory.setCatalogAgents([]);
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en', agentModeNoticeSeen: undefined, providers: undefined } }));
  mounted = await mount(React.createElement('div'));
  await chatWire().setVisible(id);
});
afterEach(() => mounted.unmount());

describe('header of a thread', () => {
  it('names the agent and the thread, without a chip that repeats the agent', async () => {
    await show({ costUsd: 1.84 });
    expect(q('chat-header').textContent).toContain('Claude');
    expect(q('chat-header').querySelector('h2')!.textContent).toBe('Prices');
    expect(q('chat-header').querySelector('.ui-chip')).toBeNull();
    expect(q('chat-cost').textContent).toBe('$1.84');
    expect(await axeViolations(q('chat-header'))).toEqual([]);
    await act(async () => directory.setCatalogAgents([{ agentRef: 'project:p:rev', name: 'Reviewer', provider: 'claude', color: '#ff00ff', face: 'cat', builtin: false, ready: true }]));
    await show({ agentRef: 'project:p:rev' });
    expect(q('chat-cost')).toBeNull();
    expect([...q('chat-header').querySelectorAll('.ui-chip')].map((c) => c.textContent)).toEqual(['Claude Code']);
  });

  it('shows the face of an own agent and what it does', async () => {
    await act(async () => directory.setCatalogAgents([{ agentRef: 'project:p:rev', name: 'Reviewer', provider: 'claude', color: '#a9a4f0', face: 'owl', job: 'Reads changes', builtin: false, ready: true }]));
    await show({ agentRef: 'project:p:rev' });
    expect(q('chat-header').querySelector('[data-agent-icon]')!.getAttribute('data-agent-icon')).toBe('owl');
    expect(q('chat-agent-job').textContent).toBe('Reads changes');
    expect(await axeViolations(q('chat-header'))).toEqual([]);
    await show();
    expect(q('chat-agent-job')).toBeNull();
  });

  it('offers the models the provider lists, and says when a change waits for the next turn', async () => {
    store.update((s: any) => ({ ...s, settings: { ...s.settings, providers: { claude: { hiddenModels: ['small'] } } } }));
    await show();
    await feed(ready({ models: false }), ...turn(1), { type: 'turnEnded', turnId: 't1', status: { status: 'completed' }, durationMs: 1 });
    await click(q('chat-model'));
    expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(['Default', 'Big']);
    await click(q('select-option-big'));
    expect(setModel).toHaveBeenLastCalledWith(id, { model: 'big', effort: null });
    expect(q('chat-next-turn').textContent).toBe('Applies from the next turn');
    await feed(...turn(2));
    expect(q('chat-next-turn')).toBeNull();
    await show({ model: 'big' });
    await pick('chat-model', 'select-option-');
    expect(setModel).toHaveBeenLastCalledWith(id, { model: null, effort: null });
  });

  it('says nothing about a switch the provider makes at once, and tells about a refused one', async () => {
    await show();
    await feed(ready());
    await pick('chat-model', 'select-option-big');
    expect(q('chat-next-turn')).toBeNull();
    setModel.mockResolvedValue({ ok: false, code: 'busy' });
    await pick('chat-model', 'select-option-small');
    expect(toastRows().at(-1)).toMatchObject({ tone: 'danger', text: 'The agent is busy' });
  });

  it('has no model list for a provider that reports none', async () => {
    models.mockResolvedValue({ source: 'none', models: [] });
    await show({ provider: 'gemini', agentRef: 'builtin:gemini' });
    expect(q('chat-model')).toBeNull();
    await show({ provider: 'gemini', agentRef: 'builtin:gemini', model: 'their-model' });
    expect(q('chat-model').textContent).toBe('their-model');
  });

  it('tells what the two buttons are, and what each choice means', async () => {
    await show({ model: 'big' });
    expect([q('chat-model').getAttribute('aria-label'), q('chat-model').title]).toEqual(['Model: Big', 'Model: Big']);
    await click(q('chat-model'));
    expect(q('select-popup').querySelector('.ui-select__heading')!.textContent).toBe('The model the agent uses');
    expect(q('select-popup').getAttribute('aria-label')).toBe('The model the agent uses');
    expect(await axeViolations(q('select-popup'))).toEqual([]);
    await press(q('select-popup'), 'Escape');
    await show();
    expect(q('chat-model').title).toBe('Model: Default');
    expect(q('chat-permission').getAttribute('aria-label')).toBe('Permissions: Ask');
    expect(q('chat-permission').title).toBe('Permissions: Ask\nAsks before it changes files and before most commands.');
    await click(q('chat-permission'));
    expect(q('context-menu-header').textContent).toBe('What the agent may do without asking');
    const auto = q('chat-permission-auto');
    const named = (attribute: string) => document.getElementById(auto.getAttribute(attribute)!)!.textContent;
    expect([named('aria-labelledby'), named('aria-describedby')]).toEqual(['Auto in project', 'Changes project files without asking, asks before most commands.']);
    expect(await axeViolations(q('context-menu'))).toEqual([]);
    await press(document.activeElement!, 'Escape');
  });

  it('asks before full access', async () => {
    await show();
    await feed(ready());
    await pick('chat-permission', 'chat-permission-full');
    expect(q('dialog-confirm').textContent).toContain('without asking, also outside the project');
    // A second Enter says no: the warning was not read yet.
    expect(document.activeElement).toBe(q('confirm-cancel'));
    await click(q('confirm-cancel'));
    expect(setPermission).not.toHaveBeenCalled();
    await pick('chat-permission', 'chat-permission-full');
    await click(q('confirm-ok'));
    expect(setPermission.mock.calls).toEqual([[id, 'full']]);
    expect(q('chat-next-turn')).not.toBeNull();
    await show({ permission: 'full' });
    expect(q('chat-permission').textContent).toBe('Full access');
    await pick('chat-permission', 'chat-permission-auto');
    expect(q('dialog-confirm')).toBeNull();
    expect(setPermission).toHaveBeenLastCalledWith(id, 'auto');
  });

  it('renames the thread in place', async () => {
    await show();
    const open = async () => { await pick('chat-header-menu', 'chat-rename'); return q('chat-rename-field') as HTMLInputElement; };
    let field = await open();
    expect(field.value).toBe('Prices');
    await typeInto(field, 'x');
    await press(field, 'Escape');
    expect(q('chat-rename-field')).toBeNull();
    await typeInto(field = await open(), '   ');
    await press(field, 'Enter');
    expect(rename).not.toHaveBeenCalled();
    await typeInto(field = await open(), ' New name ');
    await press(field, 'Enter');
    await typeInto(field = await open(), 'Left');
    await blur(field);
    expect(rename.mock.calls).toEqual([[id, 'New name'], [id, 'Left']]);
  });

  it('copies the diagnostics', async () => {
    diagnostics.mockResolvedValue('provider: claude');
    await show();
    await pick('chat-header-menu', 'chat-diagnostics');
    expect(diagnostics).toHaveBeenCalledWith(id);
    expect(clipboardWrite).toHaveBeenCalledWith('provider: claude');
  });

  it('puts a request for a skill or an agent into an empty composer', async () => {
    const { changeContent } = await import('../src/renderer/src/agent/composerContent');
    const seed = () => ui.useAgentUi.getState().composerSeed;
    const isOffered = async (testId: string) => {
      await click(q('chat-header-menu'));
      const el = q(testId);
      const answer = el && (el as HTMLButtonElement).getAttribute('aria-disabled') !== 'true' && !(el as HTMLButtonElement).disabled;
      await press(document.activeElement!, 'Escape');
      return answer;
    };
    await show();
    expect(await isOffered('chat-save-skill')).toBe(false);
    await feed(...turn(1));
    await pick('chat-header-menu', 'chat-save-skill');
    expect(seed()).toMatchObject({ key: id, text: expect.stringMatching(/skills tool of the unimux server.*No dates, keys, passwords.*in this project/s) });
    await pick('chat-header-menu', 'chat-make-agent');
    expect(seed().text).toMatch(/agents tool of the unimux server.*permission “Ask”/s);
    ui.useAgentUi.setState({ composerSeed: null });
    changeContent(id, { text: 'begun' });
    expect(await isOffered('chat-make-agent')).toBe(false);
    changeContent(id, { text: '', attachments: [{ kind: 'image', path: 'a', mime: null }] });
    expect(await isOffered('chat-make-agent')).toBe(false);
    changeContent(id, { attachments: [] });
    expect(await isOffered('chat-make-agent')).toBe(true);
    await show({ archived: true });
    expect(await isOffered('chat-make-agent')).toBe(false);
    // Its agents get no unimux tools.
    await show({ provider: 'pi', agentRef: 'builtin:pi' });
    expect(await isOffered('chat-make-agent')).toBeNull();
  });

  it('archives the thread and brings it back', async () => {
    await show();
    await pick('chat-header-menu', 'chat-archive');
    await show({ archived: true });
    await click(q('chat-header-menu'));
    expect(q('chat-archive').textContent).toContain('Restore');
    await click(q('chat-archive'));
    expect(archive.mock.calls).toEqual([[id, true], [id, false]]);
  });
});

describe('header of a draft', () => {
  it('keeps the choices in the draft', async () => {
    const draft = () => ui.useAgentUi.getState().draft;
    ui.useAgentUi.setState({ draft: { agentRef: 'builtin:claude', projectId: 'p', model: null, permission: 'ask' } });
    await show({}, draft());
    expect(q('chat-header-menu')).toBeNull();
    await pick('chat-model', 'select-option-big');
    await show({}, draft());
    await pick('chat-permission', 'chat-permission-auto');
    expect(draft()).toMatchObject({ model: 'big', permission: 'auto' });
    expect([setModel.mock.calls, setPermission.mock.calls]).toEqual([[], []]);
    ui.useAgentUi.setState({ draft: null });
  });

  it('takes the level of a file that is read after the draft was opened', async () => {
    const start = vi.fn(async (_request: object) => ({ ok: false, code: 'failed' }));
    Object.assign(window.mc.chat, { start });
    store.update((s: any) => ({ ...s, settings: { ...s.settings, agentMode: { ...s.settings.agentMode, defaultPermission: 'auto' } } }));
    const draft = () => ui.useAgentUi.getState().draft;
    ui.openDraft('unimux:careful', 'p');
    await show({}, draft());
    expect(q('chat-permission')).toBeNull();
    await act(async () => directory.setCatalogAgents([{ agentRef: 'unimux:careful', name: 'careful', provider: 'claude', color: '#a9a4f0', face: 'cat', builtin: false, ready: true, scope: 'unimux', permission: 'ask' }]));
    expect(q('chat-permission').textContent).toContain('Ask');
    await expect(ui.startFromDraft(draft(), { text: 'hi', attachments: [] })).rejects.toThrow();
    expect(start.mock.calls[0][0]).toMatchObject({ agentRef: 'unimux:careful', permission: undefined });
    await pick('chat-permission', 'chat-permission-auto');
    await expect(ui.startFromDraft(draft(), { text: 'hi', attachments: [] })).rejects.toThrow();
    expect(start.mock.calls[1][0]).toMatchObject({ permission: 'auto' });
    await act(async () => directory.setCatalogAgents([]));
    ui.useAgentUi.setState({ draft: null });
  });
});

describe('Claude notice', () => {
  it('shows once a session is ready, until it is accepted', async () => {
    await show();
    expect(q('agent-notice')).toBeNull();
    await feed(ready());
    expect(q('agent-notice').textContent).toContain('an API key avoids the question');
    expect(await axeViolations(q('agent-notice'))).toEqual([]);
    await click(q('agent-notice-more'));
    expect(openExternal).toHaveBeenCalledWith('https://www.anthropic.com/legal/consumer-terms');
    await click(q('agent-notice-ok'));
    expect(store.getS().settings.agentModeNoticeSeen).toBe(true);
    expect(q('agent-notice')).toBeNull();
  });

  it('does not show with an API key, or for another provider', async () => {
    secretNames.mockResolvedValue(['ANTHROPIC_API_KEY']);
    await show();
    await feed(ready());
    expect(q('agent-notice')).toBeNull();
    secretNames.mockClear();
    await show({ provider: 'codex', agentRef: 'builtin:codex' });
    expect(q('agent-notice')).toBeNull();
    expect(secretNames).not.toHaveBeenCalled();
  });
});

it('knows the turn that started last', async () => {
  await show();
  const model = () => chatWire().store(id).get();
  expect(lastTurn(model())).toBeNull();
  await feed(ready(), ...turn(1), ...turn(2));
  expect(lastTurn(model())).toBe('t2');
});
