// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatErrorText, failureText } from '../src/renderer/src/agent/chatErrors';
import { claudeUsesApiKey, isNoticeDue, lastTurn, modelChoices, permissionChoices, permissionNote } from '../src/renderer/src/agent/headerLogic';
import { agentTransportOf } from '../src/renderer/src/agent/composerLogic';
import { chatWire } from '../src/renderer/src/agent/wire';
import { translate } from '../src/shared/i18n';
import type { ThreadEvent } from '../src/shared/chatEvents';
import { axeViolations, blur, mount, press, typeInto, type Mounted } from './helpers/dom';
import { loadInOrder } from './helpers/load';

describe('chat header', () => {
  it('keeps the chosen model on the list, and offers "default" only once', () => {
    const models = [{ id: 'default', label: 'Default', default: true }, { id: 'a', label: 'A' }, { id: 'b', label: 'B', hidden: true }];
    expect(modelChoices(models, null).map((m) => m.id)).toEqual(['a']);
    expect(modelChoices(models, 'b').map((m) => m.label)).toEqual(['A', 'B']);
    expect(modelChoices(models, 'gone')).toContainEqual({ id: 'gone', label: 'gone' });
    expect(modelChoices([], null)).toEqual([]);
  });
  it('offers three permission levels', () => {
    expect(permissionChoices()).toEqual([
      { value: 'ask', label: 'Pyta' }, { value: 'auto', label: 'Auto' }, { value: 'full', label: 'Pełny dostęp' },
    ]);
  });
  it('says of each level what it allows with the provider at hand', () => {
    const notes = (provider: string) => permissionChoices().map(({ value }) => translate('en', permissionNote(agentTransportOf(provider), value), { provider: 'X' }));
    const anything = 'Changes files and runs commands without asking, also outside the project.';
    const auto = 'Works in the project without asking, also when it deletes files. Asks before it publishes, pushes or leaves the project.';
    for (const own of ['claude', 'codex']) expect(notes(own)).toEqual(['Asks before it changes files and before most commands.', auto, anything]);
    // Pi has no such question at any level.
    expect(notes('pi')).toEqual([...Array(2).fill('X does not ask for approval: this chat runs with full access.'), anything]);
    // What the others ask about by themselves is up to them; unimux answers for the user at the level Auto.
    for (const other of ['gemini', 'custom-mine']) expect(notes(other)).toEqual([expect.stringContaining('its own rules'), auto, expect.stringContaining('if it has such a mode')]);
  });
  it('says once how Claude is used, only for a subscription sign-in', () => {
    const base = { seen: undefined, provider: 'claude', usesApiKey: false };
    expect(isNoticeDue(base)).toBe(true);
    expect(isNoticeDue({ ...base, seen: true })).toBe(false);
    expect(isNoticeDue({ ...base, usesApiKey: true })).toBe(false);
    expect(isNoticeDue({ ...base, provider: 'codex' })).toBe(false);
    expect(claudeUsesApiKey(['ANTHROPIC_API_KEY'], undefined)).toBe(true);
    expect(claudeUsesApiKey(['OTHER'], [{ name: 'ANTHROPIC_AUTH_TOKEN', value: 'x' }])).toBe(true);
    expect(claudeUsesApiKey([], [{ name: 'ANTHROPIC_AUTH_TOKEN', value: '' }])).toBe(false);
    // A cloud account pays, unless it is turned off.
    expect(['1', '0'].map((value) => claudeUsesApiKey([], [{ name: 'CLAUDE_CODE_USE_BEDROCK', value }]))).toEqual([true, false]);
  });
  it('has a text for every error of the service', () => {
    expect(translate('en', chatErrorText('capReached'))).toBe('Live session limit reached');
    // The service's own key says more than the code; one this version does not know falls back to it.
    const key = 'Ten agent ma już 50 otwartych czatów. Zarchiwizuj nieużywany, aby otworzyć następny.';
    expect(translate('en', failureText({ code: 'capReached', key }))).toBe('This agent already has 50 open chats. Archive an unused one to open another.');
    expect(translate('en', failureText({ code: 'capReached', key: 'nowy klucz' }))).toBe('Live session limit reached');
    expect(translate('en', chatErrorText('ownedElsewhere'))).toBe('This conversation is open in a terminal');
    expect(chatErrorText('a newer one' as never)).toBe('Coś poszło nie tak');
  });
});

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let store: any; let ui: any; let directory: any; let Header: any; let noteProviderViews: any; let hosts: any; let toastRows: any;
let mounted: Mounted;
let count = 0;
let id = '';
let seq = 0;
const models = vi.fn(); const setModel = vi.fn(); const setPermission = vi.fn(); const rename = vi.fn(); const archive = vi.fn();
const secretNames = vi.fn(); const openExternal = vi.fn(); const clipboardWrite = vi.fn();

const caps = { steer: true, interrupt: true, resume: true, fork: true, models: true, approvals: true, usage: true, limits: true, setMode: false };
const thread = (o: object = {}) => ({ id, agentRef: 'builtin:claude', projectId: 'p', cwd: 'C:/p', title: 'Prices', titleSource: 'auto', provider: 'claude', model: null, permission: 'ask', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false, ...o });
const view = (provider: string, o: object = {}) => ({ id: provider, displayName: provider, status: 'installed', version: '9.0.0', enabled: true, agentReady: true, signedIn: true, runningSessions: 0, ...o });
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
  await mounted.rerender(React.createElement('div', null, React.createElement(Header, { thread: t, draft }), ...hosts()));
};

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32', getUsage: async () => ({ providers: [] }), on: () => () => undefined, openExternal, clipboardWrite,
      chat: { models, setModel, setPermission, rename, archive, visible: () => undefined, read: async (threadId: string) => ({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false, wireSeq: 0 } }) },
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
  ({ noteProviderViews } = await load('agent/providerReady'));
  const [{ ContextMenuHost }, { ConfirmHost }, toasts] = await loadInOrder(load, ['ui/ContextMenu', 'ui/ConfirmDialog', 'ui/Toast']);
  hosts = () => [ContextMenuHost, ConfirmHost].map((host: any, key: number) => React.createElement(host, { key }));
  toastRows = toasts.toastRows;
});

beforeEach(async () => {
  id = `h${++count}`;
  for (const f of [setModel, setPermission, rename, archive]) f.mockReset().mockResolvedValue({ ok: true });
  for (const f of [openExternal, clipboardWrite]) f.mockReset();
  models.mockReset().mockResolvedValue({ source: 'known', models: [{ id: 'default', label: 'Default', default: true }, { id: 'big', label: 'Big' }, { id: 'small', label: 'Small' }] });
  secretNames.mockReset().mockResolvedValue([]);
  directory.setCatalogAgents([]);
  noteProviderViews([]);
  store.update((s: any) => ({
    ...s, projects: [{ ...s.projects[0], id: 'p', name: 'P', path: 'C:\\p', tabs: [], activeTabId: null, archive: [] }], activeProjectId: 'p',
    settings: { ...s.settings, language: 'en', agentMode: undefined, agentModeNoticeSeen: undefined, providers: undefined },
  }));
  mounted = await mount(React.createElement('div'));
  await chatWire().setVisible(id);
});
afterEach(() => mounted.unmount());

describe('header of a thread', () => {
  it('says the name of an agent once when its chat is called the same, as that of a member of a group is', async () => {
    await show({ title: 'Claude Code' });
    expect(q('chat-header').querySelector('h2')!.textContent).toBe('Claude Code');
    await pick('chat-header-menu', 'chat-rename');
    expect((q('chat-rename-field') as HTMLInputElement).value).toBe('Claude Code');
  });

  it('shows the face and the name of any agent, the title of the chat in grey behind it, and nothing technical', async () => {
    await show({ costUsd: 1.84 });
    expect(q('chat-agent').textContent).toBe('Claude Code');
    expect(q('chat-header').querySelector('.ui-work-head__detail')!.textContent).toBe('Prices');
    expect(await axeViolations(q('chat-header'))).toEqual([]);
    const buttons = () => [...q('chat-header').querySelectorAll('button')].map((b) => b.dataset.testid);
    expect(buttons()).toEqual(['chat-agent', 'chat-switch', 'chat-model', 'chat-header-menu']);
    await act(async () => directory.setCatalogAgents([{ agentRef: 'project:p:rev', name: 'Reviewer', provider: 'claude', color: '#ff00ff', face: 'owl', job: 'Reads changes', builtin: false, ready: true }]));
    await show({ agentRef: 'project:p:rev', costUsd: 1.84 });
    expect(q('chat-header').querySelector('[data-agent-icon]')!.getAttribute('data-agent-icon')).toBe('owl');
    expect(q('chat-header').textContent).toBe('ReviewerPricesDefault model');
    expect(buttons()).toEqual(['chat-agent', 'chat-switch', 'chat-model', 'chat-header-menu']);
    // Without a title it says what it is; an agent in a group has no main chat and no threads there.
    await show({ title: '' });
    expect(q('chat-switch').textContent).toBe('New thread');
    await show({ title: '', channelId: 'g' });
    expect(q('chat-header').querySelector('.ui-work-head__detail')).toBeNull();
  });

  it('leads from the chat to the main one, to the threads with news first, to a new one and to all of them', async () => {
    const { noteThread } = await import(/* @vite-ignore */ `${src}agent/threadIndex`);
    const others = Array.from({ length: 9 }, (_, i) => thread({ id: `s${i}`, title: `Thread ${i}`, updatedAt: 100 - i, ...(i === 0 && { status: 'working' }), ...(i === 1 && { waitsForPlace: true }) }));
    await act(async () => { for (const t of [thread({ id: 'main-1', isMain: true, title: 'Prices' }), thread({ id: 'asks', title: 'Asks', needsYou: true, status: 'needsYou' }), ...others]) noteThread(t); });
    const rows = () => [...document.querySelectorAll('[role="menu"] [data-testid^="chat-switch-"]')].map((el) => el.getAttribute('data-testid')!.slice('chat-switch-'.length));
    await show({ id: 'main-1', isMain: true, title: 'Prices', titleSource: 'user' });
    expect(q('chat-switch').textContent).toBe('Main chat · Prices');
    await show({ id: 'main-1', isMain: true, titleSource: 'auto' });
    expect(q('chat-switch').textContent).toBe('Main chat');
    await click(q('chat-switch'));
    // Who needs the user stands before what is newer.
    expect([rows().slice(1, 4), q('chat-switch-s1').textContent]).toEqual([['asks', 's0', 's1'], 'Thread 1Waiting for a free slot']);
    expect([rows()[0], rows()[1], rows().length, rows().slice(-2)]).toEqual(['main', 'asks', 11, ['new', 'all']]);
    expect(q('chat-switch-main').getAttribute('aria-checked')).toBe('true');
    expect(await axeViolations(document.querySelector('[role="menu"]')!)).toEqual([]);
    await click(q('chat-switch-asks'));
    expect(ui.useAgentUi.getState().visibleThreadId).toBe('asks');
    await show({ id: 's8', title: 'Thread 8' });
    await click(q('chat-switch'));
    expect([rows().includes('s8'), rows().length]).toEqual([true, 11]);
    await click(q('chat-switch-new'));
    expect(ui.useAgentUi.getState().draft).toMatchObject({ agentRef: 'builtin:claude', projectId: 'p' });
  });

  it('has the face of the agent do what it does in the conversation or while the user dictates, only in the chat that is meant', async () => {
    const [{ useTalk, NO_TALK }, { useVoice }] = await loadInOrder((file) => import(/* @vite-ignore */ `${src}agent/voice/${file}`), ['talkState', 'voiceState']);
    const { startOfTalk } = await import('../src/shared/voiceTalk');
    const life = () => q('chat-agent').querySelector<HTMLElement>('[data-mood]')!.dataset.mood;
    const talk = (key: string | null, o: object) => act(async () => useTalk.setState({ key, state: { ...startOfTalk('free', 900), isOpen: true, ...o } }));
    await show({ status: 'working' });
    expect(life()).toBe('working');
    await talk(id, { ear: 'hearing' });
    expect(life()).toBe('listening');
    await talk(id, { isWorking: true });
    expect(life()).toBe('thinking');
    await talk(id, { isWorking: true, isReading: true });
    expect(life()).toBe('speaking');
    await talk('another', { isReading: true });
    expect(life()).toBe('working');
    await act(async () => { useTalk.setState(NO_TALK); useVoice.setState({ dictation: id }); });
    expect(life()).toBe('listening');
    await act(async () => useVoice.setState({ dictation: null }));
    expect(life()).toBe('working');
  });

  it('leads back to the chat of the agent that started it', async () => {
    const { noteThread } = await import(/* @vite-ignore */ `${src}agent/threadIndex`);
    await show({ spawn: { byThreadId: 'boss', rootThreadId: 'boss', depth: 1 } });
    expect(q('chat-parent')).toBeNull();
    await act(async () => noteThread({ ...thread(), id: 'boss', agentRef: 'builtin:codex', provider: 'codex', title: 'The plan' }));
    expect([q('chat-parent').textContent, q('chat-parent').getAttribute('aria-label')]).toEqual(['Codex', 'Back to the chat: Codex']);
    // The chat is its own: who it is with comes first. Only a copy of an agent is a part of the chat that started it.
    const first = () => q('chat-header').querySelector('button[data-testid]');
    expect(first()).toBe(q('chat-agent'));
    await show({ agentRef: 'builtin:codex', provider: 'codex', spawn: { byThreadId: 'boss', rootThreadId: 'boss', depth: 1 } });
    expect(first()).toBe(q('chat-parent'));
    // It stays in sight in a narrow head too, not behind a second "...".
    expect(q('chat-header').querySelectorAll('.ui-work-head__folded')).toHaveLength(0);
    await show({ agentRef: 'builtin:codex', provider: 'codex', userWrote: true, spawn: { byThreadId: 'boss', rootThreadId: 'boss', depth: 1 } });
    expect([first(), q('chat-parent') !== null]).toEqual([q('chat-agent'), true]);
    await show({ spawn: { byThreadId: 'boss', rootThreadId: 'boss', depth: 1 } });
    await click(q('chat-parent'));
    expect(ui.useAgentUi.getState().visibleThreadId).toBe('boss');
    ui.useAgentUi.setState({ visibleThreadId: null });
  });

  it('changes the model of this chat, keeps it for the next one, and says once when it counts', async () => {
    const saved = () => store.getS().settings.agentMode?.lastChoice?.['builtin:claude'];
    const next = () => toastRows().find((row: any) => row.text === 'The new model starts with the next message.')?.count ?? 0;
    await show();
    await feed(ready());
    await pick('chat-model', 'model-option-big');
    expect(setModel).toHaveBeenLastCalledWith(id, { model: 'big', effort: null });
    expect(saved()).toEqual({ provider: 'claude', model: 'big', effort: null, at: expect.any(Number), base: { model: null, effort: null } });
    expect(next()).toBe(0);
    await feed(...turn(1));
    await click(q('model-option-small'));
    await click(q('model-option-big'));
    expect(next()).toBe(1);
    expect(q('chat-header').textContent).not.toContain('next message');
    await feed({ type: 'turnEnded', turnId: 't1', status: { status: 'completed' }, durationMs: 1 }, ...turn(2));
    await click(q('model-option-small'));
    expect(next()).toBe(2);
    // One that was refused is not kept.
    setModel.mockResolvedValue({ ok: false, code: 'busy' });
    await click(q('model-option-big'));
    expect(toastRows().at(-1)).toMatchObject({ tone: 'danger', text: 'The agent is busy' });
    expect(saved().model).toBe('small');
    await show({ archived: true });
    expect((q('chat-model') as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers only its own provider once there is a chat', async () => {
    noteProviderViews([view('claude'), view('codex')]);
    await show();
    await click(q('chat-model'));
    expect([q('model-picker').querySelector('[role="listbox"]') !== null, q('model-provider-codex')]).toEqual([true, null]);
  });

  it('starts the main chat over from "...", after a question, and a thread without one; not in a group', async () => {
    const { noteThread } = await import(/* @vite-ignore */ `${src}agent/threadIndex`);
    await act(async () => noteThread(thread({ isMain: true })));
    await show({ isMain: true });
    await pick('chat-header-menu', 'chat-new');
    expect(q('dialog-confirm').textContent).toContain('Start the main chat over?');
    await click(q('confirm-cancel'));
    expect(ui.useAgentUi.getState().draft).toBeNull();
    await show({ channelId: 'g' });
    await click(q('chat-header-menu'));
    expect([q('chat-new'), q('chat-rename') !== null]).toEqual([null, true]);
  });

  it('opens the picker from the row of a model that was refused', async () => {
    const { openModelPicker } = await import(/* @vite-ignore */ `${src}models/ModelPicker`);
    await show();
    await act(async () => openModelPicker('another'));
    expect(q('model-picker')).toBeNull();
    await act(async () => openModelPicker(id));
    expect(q('model-picker')).not.toBeNull();
  });

  it('has the permissions behind "...", and asks before full access', async () => {
    const levels = async () => { await click(q('chat-header-menu')); await click(q('chat-permission')); };
    await show();
    expect(q('chat-full-access')).toBeNull();
    await levels();
    expect(q('chat-permission').textContent).toContain('Permissions: Asks');
    const auto = q('chat-permission-auto');
    const named = (attribute: string) => document.getElementById(auto.getAttribute(attribute)!)!.textContent;
    expect([named('aria-labelledby'), named('aria-describedby')]).toEqual(['Auto', 'Works in the project without asking, also when it deletes files. Asks before it publishes, pushes or leaves the project.']);
    await click(q('chat-permission-full'));
    expect(q('dialog-confirm').textContent).toContain('without asking, also outside the project');
    // A second Enter says no: the warning was not read yet.
    expect(document.activeElement).toBe(q('confirm-cancel'));
    await click(q('confirm-cancel'));
    expect(setPermission).not.toHaveBeenCalled();
    await levels();
    await click(q('chat-permission-full'));
    await click(q('confirm-ok'));
    expect(setPermission.mock.calls).toEqual([[id, 'full']]);
    // It counts for this chat only: nothing of it is kept.
    expect(JSON.stringify(store.getS().settings.agentMode ?? {})).not.toContain('full');
    await show({ permission: 'auto' });
    expect(q('chat-full-access')).toBeNull();
    await show({ permission: 'full' });
    expect([q('chat-full-access').textContent, q('chat-full-access').getAttribute('aria-label')]).toEqual(['Full access', 'Permissions: Full access']);
    await pick('chat-full-access', 'chat-permission-auto');
    expect(q('dialog-confirm')).toBeNull();
    expect(setPermission).toHaveBeenLastCalledWith(id, 'auto');
  });

  it('says that the agent keeps its old permissions until the next message', async () => {
    const told = () => toastRows().find((row: any) => row.text === 'The new permissions start with the next message. To have them now, stop the agent.')?.count ?? 0;
    await show({ permission: 'full' });
    await feed(ready());
    await pick('chat-full-access', 'chat-permission-auto');
    expect(told()).toBe(0);
    await feed(...turn(1));
    await pick('chat-full-access', 'chat-permission-ask');
    await pick('chat-full-access', 'chat-permission-auto');
    expect([setPermission.mock.calls.length, told()]).toEqual([3, 1]);
  });

  it('keeps the model a session took by itself for the chats that have not begun', async () => {
    models.mockResolvedValue({ source: 'known', models: [['default', 'Default'], ['fable', 'Fable'], ['opus', 'Opus']].map(([row, label]) => ({ id: row, label, default: row === 'default' })) });
    const { readModels } = await import(/* @vite-ignore */ `${src}models/useModelList`);
    await act(async () => readModels('claude', true));
    const session = (model: string): ThreadEvent => ({ type: 'sessionReady', providerSessionId: 's', model, cwd: 'C:/p', capabilities: caps });
    const inDraft = async () => {
      await mounted.rerender(React.createElement(Header, { key: 'draft', thread: null, draft: { agentRef: 'builtin:claude', projectId: 'p', model: null, permission: null } }));
      return [q('chat-model').textContent, q('chat-model').getAttribute('aria-label'), q('chat-model').title];
    };
    const inThread = async (model: string, o: object = {}) => {
      id = `h${++count}`;
      await chatWire().setVisible(id);
      await show(o);
      await feed(session(model));
    };
    // One the user chose says nothing about the program.
    await inThread('claude-fable-5', { model: 'fable' });
    expect(await inDraft()).toEqual(['Default model', 'Default model', 'Default model']);
    await inThread('claude-opus-5-6', { updatedAt: 5 });
    // A look at an older chat changes nothing.
    await inThread('claude-opus-5', { updatedAt: 3 });
    expect(await inDraft()).toEqual(['Opus 5.6', 'Model: Opus 5.6', 'Model: Opus 5.6\nclaude-opus-5-6']);
    await click(q('chat-model'));
    expect([...document.querySelectorAll('[role="option"][aria-selected="true"]')].map((o) => o.textContent)).toEqual(['Opus']);
    expect(JSON.parse(localStorage.getItem('unimux.ownModels')!)).toEqual({ claude: { id: 'claude-opus-5-6', at: 5 } });
  });

  it('shows full access of a provider that never asks, and offers no other level', async () => {
    await show({ provider: 'pi', agentRef: 'builtin:pi', permission: 'ask' });
    await click(q('chat-full-access'));
    expect(['ask', 'auto', 'full'].map((level) => q(`chat-permission-${level}`).getAttribute('aria-disabled') === 'true' || (q(`chat-permission-${level}`) as HTMLButtonElement).disabled)).toEqual([true, true, false]);
    await press(document.activeElement!, 'Escape');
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
  const draft = () => ui.useAgentUi.getState().draft;
  const openLevels = () => pick('chat-header-menu', 'chat-permission');
  const level = async (value: string) => { await openLevels(); await click(q(`chat-permission-${value}`)); };
  const last = (ref: string) => store.getS().settings.agentMode?.lastChoice?.[ref];
  afterEach(async () => {
    ui.useAgentUi.setState({ draft: null });
    await act(async () => directory.setCatalogAgents([]));
  });

  it('keeps the choices in the draft', async () => {
    ui.openDraft('builtin:claude', 'p');
    await show({}, draft());
    await pick('chat-model', 'model-option-big');
    await show({}, draft());
    await level('ask');
    expect(draft()).toMatchObject({ model: 'big', permission: 'ask' });
    expect([setModel.mock.calls, setPermission.mock.calls]).toEqual([[], []]);
    // The next new chat starts with the model, never with the permission.
    ui.openDraft('builtin:claude', 'p');
    await show({}, draft());
    expect([q('chat-model').textContent, draft().permission]).toEqual(['Big', null]);
  });

  it('starts with the last choice only while the file of the agent says what it said then', async () => {
    const own = (model: string | null) => act(async () => directory.setCatalogAgents([{ agentRef: 'unimux:rev', name: 'Rev', provider: 'claude', color: '#a9a4f0', face: 'cat', builtin: false, ready: true, scope: 'unimux', permission: 'ask', model, effort: null }]));
    const starts = vi.fn(async (_request: object) => ({ ok: false, code: 'failed' }));
    Object.assign(window.mc.chat, { start: starts });
    const started = async (o: object = {}) => {
      await expect(ui.startFromDraft(draft(), { text: 'hi', attachments: [] }, undefined, o)).rejects.toThrow();
      const { model, effort } = starts.mock.calls.at(-1)![0] as any;
      return [model, effort];
    };
    store.update((s: any) => ({ ...s, settings: { ...s.settings, agentModeNoticeSeen: true } }));
    await own('small');
    ui.openDraft('unimux:rev', 'p');
    await show({}, draft());
    expect(q('chat-model').textContent).toBe('Small');
    // The app reads the file itself.
    expect(await started()).toEqual([undefined, undefined]);
    await pick('chat-model', 'model-option-big');
    expect(last('unimux:rev')).toMatchObject({ model: 'big', base: { model: 'small', effort: null } });
    ui.openDraft('unimux:rev', 'p');
    await show({}, draft());
    expect([q('chat-model').textContent, await started()]).toEqual(['Big', ['big', undefined]]);
    // A level of the file is of its own model: the request names a model and no level, which is the default of that model.
    await act(async () => directory.setCatalogAgents([{ agentRef: 'unimux:rev', name: 'Rev', provider: 'claude', color: '#a9a4f0', face: 'cat', builtin: false, ready: true, scope: 'unimux', permission: 'ask', model: 'small', effort: 'high' }]));
    store.update((s: any) => ({ ...s, settings: { ...s.settings, agentMode: { ...s.settings.agentMode, lastChoice: { 'unimux:rev': { provider: 'claude', model: 'big', effort: null, at: 1, base: { model: 'small', effort: 'high' } } } } } }));
    expect(await started()).toEqual(['big', undefined]);
    // What starts in the background keeps to the file.
    expect(await started({ isInBackground: true })).toEqual([undefined, undefined]);
    await own('other');
    await show({}, draft());
    expect([q('chat-model').textContent, await started()]).toEqual(['other', [undefined, undefined]]);
  });

  it('goes to another provider with what was written, and never to more access without a question', async () => {
    const { changeContent, contentOf } = await import('../src/renderer/src/agent/composerContent');
    noteProviderViews([view('claude'), view('codex'), view('pi')]);
    ui.openDraft('builtin:claude', 'p');
    changeContent('draft:builtin:claude:p', { text: 'begun' });
    await show({}, draft());
    await click(q('chat-model'));
    await click(q('model-provider-codex'));
    expect(draft().agentRef).toBe('builtin:claude');
    await click(q('model-option-big'));
    expect(draft()).toMatchObject({ agentRef: 'builtin:codex', model: 'big' });
    expect([contentOf('draft:builtin:claude:p').text, contentOf('draft:builtin:codex:p').text]).toEqual(['', 'begun']);
    expect([last('builtin:claude'), last('builtin:codex')]).toEqual([undefined, expect.objectContaining({ provider: 'codex', model: 'big' })]);
    changeContent('draft:builtin:codex:p', { text: '' });

    // Pi asks about nothing.
    await show({}, draft());
    await click(q('model-provider-pi'));
    await click(q('model-option-small'));
    await click(q('confirm-cancel'));
    expect(draft().agentRef).toBe('builtin:codex');
    await click(q('model-option-small'));
    await click(q('confirm-ok'));
    expect(draft()).toMatchObject({ agentRef: 'builtin:pi', model: 'small', permission: null });
    await show({}, draft());
    expect(q('chat-full-access')).not.toBeNull();
  });

  it('takes a picture along that is still being read', async () => {
    const { changeContent, contentOf, whileReading } = await import('../src/renderer/src/agent/composerContent');
    noteProviderViews([view('claude'), view('codex')]);
    ui.openDraft('builtin:claude', 'p');
    const key = 'draft:builtin:claude:p';
    changeContent(key, { text: 'look at' });
    let isRead = () => {};
    const reading = whileReading(key, async () => {
      await new Promise<void>((resolve) => { isRead = resolve; });
      changeContent(key, { attachments: [{ kind: 'image', path: 'C:/a.png' }] as any });
    });
    await show({}, draft());
    await click(q('chat-model'));
    await click(q('model-provider-codex'));
    await click(q('model-option-big'));
    expect(draft().agentRef).toBe('builtin:claude');
    await act(async () => { isRead(); await reading; });
    expect(draft().agentRef).toBe('builtin:codex');
    expect([contentOf('draft:builtin:codex:p').text, contentOf('draft:builtin:codex:p').attachments.length, contentOf(key).attachments.length]).toEqual(['look at', 1, 0]);
    changeContent('draft:builtin:codex:p', { text: '', attachments: [] });
  });

  it('offers the providers of the user to agents they made, not to a built-in one', async () => {
    noteProviderViews([view('claude'), view('codex'), view('custom-mine')]);
    const tabs = () => [...document.querySelectorAll('[role="tab"]')].map((tab) => (tab as HTMLElement).dataset.provider);
    ui.openDraft('builtin:claude', 'p');
    await show({}, draft());
    await click(q('chat-model'));
    expect(tabs()).toEqual(['claude', 'codex']);
    await press(q('model-picker'), 'Escape');
    await act(async () => directory.setCatalogAgents([{ agentRef: 'unimux:rev', name: 'Rev', provider: 'custom-mine', color: '#a9a4f0', face: 'cat', builtin: false, ready: true, scope: 'unimux', permission: 'ask', model: null, effort: null }]));
    ui.openDraft('unimux:rev', 'p');
    await show({}, draft());
    await click(q('chat-model'));
    expect(tabs()).toEqual(['claude', 'codex', 'custom-mine']);
  });

  it('gives an own agent another provider for this chat only', async () => {
    noteProviderViews([view('claude'), view('codex'), view('pi')]);
    await act(async () => directory.setCatalogAgents([{ agentRef: 'project:p:rev', name: 'Rev', provider: 'claude', color: '#a9a4f0', face: 'cat', builtin: false, ready: true, scope: 'project', permission: 'ask', model: null, effort: null }]));
    ui.openDraft('project:p:rev', 'p');
    await show({}, draft());
    await click(q('chat-model'));
    // The file came with the project: it gets no provider that asks about nothing.
    expect(q('model-provider-pi')).toBeNull();
    await click(q('model-provider-codex'));
    await click(q('model-option-big'));
    expect(draft()).toMatchObject({ agentRef: 'project:p:rev', provider: 'codex', model: 'big' });
    expect(last('project:p:rev')).toBeUndefined();
    await show({}, draft());
    await click(q('model-provider-claude'));
    await click(q('model-option-big'));
    expect(draft()).toMatchObject({ provider: undefined, model: 'big' });
  });

  it('takes the level of a file that is read after the draft was opened', async () => {
    const start = vi.fn(async (_request: object) => ({ ok: false, code: 'failed' }));
    Object.assign(window.mc.chat, { start });
    store.update((s: any) => ({ ...s, settings: { ...s.settings, agentMode: { ...s.settings.agentMode, defaultPermission: 'auto' } } }));
    ui.openDraft('unimux:careful', 'p');
    await show({}, draft());
    expect(q('chat-header-menu')).toBeNull();
    await act(async () => directory.setCatalogAgents([{ agentRef: 'unimux:careful', name: 'careful', provider: 'claude', color: '#a9a4f0', face: 'cat', builtin: false, ready: true, scope: 'unimux', permission: 'ask' }]));
    store.update((st: any) => ({ ...st, settings: { ...st.settings, agentModeNoticeSeen: true } }));
    // "..." leads the same way as in a chat that has begun.
    await openLevels();
    expect(q('chat-permission').textContent).toContain('Permissions: Ask');
    expect(q('chat-permission-ask').getAttribute('aria-checked')).toBe('true');
    await press(document.activeElement!, 'Escape');
    await press(document.activeElement!, 'Escape');
    await expect(ui.startFromDraft(draft(), { text: 'hi', attachments: [] })).rejects.toThrow();
    expect(start.mock.calls[0][0]).toMatchObject({ agentRef: 'unimux:careful', permission: undefined });
    await level('auto');
    await expect(ui.startFromDraft(draft(), { text: 'hi', attachments: [] })).rejects.toThrow();
    expect(start.mock.calls[1][0]).toMatchObject({ permission: 'auto' });
  });
});

it('knows the turn that started last', async () => {
  await show();
  const model = () => chatWire().store(id).get();
  expect(lastTurn(model())).toBeNull();
  await feed(ready(), ...turn(1), ...turn(2));
  expect(lastTurn(model())).toBe('t2');
});
